import { Client } from 'pg';
import type { AllowedStorageMimeType } from '../src/types/hotel.ts';
import { getRuntimeEnv } from './runtimeConfig.ts';
import { getSupabaseClient, getSupabaseConfig } from './supabaseClient.ts';
import { ALLOWED_STORAGE_MIMES } from './systemSettings.ts';

export type SupabaseProvisionMode = 'auto' | 'management-api' | 'postgres';

export interface SupabaseProvisionStep {
  method: 'management-api' | 'postgres';
  status: 'ok' | 'skipped' | 'failed';
  message: string;
}

export interface SupabaseProvisionResult {
  ok: boolean;
  methodUsed: 'management-api' | 'postgres' | null;
  bucket: string;
  tableName: string;
  projectRef: string | null;
  enabledMimeTypes: AllowedStorageMimeType[];
  maxUploadSizeMb: number;
  useSignedUrls: boolean;
  steps: SupabaseProvisionStep[];
  verification: {
    ran: boolean;
    ok: boolean;
    storageOk: boolean;
    storageMessage: string;
    tableOk: boolean;
    tableMessage: string;
  };
  message: string;
}

export interface ProvisionSupabaseParams {
  mode?: SupabaseProvisionMode;
  bucket?: string;
  tableName?: string;
  projectRef?: string;
  allowedMimeTypes: AllowedStorageMimeType[];
  maxUploadSizeMb: number;
  useSignedUrls: boolean;
  /** Optional one-time credentials supplied over HTTPS without saving to disk. */
  transientAccessToken?: string;
  transientDatabaseUrl?: string;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_STORAGE_MIMES);
const ALLOWED_DB_HOST_SUFFIXES = ['.supabase.co', '.supabase.com', '.supabase.net'];

export function validateSupabaseBucketName(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(cleaned)) {
    throw new Error(
      'Invalid Supabase bucket name. Use 1–63 letters, numbers, hyphens, or underscores.'
    );
  }
  return cleaned;
}

export function validateSupabaseTableName(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(cleaned)) {
    throw new Error(
      'Invalid metadata table name. Use 1–63 letters, numbers, or underscores starting with a letter.'
    );
  }
  return cleaned;
}

export function validateSupabaseProjectRef(raw: string): string {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!/^[a-z0-9]{10,32}$/.test(cleaned)) {
    throw new Error('Invalid Supabase project ref. Expected a 10–32 character alphanumeric ID.');
  }
  return cleaned;
}

export function validateSupabasePostgresUrl(raw: string): string {
  const value = String(raw || '').trim();
  if (!value) {
    throw new Error('Postgres connection string is empty.');
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error('Postgres connection string cannot contain newline or null characters.');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid Postgres connection string format.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Postgres connection string must start with postgres:// or postgresql://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('Postgres connection string cannot target a private or loopback address.');
  }
  if (!ALLOWED_DB_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error(
      'Postgres connection string must target a Supabase host (*.supabase.co, *.supabase.com, or *.supabase.net).'
    );
  }
  return value;
}

function sanitizeAllowedMimeTypes(mimes: AllowedStorageMimeType[]): AllowedStorageMimeType[] {
  const filtered = Array.from(
    new Set(
      (Array.isArray(mimes) ? mimes : [])
        .map((m) => String(m || '').trim().toLowerCase())
        .filter((m): m is AllowedStorageMimeType => ALLOWED_MIME_SET.has(m))
    )
  );
  return filtered.length > 0 ? filtered : [...ALLOWED_STORAGE_MIMES];
}

function redactSecrets(message: string, secrets: string[]): string {
  let out = String(message || '').slice(0, 400);
  // Mask any postgres URI credentials if echoed by a driver error.
  out = out.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, 'postgresql://[redacted]');
  for (const secret of secrets) {
    const clean = secret.trim();
    if (clean.length >= 6) {
      out = out.split(clean).join('[redacted]');
    }
  }
  return out;
}

/**
 * Generates strictly validated idempotent SQL to configure the Supabase storage bucket,
 * create the metadata table, apply RLS policies, and reload the PostgREST schema cache.
 * All identifiers and MIME values are strictly allowlisted before interpolation.
 */
