-- Notion picks from a guide or article (founder, 30 Nov 2026: picks from
-- websites show as "📰 Featured in <site>" with the article's link, like the
-- daily Featured in search). Stored as source 'featured' with the guide's
-- name in found_on and the article in link; a booking, ticket or review site
-- is never a "Featured in" (it stays a local favourite). A place on several
-- lists keeps the strongest label: creator, then featured, then local. A
-- row's map pin is kept as the place's location (refreshed from Google after
-- 25 days, like every list place's), so new places needn't be looked up.

alter table public.founder_places drop constraint if exists founder_places_source_check;
alter table public.founder_places add constraint founder_places_source_check check (source in ('founder', 'local', 'creator', 'featured'));
alter table public.founder_places drop constraint if exists founder_places_found_on_check;
alter table public.founder_places add constraint founder_places_found_on_check check (found_on is null or found_on in ('YouTube', 'Instagram') or (source = 'featured' and length(found_on) between 2 and 60));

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
  pin_lat double precision;
  pin_lng double precision;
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
    if src not in ('local', 'creator', 'featured')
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
    -- A guide or article that recommends it: its name and the article's link,
    -- never a booking, ticket or review site (those stay local favourites).
    if src = 'featured' and not (
      coalesce(site, '') ~ '^[^<>]{2,60}$'
      and coalesce(url, '') ~ '^https://[^\s]+$' and length(url) <= 300
      and url !~* '^https://([a-z0-9-]+\.)*(zomato|swiggy|district|bookmyshow|google|goo|tripadvisor|yelp|justdial|instagram|youtube|youtu|reddit|facebook|platinumlist|makemytrip|stayvista|airbnb|booking)\.'
    ) then
      src := 'local';
    end if;
    if src = 'local' then
      site := null;
      url := null;
    end if;
    -- Where it is, from the row's map pin when it has one, so Feta needn't
    -- look it up; refreshed from Google like any list place's location.
    pin_lat := null;
    pin_lng := null;
    if jsonb_typeof(x -> 'lat') = 'number' and jsonb_typeof(x -> 'lng') = 'number'
      and (x ->> 'lat')::double precision between -90 and 90 and (x ->> 'lng')::double precision between -180 and 180 then
      pin_lat := (x ->> 'lat')::double precision;
      pin_lng := (x ->> 'lng')::double precision;
    end if;
    if exists (select 1 from founder_places f where f.place_id = x ->> 'place_id' and f.source = 'founder') then
      continue;
    end if;
    insert into founder_places (place_id, name, kind, note, tags, city_id, country, time_zone, currency, source, found_on, link, mentions, notion_id, active, lat, lng, located_at)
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
      true,
      pin_lat,
      pin_lng,
      case when pin_lat is not null then now() end
    )
    on conflict (place_id) do update set
      name = coalesce(founder_places.name, excluded.name),
      kind = excluded.kind,
      note = excluded.note,
      tags = (select coalesce(array_agg(distinct t), '{}') from unnest(founder_places.tags || excluded.tags) t),
      source = case when 'creator' in (excluded.source, founder_places.source) then 'creator' when 'featured' in (excluded.source, founder_places.source) then 'featured' else 'local' end,
      found_on = case when excluded.found_on is not null and (excluded.source = founder_places.source or excluded.source = 'creator' or (excluded.source = 'featured' and founder_places.source = 'local')) then excluded.found_on else founder_places.found_on end,
      link = case when excluded.link is not null and (excluded.source = founder_places.source or excluded.source = 'creator' or (excluded.source = 'featured' and founder_places.source = 'local')) then excluded.link else founder_places.link end,
      mentions = greatest(founder_places.mentions, excluded.mentions),
      notion_id = excluded.notion_id,
      active = true,
      lat = coalesce(founder_places.lat, excluded.lat),
      lng = coalesce(founder_places.lng, excluded.lng),
      located_at = coalesce(founder_places.located_at, excluded.located_at)
    where founder_places.source in ('local', 'creator', 'featured');
    n := n + 1;
  end loop;
  update founder_places set active = false
  where notion_id = any(coalesce(p_off, '{}')) and source in ('local', 'creator', 'featured');
  return n;
end;
$$;
revoke all on function public.sync_notion_places(text, jsonb, text[]) from public;
grant execute on function public.sync_notion_places(text, jsonb, text[]) to anon, authenticated;
