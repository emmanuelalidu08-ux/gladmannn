import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { RuntimeCredentialSource } from '../src/types/hotel.ts';
import { getRuntimeEnvInfo, onRuntimeConfigReload } from './runtimeConfig.ts';

export interface SupabaseServerConfig {
  configured: boolean;
  hasUrl: boolean;
  hasAnonKey: boolean;
  bucket: string;
  tableName: string;
  urlSource: RuntimeCredentialSource;
  keySource: RuntimeCredentialSource;
  projectRef: string | null;
  hasAccessToken: boolean;
  accessTokenSource: RuntimeCredentialSource;
  hasDatabaseUrl: boolean;
  databaseUrlSource: RuntimeCredentialSource;
}

interface ResolvedSupabaseEnv {
  url: string;
  anonKey: string;
  bucket: string;
  tableName: string;
  urlSource: RuntimeCredentialSource;
  keySource: RuntimeCredentialSource;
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
 * Reads Supabase configuration from the database-first runtime vault,
 * falling back to server SUPABASE_* env vars and then VITE_SUPABASE_* vars.
 */
function readSupabaseEnv(): ResolvedSupabaseEnv {
  const urlInfo = getRuntimeEnvInfo('SUPABASE_URL', 'VITE_SUPABASE_URL');
  const keyInfo = getRuntimeEnvInfo('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY');
  const bucketInfo = getRuntimeEnvInfo('SUPABASE_STORAGE_BUCKET', 'VITE_SUPABASE_STORAGE_BUCKET');
  const tableInfo = getRuntimeEnvInfo('SUPABASE_PHOTOS_TABLE', 'VITE_SUPABASE_PHOTOS_TABLE');

  return {
    url: urlInfo.value.trim().replace(/\/+$/, ''),
    anonKey: keyInfo.value.trim(),
    bucket: bucketInfo.status !== 'placeholder' && bucketInfo.value.trim()
      ? bucketInfo.value.trim()
      : DEFAULT_STORAGE_BUCKET,
    tableName: tableInfo.status !== 'placeholder' && tableInfo.value.trim()
      ? tableInfo.value.trim()
      : DEFAULT_PHOTOS_TABLE,
    urlSource: urlInfo.source,
    keySource: keyInfo.source,
  };
}

function extractProjectRefFromUrl(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const match = /^([a-z0-9]{10,32})\.supabase\.(?:co|in|net)$/i.exec(host);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Returns a non-secret summary of the current Supabase server configuration.
 */
export function getSupabaseConfig(): SupabaseServerConfig {
  const { url, anonKey, bucket, tableName, urlSource, keySource } = readSupabaseEnv();
  const hasUrl = Boolean(url) && !isPlaceholder(url) && isValidHttpUrl(url);
  const hasAnonKey = Boolean(anonKey) && !isPlaceholder(anonKey);

  const projectRefInfo = getRuntimeEnvInfo('SUPABASE_PROJECT_REF');
  const accessTokenInfo = getRuntimeEnvInfo('SUPABASE_ACCESS_TOKEN');
  const databaseUrlInfo = getRuntimeEnvInfo('SUPABASE_DATABASE_URL');

  const explicitRef =
    projectRefInfo.status === 'configured' && /^[a-z0-9]{10,32}$/i.test(projectRefInfo.value.trim())
      ? projectRefInfo.value.trim().toLowerCase()
      : null;
  const projectRef = explicitRef || (hasUrl ? extractProjectRefFromUrl(url) : null);

  return {
    configured: hasUrl && hasAnonKey,
    hasUrl,
    hasAnonKey,
    bucket,
    tableName,
    urlSource,
    keySource,
    projectRef,
    hasAccessToken: accessTokenInfo.status === 'configured',
    accessTokenSource: accessTokenInfo.source,
    hasDatabaseUrl: databaseUrlInfo.status === 'configured',
    databaseUrlSource: databaseUrlInfo.source,
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig().configured;
}

/**
 * Returns a lazily initialized singleton Supabase client configured from the
 * database-first runtime vault (falling back to environment variables).
 * Automatically re-initializes whenever credentials are rotated or reloaded.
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
 * referencing Settings -> API Keys / environment fallback.
 */
export function requireSupabaseClient(): SupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    throw new SupabaseConfigError(
      'Supabase is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY in System Settings → API Keys & Env Vars or set them in your server environment variables.'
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
  cachedAdminClient = null;
  cachedAdminSignature = '';
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminSignature = '';

/**
 * Returns true if the server-only SUPABASE_SERVICE_ROLE_KEY is configured in the
 * runtime vault or server environment. Never exposed to browser clients.
 */
export function hasSupabaseServiceRoleKey(): boolean {
  const info = getRuntimeEnvInfo('SUPABASE_SERVICE_ROLE_KEY');
  return info.status === 'configured' && Boolean(info.value.trim()) && !isPlaceholder(info.value.trim());
}

/**
 * Returns a server-only privileged Supabase client using SUPABASE_SERVICE_ROLE_KEY
 * when available, falling back to the standard server client otherwise.
 * Must NEVER be returned or serialized to frontend code.
 */
export function getSupabaseAdminClient(): SupabaseClient | null {
  const { url } = readSupabaseEnv();
  const serviceInfo = getRuntimeEnvInfo('SUPABASE_SERVICE_ROLE_KEY');
  const serviceKey = serviceInfo.status === 'configured' ? serviceInfo.value.trim() : '';

  if (url && !isPlaceholder(url) && isValidHttpUrl(url) && serviceKey && !isPlaceholder(serviceKey)) {
    const sig = crypto
      .createHash('sha256')
      .update(url)
      .update('\0admin\0')
      .update(serviceKey)
      .digest('hex');
    if (!cachedAdminClient || cachedAdminSignature !== sig) {
      cachedAdminClient = createClient(url, serviceKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      });
      cachedAdminSignature = sig;
    }
    return cachedAdminClient;
  }
  return getSupabaseClient();
}

/**
 * Returns safe, non-secret configuration allowing authenticated browsers to open
 * Supabase Realtime postgres_changes subscriptions using ONLY the public anon key.
 */
export function getPublicRealtimeConfig(): {
  enabled: boolean;
  url: string;
  anonKey: string;
  tables: string[];
} {
  const { url, anonKey } = readSupabaseEnv();
  const enabled =
    Boolean(url) &&
    Boolean(anonKey) &&
    !isPlaceholder(url) &&
    !isPlaceholder(anonKey) &&
    isValidHttpUrl(url);
  if (!enabled) {
    return { enabled: false, url: '', anonKey: '', tables: [] };
  }
  return {
    enabled: true,
    url,
    anonKey,
    tables: [
      'hms_sync_records',
      'hms_immutable_audit_log',
      'hms_backup_manifests',
      'hms_system_health_events',
    ],
  };
}

onRuntimeConfigReload(() => {
  resetSupabaseClientCache();
});
