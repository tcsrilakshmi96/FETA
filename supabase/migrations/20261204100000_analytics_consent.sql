-- "Help improve Feta" (founder, 4 Dec 2026): anonymous taps and scrolls
-- through Microsoft Clarity, asked on the last Welcome card (ticked, can be
-- unticked there or in You → Settings). Kept like the other consents.
alter table public.profiles add column if not exists consent_analytics boolean not null default false;

alter table public.consent_log drop constraint if exists consent_log_kind_check;
alter table public.consent_log add constraint consent_log_kind_check
  check (kind in ('age_18_plus', 'location', 'public_reviews', 'whatsapp', 'analytics'));
