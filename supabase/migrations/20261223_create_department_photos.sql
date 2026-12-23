-- Run in Supabase SQL Editor to create the table and Storage bucket policies
-- matching src/components/management/SupabasePhotoUploader.tsx.

create table if not exists public.department_photos (
  id uuid primary key default gen_random_uuid(),
  file_url text not null,
  storage_path text not null unique,
  branch_id text not null,
  caption text not null default '',
  file_name text not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  file_size_bytes integer not null check (file_size_bytes > 0 and file_size_bytes <= 5242880),
  department text,
  uploaded_by_staff_id text,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);

create index if not exists idx_department_photos_branch_created
  on public.department_photos (branch_id, created_at desc);

alter table public.department_photos enable row level security;

-- Authenticated users can read and insert records (tighten branch_id checks to
-- match your auth claims / staff table before going live).
create policy "Authenticated users can read department_photos"
  on public.department_photos for select
  to authenticated
  using (true);

create policy "Authenticated users can insert department_photos"
  on public.department_photos for insert
  to authenticated
  with check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp')
    and file_size_bytes > 0
  );

-- Storage bucket (set public = false if using useSignedUrl={true})
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'department-photos',
  'department-photos',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Authenticated users can upload department photos"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'department-photos');

create policy "Public read access for department photos"
  on storage.objects for select
  to public
  using (bucket_id = 'department-photos');
