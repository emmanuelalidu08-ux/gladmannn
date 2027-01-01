import crypto from 'node:crypto';
import type {
  EnvVarStatusItem,
  EnvVarStatusState,
  RuntimeCredentialSource,
  RuntimeCredentialsPayload,
  RuntimeCredentialView,
  StoredRuntimeSecretRecord,
} from '../src/types/hotel.ts';
import { decryptSensitive, encryptSensitive } from './auth.ts';
import type { HotelDatabase } from './seed.ts';
import { validateEnvVarName, validateSafeExternalUrl } from './systemSettings.ts';

interface CredentialCatalogDefinition {
  key: string;
  category: EnvVarStatusItem['category'];
  label: string;
  description: string;
  isSecret: boolean;
  required: boolean;
  fallbackKey?: string;
}

interface VaultEntry {
  key: string;
  value: string;
  category: EnvVarStatusItem['category'];
  label: string;
  description: string;
  isSecret: boolean;
  keyFingerprint: string;
  updatedAt: string;
  updatedByName: string;
}

/**
 * Bootstrap keys that must NEVER be overridden via the database UI so an
 * accidental change cannot break session signing or decrypting the vault itself.
 */
export const PROTECTED_BOOTSTRAP_KEYS = new Set<string>([
  'ENCRYPTION_KEY',
  'SESSION_SECRET',
  'GLADMANN_DATA_DIR',
  'PORT',
  'HOST',
  'NODE_ENV',
]);

export const MANAGED_CREDENTIAL_CATALOG: CredentialCatalogDefinition[] = [
  {
    key: 'SUPABASE_URL',
    category: 'Supabase Storage',
    label: 'Supabase Project URL',
    description: 'HTTPS endpoint for Supabase Storage buckets and metadata inserts.',
    isSecret: false,
    required: true,
    fallbackKey: 'VITE_SUPABASE_URL',
  },
  {
    key: 'SUPABASE_ANON_KEY',
    category: 'Supabase Storage',
    label: 'Supabase Anon / Publishable Key',
    description: 'API key used by the dynamically initialized server Supabase client.',
    isSecret: true,
    required: true,
    fallbackKey: 'VITE_SUPABASE_ANON_KEY',
  },
  {
    key: 'SUPABASE_STORAGE_BUCKET',
    category: 'Supabase Storage',
    label: 'Supabase Storage Bucket',
    description: 'Target storage bucket for department photos and repair attachments.',
    isSecret: false,
    required: false,
    fallbackKey: 'VITE_SUPABASE_STORAGE_BUCKET',
  },
  {
    key: 'SUPABASE_PHOTOS_TABLE',
    category: 'Supabase Storage',
    label: 'Supabase Photos Table',
    description: 'Database table storing uploaded photo URLs, branch IDs, and captions.',
    isSecret: false,
    required: false,
    fallbackKey: 'VITE_SUPABASE_PHOTOS_TABLE',
  },
  {
    key: 'SUPABASE_PROJECT_REF',
    category: 'Supabase Storage',
    label: 'Supabase Project Ref (Optional)',
    description: 'Short Supabase project ID; auto-detected from SUPABASE_URL if left empty.',
    isSecret: false,
    required: false,
  },
  {
    key: 'SUPABASE_ACCESS_TOKEN',
    category: 'Supabase Storage',
    label: 'Supabase Personal Access Token (Auto-Setup)',
    description: 'Optional admin token for the Management API to auto-create buckets, tables, and RLS policies. May be revoked after setup.',
    isSecret: true,
    required: false,
  },
  {
    key: 'SUPABASE_DATABASE_URL',
    category: 'Supabase Storage',
    label: 'Supabase Postgres Database URL (Auto-Setup)',
    description: 'Optional Postgres connection string used as an alternative or fallback to run automatic storage schema setup.',
    isSecret: true,
    required: false,
  },
  {
    key: 'SUPABASE_SERVICE_ROLE_KEY',
    category: 'Supabase Storage',
    label: 'Supabase Service Role Key (Server Backups & Sync)',
    description: 'Server-only privileged key used for encrypted off-site backups, immutable audit log replication, and sync writes. Never exposed to browser code.',
    isSecret: true,
    required: false,
  },
  {
    key: 'RESEND_API_KEY',
    category: 'Email & Notifications',
    label: 'Resend API Key',
    description: 'API key for automated staff onboarding and password reset emails.',
    isSecret: true,
    required: false,
  },
  {
    key: 'EMAIL_FROM',
    category: 'Email & Notifications',
    label: 'Outbound From Address',
    description: 'Verified sender header used on transactional HMS emails.',
    isSecret: false,
    required: false,
  },
  {
    key: 'EMAIL_REPLY_TO',
    category: 'Email & Notifications',
    label: 'Outbound Reply-To Address',
    description: 'Address where staff and guest replies are routed.',
    isSecret: false,
    required: false,
  },
  {
    key: 'PAYSTACK_SECRET_KEY',
    category: 'Payments',
    label: 'Paystack Secret Key',
    description: 'Server-side secret for Paystack payment verification and webhooks.',
    isSecret: true,
    required: false,
  },
  {
    key: 'FLUTTERWAVE_SECRET_KEY',
    category: 'Payments',
    label: 'Flutterwave Secret Key',
    description: 'Server-side secret for Flutterwave settlement verification.',
    isSecret: true,
    required: false,
  },
  {
    key: 'GEMINI_API_KEY',
    category: 'AI Services',
    label: 'Gemini API Key',
    description: 'Optional server-side API key if AI features are enabled.',
    isSecret: true,
    required: false,
  },
  {
    key: 'APP_URL',
    category: 'Core & Security',
    label: 'Canonical Public App URL',
    description: 'Public origin URL embedded in onboarding emails and webhook metadata.',
    isSecret: false,
    required: false,
  },
];