export function buildSupabaseStorageProvisionSql(params: {
  bucket: string;
  tableName: string;
  allowedMimeTypes: AllowedStorageMimeType[];
  maxUploadSizeMb: number;
  useSignedUrls: boolean;
}): string {
  const safeBucket = validateSupabaseBucketName(params.bucket);
  const safeTable = validateSupabaseTableName(params.tableName);
  const safeMimes = sanitizeAllowedMimeTypes(params.allowedMimeTypes);
  const safeMaxMb = Math.min(10, Math.max(1, Math.floor(Number(params.maxUploadSizeMb) || 5)));
  const maxBytes = safeMaxMb * 1024 * 1024;
  const isPublic = params.useSignedUrls ? 'false' : 'true';
  const mimeArrayLiteral = safeMimes.map((m) => `'${m}'`).join(', ');
  const policyBucketSlug = safeBucket.replace(/[^a-zA-Z0-9_]/g, '_');

  return `
-- 1. Create or update Storage bucket (images + text files)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  '${safeBucket}',
  '${safeBucket}',
  ${isPublic},
  ${maxBytes},
  array[${mimeArrayLiteral}]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Create metadata table (idempotent)
create extension if not exists pgcrypto;

create table if not exists public.${safeTable} (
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

-- Upgrade existing tables safely (ensure missing columns & remove legacy image-only check constraint)
alter table public.${safeTable}
  add column if not exists department text,
  add column if not exists uploaded_by_staff_id text,
  add column if not exists uploaded_by_name text;

alter table public.${safeTable}
  drop constraint if exists ${safeTable}_mime_type_check,
  drop constraint if exists ${safeTable}_file_size_bytes_check;

alter table public.${safeTable}
  add constraint ${safeTable}_mime_type_check
    check (mime_type in (${mimeArrayLiteral})),
  add constraint ${safeTable}_file_size_bytes_check
    check (file_size_bytes > 0 and file_size_bytes <= ${maxBytes});

create index if not exists idx_${safeTable}_branch_created
  on public.${safeTable} (branch_id, created_at desc);

-- 3. Schema & table grants for Supabase URL + Anon Key runtime
grant usage on schema public to anon, authenticated;
grant select, insert, delete on table public.${safeTable} to anon, authenticated;

-- 4. Table RLS policies (anon + authenticated)
alter table public.${safeTable} enable row level security;

drop policy if exists "Authenticated users can read ${safeTable}" on public.${safeTable};
drop policy if exists "Authenticated users can insert ${safeTable}" on public.${safeTable};
drop policy if exists "hms_${safeTable}_select" on public.${safeTable};
create policy "hms_${safeTable}_select"
  on public.${safeTable} for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_${safeTable}_insert" on public.${safeTable};
create policy "hms_${safeTable}_insert"
  on public.${safeTable} for insert
  to anon, authenticated
  with check (
    mime_type in (${mimeArrayLiteral})
    and file_size_bytes > 0
    and file_size_bytes <= ${maxBytes}
  );

drop policy if exists "hms_${safeTable}_delete" on public.${safeTable};
create policy "hms_${safeTable}_delete"
  on public.${safeTable} for delete
  to anon, authenticated
  using (true);

-- 5. Storage bucket RLS policies (anon + authenticated)
drop policy if exists "Authenticated users can upload department photos" on storage.objects;
drop policy if exists "Public read access for department photos" on storage.objects;
drop policy if exists "hms_${policyBucketSlug}_read" on storage.objects;
create policy "hms_${policyBucketSlug}_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_insert" on storage.objects;
create policy "hms_${policyBucketSlug}_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_update" on storage.objects;
create policy "hms_${policyBucketSlug}_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = '${safeBucket}')
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${policyBucketSlug}_delete" on storage.objects;
create policy "hms_${policyBucketSlug}_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

-- 6. Reload PostgREST schema cache so API probes succeed immediately
notify pgrst, 'reload schema';
`.trim();
}

