import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseServerConfig {
  configured: boolean;
  hasUrl: boolean;
  hasAnonKey: boolean;
  bucket: string;
  tableName: string;
}

interface ResolvedSupabaseEnv {
  url: string;
  anonKey: string;
  bucket: string;
  tableName: string;
}

const DEFAULT_STORAGE_BUCKET = 'department-photos';
const DEFAULT_PHOTOS_TABLE = 'department_photos';

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isPlaceholder(value: string): boolean {
  return (
    !value ||
    value.includes('YOUR_PROJECT_REF') ||
    value.includes('YOUR_SUPABASE_ANON_KEY') ||
    value.includes('REPLACE_WITH_')
  );
}

/**
 * Reads Supabase configuration from Render runtime environment variables.
 * Prefers server-side SUPABASE_* vars; falls back to VITE_SUPABASE_* if only
 * those are defined in a shared Render environment.
 */
function readSupabaseEnv(): ResolvedSupabaseEnv {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const bucket = (
    process.env.SUPABASE_STORAGE_BUCKET ||
    process.env.VITE_SUPABASE_STORAGE_BUCKET ||
    DEFAULT_STORAGE_BUCKET
  ).trim();
  const tableName = (
    process.env.SUPABASE_PHOTOS_TABLE ||
    process.env.VITE_SUPABASE_PHOTOS_TABLE ||
    DEFAULT_PHOTOS_TABLE
  ).trim();

  return {
    url,
    anonKey,
    bucket: bucket || DEFAULT_STORAGE_BUCKET,
    tableName: tableName || DEFAULT_PHOTOS_TABLE,
  };
}

/**
 * Returns a non-secret summary of the current Supabase server configuration.
 */
export function getSupabaseConfig(): SupabaseServerConfig {
  const { url, anonKey, bucket, tableName } = readSupabaseEnv();
  const hasUrl = Boolean(url) && !isPlaceholder(url) && isValidHttpUrl(url);
  const hasAnonKey = Boolean(anonKey) && !isPlaceholder(anonKey);

  return {
    configured: hasUrl && hasAnonKey,
    hasUrl,
    hasAnonKey,
    bucket,
    tableName,
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig().configured;
}

/**
 * Returns a lazily initialized singleton Supabase client configured from
 * Render environment variables (SUPABASE_URL and SUPABASE_ANON_KEY).
 * Returns null if the required environment variables are missing or invalid.
 */
export function getSupabaseClient(): SupabaseClient | null {
  const { url, anonKey } = readSupabaseEnv();
  const hasValidUrl = Boolean(url) && !isPlaceholder(url) && isValidHttpUrl(url);
  const hasValidKey = Boolean(anonKey) && !isPlaceholder(anonKey);

  if (!hasValidUrl || !hasValidKey) {
    return null;
  }

  const signature = crypto
    .createHash('sha256')
    .update(url)
    .update('\0')
    .update(anonKey)
    .digest('hex');
  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    cachedSignature = signature;
  }

  return cachedClient;
}

/**
 * Returns the initialized Supabase client or throws a clear configuration error
 * referencing Render's required environment variables.
 */
export function requireSupabaseClient(): SupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    throw new SupabaseConfigError(
      'Supabase is not configured on the server. Set SUPABASE_URL and SUPABASE_ANON_KEY in your Render environment variables.'
    );
  }
  return client;
}

export class SupabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseConfigError';
  }
}

export function resetSupabaseClientCache(): void {
  cachedClient = null;
  cachedSignature = '';
}