const MANAGED_CATALOG_MAP = new Map(MANAGED_CREDENTIAL_CATALOG.map((d) => [d.key, d]));

// In-memory hot-reloaded runtime vault populated from encrypted DB records.
const runtimeVault = new Map<string, VaultEntry>();
const reloadListeners = new Set<() => void>();
let lastBootstrappedAt: string | null = null;

export function onRuntimeConfigReload(listener: () => void): () => void {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}

function notifyReloadListeners(): void {
  for (const listener of reloadListeners) {
    try {
      listener();
    } catch (err) {
      console.error('Runtime config reload listener failed:', err);
    }
  }
}

export function classifyEnvValue(raw: string | undefined | null): EnvVarStatusState {
  const val = String(raw || '').trim();
  if (!val) return 'missing';
  if (
    val.includes('YOUR_PROJECT_REF') ||
    val.includes('YOUR_SUPABASE_ANON_KEY') ||
    val.includes('REPLACE_WITH_') ||
    val === 'MY_GEMINI_API_KEY' ||
    val === 'MY_APP_URL'
  ) {
    return 'placeholder';
  }
  return 'configured';
}

export function isSecretCredentialKey(key: string): boolean {
  const catalog = MANAGED_CATALOG_MAP.get(key);
  if (catalog) return catalog.isSecret;
  return /(KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|PRIVATE|DSN|APIKEY|SIGNING|AUTH)/i.test(key);
}

export function computeCredentialFingerprint(value: string): string {
  const clean = String(value || '').trim();
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 12);
}

export function maskCredentialPreview(value: string, isSecret: boolean): string {
  const clean = String(value || '').trim();
  if (!clean) return '';
  if (!isSecret) {
    return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
  }
  if (clean.length <= 4) return '••••';
  return `••••••••${clean.slice(-4)}`;
}

export function getEncryptionKeySource(): 'ENCRYPTION_KEY' | 'SESSION_SECRET' | 'derived-dev' {
  const enc = String(process.env.ENCRYPTION_KEY || '').trim();
  if (enc && !enc.includes('REPLACE_WITH_')) return 'ENCRYPTION_KEY';
  const sess = String(process.env.SESSION_SECRET || '').trim();
  if (sess && !sess.includes('REPLACE_WITH_')) return 'SESSION_SECRET';
  return 'derived-dev';
}

/**
 * Queries the database's encrypted `systemSecrets` store and atomically reloads
 * the in-memory runtime vault, then fires client cache invalidation hooks so
 * integrations pick up updated credentials immediately without restarts.
 */
