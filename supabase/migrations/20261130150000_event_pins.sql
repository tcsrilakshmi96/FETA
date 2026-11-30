-- Where each Notion event is and its picture (founder, 30 Nov 2026: her
-- agents added map pins to 📅 Events, "so we can just directly take from
-- there reduce time and money"): an event with a pin needs no Google lookup
-- of its venue, and its own picture shows on the card.

alter table public.notion_events add column if not exists lat double precision;
alter table public.notion_events add column if not exists lng double precision;
alter table public.notion_events add column if not exists picture text;

create or replace function public.sync_notion_events(p_key text, p_events jsonb, p_off text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  x jsonb;
  n integer := 0;
begin
  if not public.server_key_ok(p_key) then
    raise exception 'Not allowed';
  end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 500 or coalesce(array_length(p_off, 1), 0) > 5000 then
    raise exception 'Too many';
  end if;
  for x in select * from jsonb_array_elements(p_events) loop
    if coalesce(x ->> 'notion_id', '') !~ '^[a-f0-9-]{32,36}$'
      or coalesce(x ->> 'city_id', '') = ''
      or coalesce(x ->> 'title', '') = ''
      or coalesce(x ->> 'event_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
      or coalesce(x ->> 'url', '') !~ '^https?://[^\s]+$' or length(x ->> 'url') > 500 then
      continue;
    end if;
    insert into notion_events (notion_id, city_id, title, venue_name, area, event_date, end_date, start_time, price_text, min_price, url, tags, kind, updated_at, lat, lng, picture)
    values (
      x ->> 'notion_id',
      left(x ->> 'city_id', 60),
      left(x ->> 'title', 160),
      left(coalesce(x ->> 'venue_name', ''), 160),
      left(coalesce(x ->> 'area', ''), 80),
      (x ->> 'event_date')::date,
      case when coalesce(x ->> 'end_date', '') ~ '^\d{4}-\d{2}-\d{2}$' then (x ->> 'end_date')::date end,
      case when coalesce(x ->> 'start_time', '') ~ '^\d{2}:\d{2}$' then x ->> 'start_time' else '' end,
      left(coalesce(x ->> 'price_text', ''), 80),
      case when jsonb_typeof(x -> 'min_price') = 'number' then (x ->> 'min_price')::numeric end,
      x ->> 'url',
      (select coalesce(array_agg(distinct lower(left(trim(t), 40))), '{}') from (select t from jsonb_array_elements_text(coalesce(x -> 'tags', '[]'::jsonb)) t limit 12) s where trim(t) <> ''),
      left(coalesce(x ->> 'kind', ''), 40),
      now(),
      case when jsonb_typeof(x -> 'lat') = 'number' and (x ->> 'lat')::double precision between -90 and 90 then (x ->> 'lat')::double precision end,
      case when jsonb_typeof(x -> 'lng') = 'number' and (x ->> 'lng')::double precision between -180 and 180 then (x ->> 'lng')::double precision end,
      case when coalesce(x ->> 'picture', '') ~ '^https://[^\s<>"]+$' and length(x ->> 'picture') <= 500 then x ->> 'picture' end
    )
    on conflict (notion_id) do update set
      city_id = excluded.city_id, title = excluded.title, venue_name = excluded.venue_name, area = excluded.area,
      event_date = excluded.event_date, end_date = excluded.end_date, start_time = excluded.start_time,
      price_text = excluded.price_text, min_price = excluded.min_price, url = excluded.url, tags = excluded.tags,
      kind = excluded.kind, updated_at = now(), lat = excluded.lat, lng = excluded.lng, picture = excluded.picture;
    n := n + 1;
  end loop;
  delete from notion_events where notion_id = any(coalesce(p_off, '{}'));
  -- Over for a week: gone.
  delete from notion_events where coalesce(end_date, event_date) < current_date - 7;
  return n;
end;
$$;
revoke all on function public.sync_notion_events(text, jsonb, text[]) from public;
grant execute on function public.sync_notion_events(text, jsonb, text[]) to anon, authenticated;
