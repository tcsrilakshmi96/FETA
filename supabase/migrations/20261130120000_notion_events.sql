-- Events from the founder's Notion 📅 Events (founder, 30 Nov 2026: "i want
-- these to be on the app tomorrow"): Verified rows, checked by her filler and
-- verifier agents, become events Feta shows in Things to do before any paid
-- web search. Facts and links only: the title, venue, dates, time, price as
-- the ticket page says it, the booking link and Feta's tags. Written only by
-- Feta's server (its write key); everyone may read them, as they read the
-- events cache.

create table if not exists public.notion_events (
  notion_id text primary key,
  city_id text not null,
  title text not null,
  venue_name text not null default '',
  area text not null default '',
  event_date date not null,
  end_date date,
  start_time text not null default '',
  price_text text not null default '',
  min_price numeric,
  url text not null,
  tags text[] not null default '{}',
  kind text not null default '',
  updated_at timestamptz not null default now()
);
create index if not exists notion_events_city on public.notion_events (city_id, event_date);

alter table public.notion_events enable row level security;
drop policy if exists "everyone reads Notion events" on public.notion_events;
create policy "everyone reads Notion events" on public.notion_events for select using (true);

-- p_events: the Verified rows to keep (inserted or updated); p_off: Notion
-- rows no longer Verified (Rejected, Expired, sent back), which leave Feta.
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
    insert into notion_events (notion_id, city_id, title, venue_name, area, event_date, end_date, start_time, price_text, min_price, url, tags, kind, updated_at)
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
      now()
    )
    on conflict (notion_id) do update set
      city_id = excluded.city_id, title = excluded.title, venue_name = excluded.venue_name, area = excluded.area,
      event_date = excluded.event_date, end_date = excluded.end_date, start_time = excluded.start_time,
      price_text = excluded.price_text, min_price = excluded.min_price, url = excluded.url, tags = excluded.tags,
      kind = excluded.kind, updated_at = now();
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