async function runViaManagementApi(params: {
  projectRef: string;
  accessToken: string;
  sql: string;
}): Promise<void> {
  const safeRef = validateSupabaseProjectRef(params.projectRef);
  const endpoint = `https://api.supabase.com/v1/projects/${safeRef}/database/query`;

  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query: params.sql }),
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { message?: string; error?: string };
      if (body?.message) detail = `${detail}: ${body.message}`;
      else if (body?.error) detail = `${detail}: ${body.error}`;
    } catch {
      // Keep status-only fallback.
    }
    throw new Error(detail);
  }
}

async function runViaPostgres(params: { databaseUrl: string; sql: string }): Promise<void> {
  const safeUrl = validateSupabasePostgresUrl(params.databaseUrl);
  const client = new Client({
    connectionString: safeUrl,
    connectionTimeoutMillis: 10000,
    query_timeout: 15000,
    statement_timeout: 15000,
    ssl: { rejectUnauthorized: true },
  });

  try {
    await client.connect();
    await client.query(params.sql);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function verifyProvisionedResources(
  bucket: string,
  tableName: string
): Promise<SupabaseProvisionResult['verification']> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      ran: false,
      ok: false,
      storageOk: false,
      storageMessage: 'SUPABASE_URL and SUPABASE_ANON_KEY are required for live verification.',
      tableOk: false,
      tableMessage: 'Verification skipped.',
    };
  }

  let storageOk = false;
  let storageMessage = '';
  let tableOk = false;
  let tableMessage = '';

  try {
    const { error } = await supabase.storage.from(bucket).list('', { limit: 1 });
    if (error) {
      storageMessage = error.message;
    } else {
      storageOk = true;
      storageMessage = `Bucket "${bucket}" reachable.`;
    }
  } catch (err) {
    storageMessage = err instanceof Error ? err.message : 'Bucket verification failed.';
  }

  // Brief retry if PostgREST schema cache is still refreshing.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { error } = await supabase.from(tableName).select('id').limit(1);
      if (!error) {
        tableOk = true;
        tableMessage = `Table "${tableName}" reachable.`;
        break;
      }
      tableMessage = error.message;
      if (attempt === 0 && /schema cache/i.test(error.message)) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        continue;
      }
      break;
    } catch (err) {
      tableMessage = err instanceof Error ? err.message : 'Table verification failed.';
      break;
    }
  }

  return {
    ran: true,
    ok: storageOk && tableOk,
    storageOk,
    storageMessage,
    tableOk,
    tableMessage,
  };
}

/**
 * Automatically provisions the Supabase Storage bucket, allowed MIME types (image + text),
 * metadata table, and RLS policies using the Supabase Management API and/or direct Postgres
 * connection string, then runs a live verification probe.
 */
