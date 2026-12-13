-- Marketing hub: re-targeting list (إعادة الاستهداف).
-- One row per parent phone taken from the WhatsApp history analysis.
-- The rows themselves are loaded straight into the database, not from this repo.

create table if not exists public.mk_retarget (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,                      -- digits only, with country code (9655xxxxxxx)
  list text not null check (list in ('inrange', 'young')),
  segment text not null check (segment in ('trial_booked', 'trial_offered', 'age_known', 'ready_now', 'turns5_2027', 'later')),
  child_age text not null default '',              -- as the parent said it at the time
  first_contact date,
  turns5 text not null default '',                 -- young list: when the child turns 5 (estimate)
  info text not null default '',                   -- what we know: objection, reminders, sibling…
  offer_fit boolean not null default false,        -- suitable for the discount offer
  status text not null default 'new' check (status in ('new', 'sent', 'replied', 'trial', 'registered', 'not_interested')),
  note text not null default '',
  contacted_at timestamptz,
  contacted_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists mk_retarget_list_idx on public.mk_retarget (list, segment);

alter table public.mk_retarget enable row level security;

drop policy if exists "mk_retarget access" on public.mk_retarget;
create policy "mk_retarget access" on public.mk_retarget
  for all using (public.has_marketing_access()) with check (public.has_marketing_access());

drop trigger if exists mk_retarget_upd on public.mk_retarget;
create trigger mk_retarget_upd before update on public.mk_retarget
  for each row execute function public.set_updated_at();

-- Who on the list is now in the players register.
-- subscribed: an active subscriber with this guardian phone.
-- new_trial: a trial player added after the list row was created.
create or replace function public.mk_retarget_matches()
returns table (phone text, subscribed boolean, new_trial boolean, player_names text)
language sql
stable
security definer
set search_path to ''
as $$
  select r.phone,
         bool_or(p.kind = 'subscriber' and not p.archived) as subscribed,
         bool_or(p.kind = 'trial' and p.created_at > r.created_at) as new_trial,
         string_agg(distinct p.full_name, '، ') as player_names
  from public.mk_retarget r
  join public.players p
    on length(regexp_replace(coalesce(p.guardian_phone, ''), '\D', '', 'g')) >= 8
   and right(regexp_replace(p.guardian_phone, '\D', '', 'g'), 8) = right(r.phone, 8)
  where public.has_marketing_access()
  group by r.phone
$$;

revoke all on function public.mk_retarget_matches() from public, anon;
grant execute on function public.mk_retarget_matches() to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mk_retarget'
  ) then
    alter publication supabase_realtime add table public.mk_retarget;
  end if;
end $$;
