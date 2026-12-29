-- Betsy's CRM — Stage 2: Calls Management schema
-- Run in Supabase Dashboard → SQL Editor. Safe to re-run (idempotent).
-- Preserves all existing data; only creates NEW tables/policies/bucket.

-- ============================================================
-- updated_at helper
-- ============================================================
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ============================================================
-- contacts — unified calling queue (boss list, research, field leads, manual)
-- ============================================================
create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  building_name text not null,
  building_type text,
  area text,
  contact_name text,
  role text,
  phone text,
  source text not null default 'manual',          -- boss | research | field_leads | referral | manual
  sources jsonb not null default '[]'::jsonb,     -- every source this contact was seen in
  priority text not null default 'Medium',        -- High | Medium | Medium-low | Low (manual only)
  status text not null default 'new',             -- new | active | meeting_booked | not_interested | field_verification
  next_action text not null default 'call',       -- call | callback | field_verify | none
  next_action_at timestamptz,
  retry_reset_at timestamptz,                     -- unanswered-retry cycle reset (field verification)
  last_call_at timestamptz,
  last_outcome text,
  notes text,
  extra jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists contacts_phone_idx on public.contacts (phone);
create index if not exists contacts_building_idx on public.contacts (building_name);
create index if not exists contacts_status_idx on public.contacts (status);

drop trigger if exists contacts_updated_at on public.contacts;
create trigger contacts_updated_at before update on public.contacts
  for each row execute function public.set_updated_at();

-- ============================================================
-- call_attempts — every call attempt saved individually
-- ============================================================
create table if not exists public.call_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  contact_id uuid references public.contacts(id) on delete set null,
  building_name text not null,
  contact_name text,
  phone text,
  attempted_at timestamptz not null default now(),
  attempt_number int not null default 1,
  answered_by text,
  outcome text not null,
  meaningful_conversation boolean not null default false,
  decision_maker_reached boolean not null default false,
  receptionist_reached boolean not null default false,
  priority text,
  next_action text,
  follow_up_at timestamptz,
  notes text,
  details jsonb not null default '{}'::jsonb,     -- outcome-specific fields
  created_at timestamptz not null default now()
);
create index if not exists call_attempts_contact_idx on public.call_attempts (contact_id);
create index if not exists call_attempts_time_idx on public.call_attempts (attempted_at);

-- ============================================================
-- meetings — minimal records linked from calls (full module later)
-- ============================================================
create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  contact_id uuid references public.contacts(id) on delete set null,
  call_attempt_id uuid references public.call_attempts(id) on delete set null,
  building_name text not null,
  title text,
  scheduled_at timestamptz,
  location text,
  status text not null default 'scheduled',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meetings_contact_idx on public.meetings (contact_id);
create index if not exists meetings_time_idx on public.meetings (scheduled_at);

drop trigger if exists meetings_updated_at on public.meetings;
create trigger meetings_updated_at before update on public.meetings
  for each row execute function public.set_updated_at();

-- ============================================================
-- app_settings — shared key/value config (daily targets, script meta)
-- ============================================================
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
drop trigger if exists app_settings_updated_at on public.app_settings;
create trigger app_settings_updated_at before update on public.app_settings
  for each row execute function public.set_updated_at();

-- ============================================================
-- Row Level Security — shared team access
-- Assumption: every authenticated user of this Supabase project is a team
-- member (boss / co-operators). Adjust policies if you need per-user data.
-- ============================================================
alter table public.contacts enable row level security;
alter table public.call_attempts enable row level security;
alter table public.meetings enable row level security;
alter table public.app_settings enable row level security;

grant select, insert, update, delete on public.contacts to authenticated;
grant select, insert, update, delete on public.call_attempts to authenticated;
grant select, insert, update, delete on public.meetings to authenticated;
grant select, insert, update, delete on public.app_settings to authenticated;

create policy "team_all_contacts" on public.contacts
  for all to authenticated using (true) with check (true);
create policy "team_all_call_attempts" on public.call_attempts
  for all to authenticated using (true) with check (true);
create policy "team_all_meetings" on public.meetings
  for all to authenticated using (true) with check (true);
create policy "team_all_app_settings" on public.app_settings
  for all to authenticated using (true) with check (true);

-- ============================================================
-- Storage — private bucket for the shared call script PDF
-- ============================================================
insert into storage.buckets (id, name, public)
values ('crm-files', 'crm-files', false)
on conflict (id) do nothing;

drop policy if exists "team_read_crm_files" on storage.objects;
drop policy if exists "team_insert_crm_files" on storage.objects;
drop policy if exists "team_update_crm_files" on storage.objects;
drop policy if exists "team_delete_crm_files" on storage.objects;

create policy "team_read_crm_files" on storage.objects
  for select to authenticated using (bucket_id = 'crm-files');
create policy "team_insert_crm_files" on storage.objects
  for insert to authenticated with check (bucket_id = 'crm-files');
create policy "team_update_crm_files" on storage.objects
  for update to authenticated using (bucket_id = 'crm-files');
create policy "team_delete_crm_files" on storage.objects
  for delete to authenticated using (bucket_id = 'crm-files');