export function syncRuntimeConfigFromDb(db: HotelDatabase): void {
  const secrets = db.systemSecrets || {};
  const nextVault = new Map<string, VaultEntry>();

  for (const [rawKey, record] of Object.entries(secrets)) {
    if (!record || typeof record !== 'object') continue;
    const key = rawKey.trim().toUpperCase();
    if (!key || PROTECTED_BOOTSTRAP_KEYS.has(key)) continue;

    const decrypted = decryptSensitive(record.encryptedValue).trim();
    if (!decrypted) continue;

    const catalog = MANAGED_CATALOG_MAP.get(key);
    nextVault.set(key, {
      key,
      value: decrypted,
      category: record.category || catalog?.category || 'Custom Integration',
      label: record.label || catalog?.label || key,
      description: record.description || catalog?.description || 'Database-stored runtime override.',
      isSecret: catalog ? catalog.isSecret : Boolean(record.isSecret),
      keyFingerprint: record.keyFingerprint || computeCredentialFingerprint(decrypted),
      updatedAt: record.updatedAt || new Date().toISOString(),
      updatedByName: record.updatedByName || 'Super Administrator',
    });
  }

  runtimeVault.clear();
  for (const [k, v] of nextVault.entries()) {
    runtimeVault.set(k, v);
  }
  lastBootstrappedAt = new Date().toISOString();
  notifyReloadListeners();
}

/**
 * Bootstrap helper called once at server startup (or manually via reload API).
 * Reads the persisted database first and falls back to process.env at lookup time.
 */
export function bootstrapRuntimeConfig(loadDb: () => HotelDatabase): RuntimeCredentialsPayload {
  const db = loadDb();
  syncRuntimeConfigFromDb(db);
  return buildRuntimeCredentialsPayload(db);
}

export interface ResolvedRuntimeEnvInfo {
  value: string;
  source: RuntimeCredentialSource;
  status: EnvVarStatusState;
  hasDbOverride: boolean;
  hasEnvFallback: boolean;
  fallbackKeyUsed: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
  keyFingerprint: string | null;
}

/**
 * Resolves a single runtime setting with strict precedence:
 *   1. Decrypted database override (if present & valid)
 *   2. Server process.env[key] fallback
 *   3. Optional fallbackKey (e.g. VITE_SUPABASE_*) in database or process.env
 */
export function getRuntimeEnvInfo(key: string, fallbackKey?: string): ResolvedRuntimeEnvInfo {
  const normalized = key.trim().toUpperCase();
  const catalog = MANAGED_CATALOG_MAP.get(normalized);
  const effectiveFallback = fallbackKey || catalog?.fallbackKey;

  const dbEntry = !PROTECTED_BOOTSTRAP_KEYS.has(normalized) ? runtimeVault.get(normalized) : undefined;
  const primaryEnvRaw = String(process.env[normalized] || '').trim();
  const primaryEnvStatus = classifyEnvValue(primaryEnvRaw);
  const fallbackEnvRaw = effectiveFallback ? String(process.env[effectiveFallback] || '').trim() : '';
  const fallbackEnvStatus = effectiveFallback ? classifyEnvValue(fallbackEnvRaw) : 'missing';

  const hasEnvFallback = primaryEnvStatus === 'configured' || fallbackEnvStatus === 'configured';

  if (dbEntry && dbEntry.value) {
    const dbStatus = classifyEnvValue(dbEntry.value);
    return {
      value: dbEntry.value,
      source: 'database',
      status: dbStatus,
      hasDbOverride: true,
      hasEnvFallback,
      fallbackKeyUsed: null,
      updatedAt: dbEntry.updatedAt,
      updatedByName: dbEntry.updatedByName,
      keyFingerprint: dbEntry.keyFingerprint,
    };
  }

  if (primaryEnvStatus === 'configured') {
    return {
      value: primaryEnvRaw,
      source: 'env',
      status: 'configured',
      hasDbOverride: false,
      hasEnvFallback: true,
      fallbackKeyUsed: null,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: computeCredentialFingerprint(primaryEnvRaw),
    };
  }

  if (effectiveFallback && fallbackEnvStatus === 'configured') {
    return {
      value: fallbackEnvRaw,
      source: 'env',
      status: 'configured',
      hasDbOverride: false,
      hasEnvFallback: true,
      fallbackKeyUsed: effectiveFallback,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: computeCredentialFingerprint(fallbackEnvRaw),
    };
  }

  if (primaryEnvStatus === 'placeholder' || fallbackEnvStatus === 'placeholder') {
    return {
      value: primaryEnvRaw || fallbackEnvRaw,
      source: 'placeholder',
      status: 'placeholder',
      hasDbOverride: false,
      hasEnvFallback: false,
      fallbackKeyUsed: primaryEnvStatus === 'placeholder' ? null : effectiveFallback || null,
      updatedAt: null,
      updatedByName: null,
      keyFingerprint: null,
    };
  }

  return {
    value: '',
    source: 'missing',
    status: 'missing',
    hasDbOverride: false,
    hasEnvFallback: false,
    fallbackKeyUsed: null,
    updatedAt: null,
    updatedByName: null,
    keyFingerprint: null,
  };
}

