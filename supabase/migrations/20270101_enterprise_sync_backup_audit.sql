-- =============================================================================
-- Gladmann Hotel HMS — Enterprise Backup, Recovery, Realtime Sync & Audit SQL
-- Additive & idempotent migration. Safe to re-run on existing projects.
-- Compatible with existing `department_photos` storage & table (no duplicates).
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Off-Site Backup Storage Buckets (Private, Separate DB & Attachment Backups)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hms-backups',
  'hms-backups',
  false,
  52428800,
  array['application/json', 'application/octet-stream', 'text/plain']::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hms-attachment-backups',
  'hms-attachment-backups',
  false,
  52428800,
  array[
    'application/json',
    'application/octet-stream',
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/plain',
    'text/csv',
    'text/markdown'
  ]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- 2. Central Real-Time Sync Table (All Departments Connected to Same DB)
-- -----------------------------------------------------------------------------
create table if not exists public.hms_sync_records (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null,
  record_id text not null,
  branch_id text not null default 'br_vi',
  department text,
  version integer not null default 1,
  checksum_sha256 text not null default '',
  payload jsonb not null default '{}'::jsonb,
  is_voided boolean not null default false,
  updated_by_staff_id text,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  constraint hms_sync_records_unique_entity unique (entity_type, record_id)
);

create index if not exists idx_hms_sync_records_branch_updated
  on public.hms_sync_records (branch_id, updated_at desc);

create index if not exists idx_hms_sync_records_entity_updated
  on public.hms_sync_records (entity_type, updated_at desc);

