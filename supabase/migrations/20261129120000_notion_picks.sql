-- Places from the founder's Notion picks (founder, 29 Nov 2026): Verified
-- rows of 📥 Picks Inbox become list places, checked before Google like her
-- own places and local favourites. YouTube and Instagram rows are a new
-- source, "creator" ("▶ Found on YouTube" with the video's link; never who);
-- Reddit rows are local favourites. Only the place ID, Feta's own words and
-- tags, the link and how many sources named it are kept.

alter table public.founder_places drop constraint if exists founder_places_source_check;
alter table public.founder_places add constraint founder_places_source_check check (source in ('founder', 'local', 'creator'));
alter table public.founder_places add column if not exists found_on text;
alter table public.founder_places drop constraint if exists founder_places_found_on_check;
alter table public.founder_places add constraint founder_places_found_on_check check (found_on is null or found_on in ('YouTube', 'Instagram'));
alter table public.founder_places add column if not exists link text;
alter table public.founder_places add column if not exists mentions integer not null default 1;
alter table public.founder_places add column if not exists notion_id text;
create index if not exists founder_places_notion on public.founder_places (notion_id) where notion_id is not null;

-- Written only by Feta's server (its write key), never by a signed-in
-- person. Her own places (source 'founder') are never changed by it. A place
-- already on a list keeps the stronger label: a creator's link beats a local
-- favourite. p_off: Notion rows now Rejected or Expired leave Feta.
create or replace function public.sync_notion_places(p_key text, p_places jsonb, p_off text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  x jsonb;
  n integer := 0;
  src text;
  site text;
  url text;
begin
  if not public.server_key_ok(p_key) then
    raise exception 'Not allowed';
  end if;
  if jsonb_typeof(p_places) <> 'array' or jsonb_array_length(p_places) > 500 or coalesce(array_length(p_off, 1), 0) > 5000 then
    raise exception 'Too many';
  end if;
  for x in select * from jsonb_array_elements(p_places) loop
    src := x ->> 'source';
    site := x ->> 'found_on';
    url := x ->> 'link';
    if src not in ('local', 'creator')
      or coalesce(x ->> 'place_id', '') !~ '^[A-Za-z0-9_-]{10,}$' or length(x ->> 'place_id') > 300
      or coalesce(x ->> 'kind', '') not in ('EAT', 'DRINK', 'DO')
      or coalesce(x ->> 'city_id', '') = ''
      or coalesce(x ->> 'notion_id', '') !~ '^[a-f0-9-]{32,36}$' then
      continue;
    end if;
    if src = 'creator' and not (
      (site = 'YouTube' and url ~ '^https://(www\.|m\.)?(youtube\.com/(watch\?v=|shorts/)|youtu\.be/)[A-Za-z0-9_-]{6,}')
      or (site = 'Instagram' and url ~ '^https://(www\.)?instagram\.com/(p|reel|reels)/[A-Za-z0-9_-]{5,}')
    ) or length(coalesce(url, '')) > 300 then
      src := 'local';
    end if;
    if src = 'local' then
      site := null;
      url := null;
    end if;
    if exists (select 1 from founder_places f where f.place_id = x ->> 'place_id' and f.source = 'founder') then
      continue;
    end if;
    insert into founder_places (place_id, name, kind, note, tags, city_id, country, time_zone, currency, source, found_on, link, mentions, notion_id, active)
    values (
      x ->> 'place_id',
      left(x ->> 'name', 120),
      x ->> 'kind',
      left(coalesce(x ->> 'note', ''), 300),
      (select coalesce(array_agg(distinct lower(left(trim(t), 40))), '{}') from (select t from jsonb_array_elements_text(coalesce(x -> 'tags', '[]'::jsonb)) t limit 12) s where trim(t) <> ''),
      x ->> 'city_id',
      left(x ->> 'country', 2),
      left(x ->> 'time_zone', 60),
      left(x ->> 'currency', 3),
      src,
      site,
      url,
      greatest(1, least(coalesce((x ->> 'mentions')::integer, 1), 999)),
      x ->> 'notion_id',
      true
    )
    on conflict (place_id) do update set
      name = coalesce(founder_places.name, excluded.name),
      kind = excluded.kind,
      note = excluded.note,
      tags = (select coalesce(array_agg(distinct t), '{}') from unnest(founder_places.tags || excluded.tags) t),
      source = case when excluded.source = 'creator' or founder_places.source = 'creator' then 'creator' else 'local' end,
      found_on = coalesce(excluded.found_on, founder_places.found_on),
      link = coalesce(excluded.link, founder_places.link),
      mentions = greatest(founder_places.mentions, excluded.mentions),
      notion_id = excluded.notion_id,
      active = true
    where founder_places.source in ('local', 'creator');
    n := n + 1;
  end loop;
  update founder_places set active = false
  where notion_id = any(coalesce(p_off, '{}')) and source in ('local', 'creator');
  return n;
end;
$$;
revoke all on function public.sync_notion_places(text, jsonb, text[]) from public;
grant execute on function public.sync_notion_places(text, jsonb, text[]) to anon, authenticated;