/**
 * Returns the effective value for a runtime variable (DB override first,
 * process.env fallback second, empty string otherwise).
 */
export function getRuntimeEnv(key: string, fallbackKey?: string): string {
  const info = getRuntimeEnvInfo(key, fallbackKey);
  if (info.status === 'placeholder') return '';
  return info.value;
}

export function validateRuntimeCredentialKey(rawKey: unknown): string {
  const normalized = validateEnvVarName(rawKey);
  if (PROTECTED_BOOTSTRAP_KEYS.has(normalized)) {
    throw new Error(
      `"${normalized}" is a protected server bootstrap key and must be configured in server environment variables, not the database.`
    );
  }
  return normalized;
}

export function validateRuntimeCredentialValue(key: string, rawValue: unknown): string {
  const value = String(rawValue ?? '').trim();
  if (!value) {
    throw new Error(`Provide a non-empty value for "${key}". To clear an override, use Revert to Env.`);
  }
  if (value.length > 4096) {
    throw new Error(`Value for "${key}" exceeds the maximum length of 4096 characters.`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Value for "${key}" cannot contain newline or null characters.`);
  }
  if (classifyEnvValue(value) === 'placeholder') {
    throw new Error(`Replace placeholder text with a real value for "${key}".`);
  }

  if (key === 'SUPABASE_PROJECT_REF') {
    if (!/^[a-z0-9]{10,32}$/i.test(value)) {
      throw new Error('SUPABASE_PROJECT_REF must be a 10–32 character alphanumeric Supabase project ID.');
    }
    return value.toLowerCase();
  }
  if (key === 'SUPABASE_DATABASE_URL') {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error('SUPABASE_DATABASE_URL must be a valid postgres:// or postgresql:// connection string.');
    }
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error('SUPABASE_DATABASE_URL must start with postgres:// or postgresql://.');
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
      throw new Error('SUPABASE_DATABASE_URL cannot point to a private or loopback host.');
    }
    if (
      !host.endsWith('.supabase.co') &&
      !host.endsWith('.supabase.com') &&
      !host.endsWith('.supabase.net')
    ) {
      throw new Error('SUPABASE_DATABASE_URL must point to a Supabase database host (*.supabase.co / *.supabase.com / *.supabase.net).');
    }
    return value;
  }
  if (key.endsWith('_URL')) {
    return validateSafeExternalUrl(value, key === 'SUPABASE_URL');
  }
  if (key === 'EMAIL_REPLY_TO' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new Error('EMAIL_REPLY_TO must be a valid email address.');
  }
  if (key === 'EMAIL_FROM') {
    const bare = value.match(/<([^>]+)>/)?.[1]?.trim() || value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bare)) {
      throw new Error('EMAIL_FROM must be an email address or "Display Name <email@domain.com>".');
    }
  }
  return value;
}

/**
 * Encrypts and persists a single runtime credential override into `db.systemSecrets`.
 * Caller is responsible for wrapping in `withTransaction` and calling `syncRuntimeConfigFromDb(db)`.
 */
export function setEncryptedSecretOnDb(
  db: HotelDatabase,
  params: {
    key: string;
    value: string;
    category?: EnvVarStatusItem['category'];
    label?: string;
    description?: string;
    isSecret?: boolean;
    actorStaffId: string;
    actorName: string;
  }
): StoredRuntimeSecretRecord {
  const key = validateRuntimeCredentialKey(params.key);
  const validatedValue = validateRuntimeCredentialValue(key, params.value);
  const catalog = MANAGED_CATALOG_MAP.get(key);
  const isSecret =
    catalog !== undefined
      ? catalog.isSecret
      : typeof params.isSecret === 'boolean'
        ? params.isSecret
        : isSecretCredentialKey(key);

  if (!db.systemSecrets || typeof db.systemSecrets !== 'object') {
    db.systemSecrets = {};
  }

  const nowIso = new Date().toISOString();
  const existing = db.systemSecrets[key];
  const record: StoredRuntimeSecretRecord = {
    key,
    category: params.category || existing?.category || catalog?.category || 'Custom Integration',
    label: (params.label || existing?.label || catalog?.label || key).trim().slice(0, 100),
    description: (
      params.description ||
      existing?.description ||
      catalog?.description ||
      'Database-stored runtime override.'
    )
      .trim()
      .slice(0, 240),
    isSecret,
    encryptedValue: encryptSensitive(validatedValue),
    keyFingerprint: computeCredentialFingerprint(validatedValue),
    updatedAt: nowIso,
    updatedByStaffId: params.actorStaffId,
    updatedByName: params.actorName,
  };

  db.systemSecrets[key] = record;
  return record;
}

/**
 * Builds the non-secret masked UI payload for the Super Administrator credential vault.
 * Plaintext secret values are never returned to the browser.
 */
export function buildRuntimeCredentialsPayload(db: HotelDatabase): RuntimeCredentialsPayload {
  const storedSecrets = db.systemSecrets || {};
  const customEnvVars = db.systemSettings?.customEnvVars || [];

  const keyOrder: string[] = [];
  const seen = new Set<string>();
  const addKey = (k: string) => {
    const up = k.trim().toUpperCase();
    if (!up || seen.has(up)) return;
    seen.add(up);
    keyOrder.push(up);
  };

  for (const def of MANAGED_CREDENTIAL_CATALOG) addKey(def.key);
  for (const k of Object.keys(storedSecrets)) addKey(k);
  for (const custom of customEnvVars) addKey(custom.name);

  const customDefMap = new Map(customEnvVars.map((c) => [c.name.trim().toUpperCase(), c]));

  const credentials: RuntimeCredentialView[] = keyOrder.map((key) => {
    const catalog = MANAGED_CATALOG_MAP.get(key);
    const stored = storedSecrets[key];
    const customDef = customDefMap.get(key);
    const isProtected = PROTECTED_BOOTSTRAP_KEYS.has(key);
    const info = getRuntimeEnvInfo(key, catalog?.fallbackKey);
    const isSecret = catalog
      ? catalog.isSecret
      : stored
        ? Boolean(stored.isSecret)
        : isSecretCredentialKey(key);

    return {
      key,
      category: catalog?.category || stored?.category || customDef?.category || 'Custom Integration',
      label: catalog?.label || stored?.label || key,
      description:
        catalog?.description ||
        stored?.description ||
        customDef?.description ||
        'Server-side runtime configuration variable.',
      isSecret,
      required: catalog?.required ?? customDef?.required ?? false,
      protected: isProtected,
      status: info.status,
      source: info.source,
      hasDbOverride: info.hasDbOverride,
      hasEnvFallback: info.hasEnvFallback,
      fallbackKeyUsed: info.fallbackKeyUsed,
      maskedPreview:
        info.status === 'configured' ? maskCredentialPreview(info.value, isSecret) : '',
      keyFingerprint: info.keyFingerprint,
      updatedAt: stored?.updatedAt || info.updatedAt,
      updatedByName: stored?.updatedByName || info.updatedByName,
    };
  });

  return {
    credentials,
    summary: {
      total: credentials.length,
      dbOverrides: credentials.filter((c) => c.source === 'database').length,
      envFallbacks: credentials.filter((c) => c.source === 'env').length,
      missing: credentials.filter((c) => c.status !== 'configured').length,
      lastBootstrappedAt,
      encryptionKeySource: getEncryptionKeySource(),
    },
    protectedKeys: Array.from(PROTECTED_BOOTSTRAP_KEYS),
  };
}
