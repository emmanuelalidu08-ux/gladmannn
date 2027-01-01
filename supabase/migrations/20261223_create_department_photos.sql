-- Gladmann Hotel HMS — Idempotent Supabase Storage & Metadata Setup
-- Compatible with SUPABASE_URL + SUPABASE_ANON_KEY runtime connection.
-- Supports both images (.jpg, .png, .webp) and text files (.txt, .csv, .md, .json).
-- Safe to re-run multiple times with zero errors.

create extension if not exists pgcrypto;

-- 1. Create or update Storage bucket (set public = false if using Signed URLs)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'department-photos',
  'department-photos',
  true,
  5242880,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/json'
  ]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Create metadata table
create table if not exists public.department_photos (
  id uuid primary key default gen_random_uuid(),
  file_url text not null,
  storage_path text not null unique,
  branch_id text not null,
  caption text not null default '',
  file_name text not null,
  mime_type text not null,
  file_size_bytes integer not null,
  department text,
  uploaded_by_staff_id text,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);

-- Upgrade legacy installations safely (add missing columns & replace image-only checks)
alter table public.department_photos
  add column if not exists department text,
  add column if not exists uploaded_by_staff_id text,
  add column if not exists uploaded_by_name text;

alter table public.department_photos
  drop constraint if exists department_photos_mime_type_check,
  drop constraint if exists department_photos_file_size_bytes_check;

alter table public.department_photos
  add constraint department_photos_mime_type_check
    check (
      mime_type in (
        'image/jpeg',
        'image/png',
        'image/webp',
        'text/plain',
        'text/csv',
        'text/markdown',
        'application/json'
      )
    ),
  add constraint department_photos_file_size_bytes_check
    check (file_size_bytes > 0 and file_size_bytes <= 5242880);

create index if not exists idx_department_photos_branch_created
  on public.department_photos (branch_id, created_at desc);

-- 3. Explicit schema & table grants for Supabase URL + Anon Key
grant usage on schema public to anon, authenticated;
grant select, insert, delete on table public.department_photos to anon, authenticated;

-- 4. Table Row-Level Security (RLS) policies
alter table public.department_photos enable row level security;

drop policy if exists "Authenticated users can read department_photos" on public.department_photos;
drop policy if exists "Authenticated users can insert department_photos" on public.department_photos;

drop policy if exists "hms_department_photos_select" on public.department_photos;
create policy "hms_department_photos_select"
  on public.department_photos for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_department_photos_insert" on public.department_photos;
create policy "hms_department_photos_insert"
  on public.department_photos for insert
  to anon, authenticated
  with check (
    mime_type in (
      'image/jpeg',
      'image/png',
      'image/webp',
      'text/plain',
      'text/csv',
      'text/markdown',
      'application/json'
    )
    and file_size_bytes > 0
    and file_size_bytes <= 5242880
  );

drop policy if exists "hms_department_photos_delete" on public.department_photos;
create policy "hms_department_photos_delete"
  on public.department_photos for delete
  to anon, authenticated
  using (true);

-- 5. Storage bucket RLS policies (read, upload, update, rollback/delete)
drop policy if exists "Authenticated users can upload department photos" on storage.objects;
drop policy if exists "Public read access for department photos" on storage.objects;

drop policy if exists "hms_department_photos_read" on storage.objects;
create policy "hms_department_photos_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'department-photos');

drop policy if exists "hms_department_photos_insert" on storage.objects;
create policy "hms_department_photos_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = 'department-photos');

drop policy if exists "hms_department_photos_update" on storage.objects;
create policy "hms_department_photos_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = 'department-photos')
  with check (bucket_id = 'department-photos');

drop policy if exists "hms_department_photos_delete" on storage.objects;
create policy "hms_department_photos_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = 'department-photos');

-- 6. Reload PostgREST schema cache so probes and inserts work immediately
notify pgrst, 'reload schema';