-- -----------------------------------------------------------------------------
-- 3. Immutable Append-Only Transaction Audit Log (No UPDATE / No DELETE)
-- -----------------------------------------------------------------------------
create table if not exists public.hms_immutable_audit_log (
  id uuid primary key default gen_random_uuid(),
  audit_ref text not null unique,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  actor_staff_id text not null,
  actor_name text not null,
  actor_role text not null,
  branch_id text not null default 'br_vi',
  original_value jsonb,
  modified_value jsonb,
  reason text not null default '',
  prev_hash text not null default 'GENESIS',
  entry_hash text not null,
  ip_address text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_hms_immutable_audit_branch_created
  on public.hms_immutable_audit_log (branch_id, created_at desc);

create index if not exists idx_hms_immutable_audit_entity
  on public.hms_immutable_audit_log (entity_type, entity_id);

-- Strict trigger preventing ANY modification or deletion of immutable audit logs
create or replace function public.hms_block_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Immutable audit logs cannot be modified or deleted. Use a compensating reversal entry instead.';
end;
$$;

drop trigger if exists trg_hms_immutable_audit_no_update on public.hms_immutable_audit_log;
create trigger trg_hms_immutable_audit_no_update
  before update or delete on public.hms_immutable_audit_log
  for each row execute function public.hms_block_audit_mutation();

-- Block permanent deletion of financial records stored in hms_sync_records
create or replace function public.hms_block_financial_delete()
returns trigger
language plpgsql
as $$
begin
  if old.entity_type in (
    'ledger_transaction',
    'folio_entry',
    'pos_order',
    'laundry_order',
    'corporate_payment',
    'event_payment'
  ) then
    raise exception 'Financial records cannot be permanently deleted. Post a reversal or void entry instead.';
  end if;
  return old;
end;
$$;

drop trigger if exists trg_hms_sync_records_no_fin_delete on public.hms_sync_records;
create trigger trg_hms_sync_records_no_fin_delete
  before delete on public.hms_sync_records
  for each row execute function public.hms_block_financial_delete();

-- -----------------------------------------------------------------------------
-- 4. Offline Sync Idempotency Keys (Duplicate Prevention)
-- -----------------------------------------------------------------------------
create table if not exists public.hms_idempotency_keys (
  idempotency_key text primary key,
  endpoint text not null,
  actor_staff_id text,
  status_code integer not null default 200,
  response_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_hms_idempotency_created
  on public.hms_idempotency_keys (created_at desc);

-- -----------------------------------------------------------------------------
-- 5. Off-Site Backup Manifests (Separate DB & Attachment Backups)
-- -----------------------------------------------------------------------------
create table if not exists public.hms_backup_manifests (
  id uuid primary key default gen_random_uuid(),
  backup_ref text not null unique,
  backup_type text not null default 'database'
    check (backup_type in ('database', 'attachments', 'full')),
  trigger_mode text not null default 'Manual'
    check (trigger_mode in ('Manual', 'Scheduled', 'Pre-Restore Safety')),
  storage_bucket text not null default 'hms-backups',
  storage_path text not null,
  checksum_sha256 text not null,
  encrypted boolean not null default true,
  size_bytes integer not null default 0,
  schema_version text not null default '2027.01',
  record_counts jsonb not null default '{}'::jsonb,
  status text not null default 'Succeeded'
    check (status in ('Succeeded', 'Failed', 'Verified')),
  error_message text,
  created_by_staff_id text not null,
  created_by_name text not null,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_hms_backup_manifests_created
  on public.hms_backup_manifests (created_at desc);

-- -----------------------------------------------------------------------------
-- 6. Isolated Staging Recovery Environments (Never Overwrites Live Production)
-- -----------------------------------------------------------------------------
create table if not exists public.hms_staging_restores (
  id uuid primary key default gen_random_uuid(),
  staging_ref text not null unique,
  source_backup_ref text not null,
  pitr_target_timestamp timestamptz,
  diff_summary jsonb not null default '{}'::jsonb,
  status text not null default 'Ready for Review'
    check (status in ('Ready for Review', 'Applied', 'Discarded')),
  created_by_staff_id text not null,
  created_by_name text not null,
  applied_by_name text,
  applied_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 7. Data Health & Unusual Activity Alerts
-- -----------------------------------------------------------------------------
create table if not exists public.hms_system_health_events (
  id uuid primary key default gen_random_uuid(),
  alert_ref text not null unique,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  category text not null check (category in ('backup', 'sync', 'security', 'recovery', 'anomaly')),
  title text not null,
  detail text not null,
  branch_id text not null default 'all',
  acknowledged boolean not null default false,
  acknowledged_by_name text,
  acknowledged_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_hms_health_events_created
  on public.hms_system_health_events (created_at desc);

-- -----------------------------------------------------------------------------
-- 8. Row Level Security (RLS) & Least-Privilege Grants
-- Note: Keep SUPABASE_SERVICE_ROLE_KEY strictly on the server for backups &
--       privileged recovery writes. Browser clients only use anon key.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

grant select on table public.hms_sync_records to anon, authenticated;
grant all on table public.hms_sync_records to service_role;

grant select on table public.hms_immutable_audit_log to anon, authenticated;
grant select, insert on table public.hms_immutable_audit_log to service_role;

grant all on table public.hms_idempotency_keys to service_role;
grant select, insert on table public.hms_idempotency_keys to anon, authenticated;

grant select on table public.hms_backup_manifests to authenticated;
grant all on table public.hms_backup_manifests to service_role;

grant select on table public.hms_staging_restores to authenticated;
grant all on table public.hms_staging_restores to service_role;

grant select on table public.hms_system_health_events to authenticated;
grant all on table public.hms_system_health_events to service_role;

alter table public.hms_sync_records enable row level security;
alter table public.hms_immutable_audit_log enable row level security;
alter table public.hms_idempotency_keys enable row level security;
alter table public.hms_backup_manifests enable row level security;
alter table public.hms_staging_restores enable row level security;
alter table public.hms_system_health_events enable row level security;

-- Read-only Realtime sync visibility for browser clients (writes flow via server)
drop policy if exists "hms_sync_records_read" on public.hms_sync_records;
create policy "hms_sync_records_read"
  on public.hms_sync_records for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_sync_records_service_all" on public.hms_sync_records;
create policy "hms_sync_records_service_all"
  on public.hms_sync_records for all
  to service_role
  using (true)
  with check (true);

-- Audit log: read-only for clients, insert-only for service role
drop policy if exists "hms_audit_read" on public.hms_immutable_audit_log;
create policy "hms_audit_read"
  on public.hms_immutable_audit_log for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_audit_service_insert" on public.hms_immutable_audit_log;
create policy "hms_audit_service_insert"
  on public.hms_immutable_audit_log for insert
  to service_role
  with check (true);

-- Idempotency keys
drop policy if exists "hms_idem_service_all" on public.hms_idempotency_keys;
create policy "hms_idem_service_all"
  on public.hms_idempotency_keys for all
  to service_role
  using (true)
  with check (true);

-- Backup manifests, staging restores, health events: strictly service_role & authenticated read
drop policy if exists "hms_backup_manifests_service_all" on public.hms_backup_manifests;
create policy "hms_backup_manifests_service_all"
  on public.hms_backup_manifests for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "hms_backup_manifests_auth_read" on public.hms_backup_manifests;
create policy "hms_backup_manifests_auth_read"
  on public.hms_backup_manifests for select
  to authenticated
  using (true);

drop policy if exists "hms_staging_restores_service_all" on public.hms_staging_restores;
create policy "hms_staging_restores_service_all"
  on public.hms_staging_restores for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "hms_health_events_service_all" on public.hms_system_health_events;
create policy "hms_health_events_service_all"
  on public.hms_system_health_events for all
  to service_role
  using (true)
  with check (true);

-- Private backup bucket storage policies (service_role only)
drop policy if exists "hms_backups_service_all" on storage.objects;
create policy "hms_backups_service_all"
  on storage.objects for all
  to service_role
  using (bucket_id in ('hms-backups', 'hms-attachment-backups'))
  with check (bucket_id in ('hms-backups', 'hms-attachment-backups'));

-- -----------------------------------------------------------------------------
-- 9. Enable Supabase Realtime Publication for Cross-Department Sync
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.hms_sync_records;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.hms_immutable_audit_log;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.hms_backup_manifests;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.hms_system_health_events;
    exception when duplicate_object then null;
    end;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 10. Reload PostgREST schema cache
-- -----------------------------------------------------------------------------
notify pgrst, 'reload schema';