export async function provisionSupabaseStorage(
  params: ProvisionSupabaseParams
): Promise<SupabaseProvisionResult> {
  const cfg = getSupabaseConfig();
  const safeBucket = validateSupabaseBucketName(params.bucket || cfg.bucket);
  const safeTable = validateSupabaseTableName(params.tableName || cfg.tableName);
  const safeMimes = sanitizeAllowedMimeTypes(params.allowedMimeTypes);
  const safeMaxMb = Math.min(10, Math.max(1, Math.floor(Number(params.maxUploadSizeMb) || 5)));
  const useSignedUrls = Boolean(params.useSignedUrls);
  const mode: SupabaseProvisionMode = params.mode || 'auto';

  const resolvedProjectRefRaw = (params.projectRef || cfg.projectRef || '').trim();
  const safeProjectRef = resolvedProjectRefRaw
    ? validateSupabaseProjectRef(resolvedProjectRefRaw)
    : null;

  const accessToken = (
    params.transientAccessToken ||
    getRuntimeEnv('SUPABASE_ACCESS_TOKEN') ||
    ''
  ).trim();
  const databaseUrl = (
    params.transientDatabaseUrl ||
    getRuntimeEnv('SUPABASE_DATABASE_URL') ||
    ''
  ).trim();

  if (accessToken && /[\r\n\0]/.test(accessToken)) {
    throw new Error('Supabase Personal Access Token cannot contain newline or null characters.');
  }
  if (accessToken.length > 512) {
    throw new Error('Supabase Personal Access Token exceeds maximum length.');
  }

  const sql = buildSupabaseStorageProvisionSql({
    bucket: safeBucket,
    tableName: safeTable,
    allowedMimeTypes: safeMimes,
    maxUploadSizeMb: safeMaxMb,
    useSignedUrls,
  });

  const secretsToRedact = [accessToken, databaseUrl];
  const steps: SupabaseProvisionStep[] = [];
  let methodUsed: 'management-api' | 'postgres' | null = null;

  const shouldTryMgmt = mode === 'auto' || mode === 'management-api';
  const shouldTryPg = mode === 'auto' || mode === 'postgres';

  if (shouldTryMgmt) {
    if (!accessToken) {
      steps.push({
        method: 'management-api',
        status: 'skipped',
        message: 'No SUPABASE_ACCESS_TOKEN provided or stored.',
      });
    } else if (!safeProjectRef) {
      steps.push({
        method: 'management-api',
        status: 'skipped',
        message: 'No Supabase Project Ref detected. Set SUPABASE_URL or SUPABASE_PROJECT_REF.',
      });
    } else {
      try {
        await runViaManagementApi({
          projectRef: safeProjectRef,
          accessToken,
          sql,
        });
        methodUsed = 'management-api';
        steps.push({
          method: 'management-api',
          status: 'ok',
          message: `Provisioned bucket "${safeBucket}", table "public.${safeTable}", and RLS policies via Supabase Management API.`,
        });
      } catch (err) {
        steps.push({
          method: 'management-api',
          status: 'failed',
          message: redactSecrets(
            err instanceof Error ? err.message : 'Management API request failed.',
            secretsToRedact
          ),
        });
      }
    }
  }

  if (!methodUsed && shouldTryPg) {
    if (!databaseUrl) {
      steps.push({
        method: 'postgres',
        status: 'skipped',
        message: 'No SUPABASE_DATABASE_URL provided or stored.',
      });
    } else {
      try {
        await runViaPostgres({ databaseUrl, sql });
        methodUsed = 'postgres';
        steps.push({
          method: 'postgres',
          status: 'ok',
          message: `Provisioned bucket "${safeBucket}", table "public.${safeTable}", and RLS policies via direct Postgres connection.`,
        });
      } catch (err) {
        steps.push({
          method: 'postgres',
          status: 'failed',
          message: redactSecrets(
            err instanceof Error ? err.message : 'Direct Postgres setup failed.',
            secretsToRedact
          ),
        });
      }
    }
  }

  if (!methodUsed) {
    const failed = steps.filter((s) => s.status === 'failed');
    const message =
      failed.length > 0
        ? `Automatic Supabase setup failed (${failed.map((f) => `${f.method}: ${f.message}`).join(' | ')}).`
        : 'Add a Supabase Personal Access Token (SUPABASE_ACCESS_TOKEN) or Postgres Database URL (SUPABASE_DATABASE_URL) in the Encrypted Vault or the one-time setup fields.';

    return {
      ok: false,
      methodUsed: null,
      bucket: safeBucket,
      tableName: safeTable,
      projectRef: safeProjectRef,
      enabledMimeTypes: safeMimes,
      maxUploadSizeMb: safeMaxMb,
      useSignedUrls,
      steps,
      verification: {
        ran: false,
        ok: false,
        storageOk: false,
        storageMessage: '',
        tableOk: false,
        tableMessage: '',
      },
      message,
    };
  }

  const verification = await verifyProvisionedResources(safeBucket, safeTable);
  const message = verification.ok
    ? `Supabase Storage "${safeBucket}" and table "public.${safeTable}" are configured and verified via ${methodUsed === 'management-api' ? 'Management API' : 'Postgres'}.`
    : `SQL completed via ${methodUsed === 'management-api' ? 'Management API' : 'Postgres'}, but live verification reported a warning. Give PostgREST a moment and click Test Storage Connection.`;

  return {
    ok: true,
    methodUsed,
    bucket: safeBucket,
    tableName: safeTable,
    projectRef: safeProjectRef,
    enabledMimeTypes: safeMimes,
    maxUploadSizeMb: safeMaxMb,
    useSignedUrls,
    steps,
    verification,
    message,
  };
}
