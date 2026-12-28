import dns from 'node:dns/promises';
import net from 'node:net';
import type {
  AllowedStorageMimeType,
  CustomEnvVarDefinition,
  CustomSettingSection,
  CustomSettingValueType,
  EnvVarStatusItem,
  EnvVarStatusState,
  ExternalSiteCategory,
  PaymentGatewaySetting,
  SystemSettingsConfig,
} from '../src/types/hotel.ts';
import { getRuntimeEnvInfo } from './runtimeConfig.ts';

export const ALLOWED_EXTERNAL_SITE_CATEGORIES: ExternalSiteCategory[] = [
  'OTA / Booking Channel',
  'Corporate Portal',
  'Webhook Endpoint',
  'CRM & Analytics',
  'Custom Integration',
];

export const DEFAULT_WEBHOOK_EVENTS: string[] = [
  'reservation.created',
  'guest.checked_in',
  'guest.checked_out',
  'payment.received',
  'void.approved',
];

export const ALLOWED_STORAGE_MIMES: AllowedStorageMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
];

export const ALLOWED_CUSTOM_SECTIONS: CustomSettingSection[] = [
  'general',
  'external',
  'storage',
  'email',
  'payments',
  'security',
  'custom',
];

export const ALLOWED_CUSTOM_VALUE_TYPES: CustomSettingValueType[] = [
  'text',
  'number',
  'boolean',
  'url',
  'json',
];

export const ALLOWED_ENV_CATEGORIES: EnvVarStatusItem['category'][] = [
  'Supabase Storage',
  'Email & Notifications',
  'AI Services',
  'Payments',
  'Core & Security',
  'Custom Integration',
];

export function normalizeWebhookEventName(raw: unknown): string | null {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '')
    .slice(0, 48);
  if (cleaned.length < 2) return null;
  return cleaned;
}

export function validateEnvVarName(raw: unknown): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleaned)) {
    throw new Error(
      'Environment variable name must start with a letter and use only uppercase letters, digits, and underscores (e.g. STRIPE_SECRET_KEY).'
    );
  }
  return cleaned;
}

export function validateCustomSettingKey(raw: unknown): string {
  const cleaned = String(raw || '').trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$/.test(cleaned)) {
    throw new Error(
      'Setting key must start with a letter and use only letters, digits, dots, underscores, or hyphens.'
    );
  }
  return cleaned;
}

export function coerceCustomSettingValue(
  valueType: CustomSettingValueType,
  raw: unknown
): string | number | boolean {
  if (valueType === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    const str = String(raw ?? '').trim().toLowerCase();
    return str === 'true' || str === '1' || str === 'yes';
  }
  if (valueType === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      throw new Error('Provide a valid numeric value.');
    }
    return n;
  }
  if (valueType === 'url') {
    const str = String(raw ?? '').trim();
    if (!str) return '';
    return validateSafeExternalUrl(str, false);
  }
  if (valueType === 'json') {
    const str = typeof raw === 'string' ? raw.trim() : JSON.stringify(raw ?? {});
    if (!str) return '{}';
    try {
      const parsed = JSON.parse(str);
      return JSON.stringify(parsed);
    } catch {
      throw new Error('Value must be valid JSON.');
    }
  }
  return String(raw ?? '').trim().slice(0, 1000);
}

export function createDefaultPaymentGateways(): PaymentGatewaySetting[] {
  return [
    {
      id: 'pg_paystack',
      provider: 'Paystack',
      enabled: true,
      mode: 'Test',
      settlementCurrency: 'NGN',
      envSecretName: 'PAYSTACK_SECRET_KEY',
      notes: 'Primary online card & transfer gateway.',
    },
    {
      id: 'pg_flutterwave',
      provider: 'Flutterwave',
      enabled: false,
      mode: 'Test',
      settlementCurrency: 'NGN',
      envSecretName: 'FLUTTERWAVE_SECRET_KEY',
      notes: 'Secondary online checkout provider.',
    },
    {
      id: 'pg_moniepoint',
      provider: 'Moniepoint POS',
      enabled: true,
      mode: 'Live',
      settlementCurrency: 'NGN',
    },
    {
      id: 'pg_opay',
      provider: 'Opay Business',
      enabled: true,
      mode: 'Live',
      settlementCurrency: 'NGN',
    },
    {
      id: 'pg_zenith',
      provider: 'Zenith NIBSS',
      enabled: true,
      mode: 'Live',
      settlementCurrency: 'NGN',
    },
    {
      id: 'pg_gtb',
      provider: 'GTBank Terminal',
      enabled: true,
      mode: 'Live',
      settlementCurrency: 'NGN',
    },
  ];
}

export function createDefaultSystemSettings(): SystemSettingsConfig {
  const nowIso = new Date().toISOString();
  return {
    general: {
      appName: 'Gladmann Hotel Management System',
      primaryDomain:
        process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
          ? process.env.APP_URL.trim()
          : 'https://gladmannhotel.ng',
      supportEmail: 'it-support@gladmannhotel.ng',
      supportPhone: '+234 800 GLADMANN',
      timezone: 'Africa/Lagos',
      currency: 'NGN',
      standardCheckOutTimeWat: '14:00',
      publicBookingEnabled: true,
      maintenanceMode: false,
      maintenanceMessage: '',
    },
    storage: {
      provider:
        getRuntimeEnvInfo('SUPABASE_URL', 'VITE_SUPABASE_URL').status === 'configured' &&
        getRuntimeEnvInfo('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY').status === 'configured'
          ? 'Hybrid'
          : 'Local Encrypted Store',
      maxUploadSizeMb: 5,
      maxImageDimensionPx: 1280,
      allowedMimeTypes: [...ALLOWED_STORAGE_MIMES],
      useSignedUrls: false,
      signedUrlExpirySeconds: 3600,
    },
    email: {
      senderName: 'Gladmann Hotel HMS',
      fromAddress: 'noreply@gladmannhotel.ng',
      replyToAddress: 'it-support@gladmannhotel.ng',
      welcomeEmailEnabled: true,
      deliveryMode: getRuntimeEnvInfo('RESEND_API_KEY').status === 'configured' ? 'Live Send' : 'Queue Only',
    },
    paymentGateways: createDefaultPaymentGateways(),
    externalSites: [],
    customWebhookEvents: [],
    storageProfiles: [],
    emailProfiles: [],
    customEnvVars: [],
    customSettings: [],
    security: {
      mfaRequiredForPrivileged: true,
      sessionIdleTimeoutMinutes: 30,
      maxFailedLoginAttempts: 5,
      allowedCorsOrigins: [],
    },
    updatedAt: nowIso,
    updatedByName: 'System Default',
  };
}

export function ensureSystemSettings(
  raw: Partial<SystemSettingsConfig> | undefined
): SystemSettingsConfig {
  const defaults = createDefaultSystemSettings();
  if (!raw) return defaults;

  return {
    general: {
      ...defaults.general,
      ...(raw.general || {}),
    },
    storage: {
      ...defaults.storage,
      ...(raw.storage || {}),
      allowedMimeTypes:
        Array.isArray(raw.storage?.allowedMimeTypes) && raw.storage.allowedMimeTypes.length > 0
          ? raw.storage.allowedMimeTypes.filter((m) => ALLOWED_STORAGE_MIMES.includes(m))
          : defaults.storage.allowedMimeTypes,
    },
    email: {
      ...defaults.email,
      ...(raw.email || {}),
    },
    paymentGateways: Array.isArray(raw.paymentGateways)
      ? raw.paymentGateways
      : defaults.paymentGateways,
    externalSites: Array.isArray(raw.externalSites) ? raw.externalSites : [],
    customWebhookEvents: Array.isArray(raw.customWebhookEvents)
      ? raw.customWebhookEvents
      : [],
    storageProfiles: Array.isArray(raw.storageProfiles) ? raw.storageProfiles : [],
    emailProfiles: Array.isArray(raw.emailProfiles) ? raw.emailProfiles : [],
    customEnvVars: Array.isArray(raw.customEnvVars) ? raw.customEnvVars : [],
    customSettings: Array.isArray(raw.customSettings) ? raw.customSettings : [],
    security: {
      ...defaults.security,
      ...(raw.security || {}),
      allowedCorsOrigins: Array.isArray(raw.security?.allowedCorsOrigins)
        ? raw.security.allowedCorsOrigins
        : [],
    },
    updatedAt: raw.updatedAt || defaults.updatedAt,
    updatedByName: raw.updatedByName || defaults.updatedByName,
  };
}

function classifyEnvValue(raw: string | undefined): EnvVarStatusState {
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

function checkEnvItem(
  name: string,
  category: EnvVarStatusItem['category'],
  description: string,
  required: boolean,
  fallbackName?: string,
  meta?: { id?: string; isCustom?: boolean }
): EnvVarStatusItem {
  const info = getRuntimeEnvInfo(name, fallbackName);
  return {
    id: meta?.id,
    name,
    category,
    description,
    required,
    status: info.status,
    source: info.source,
    hasDbOverride: info.hasDbOverride,
    keyFingerprint: info.keyFingerprint,
    fallbackUsed: info.fallbackKeyUsed,
    isCustom: meta?.isCustom,
  };
}

/**
 * Returns strictly non-secret presence statuses for Render / server environment
 * variables (built-in plus Super Admin–registered custom variable names).
 * Never returns secret values, prefixes, or lengths.
 */
export function getEnvironmentIntegrationChecklist(
  customEnvVars: CustomEnvVarDefinition[] = []
): EnvVarStatusItem[] {
  const builtIns: EnvVarStatusItem[] = [
    checkEnvItem(
      'SUPABASE_URL',
      'Supabase Storage',
      'Supabase project HTTPS endpoint for storage and metadata inserts.',
      true,
      'VITE_SUPABASE_URL'
    ),
    checkEnvItem(
      'SUPABASE_ANON_KEY',
      'Supabase Storage',
      'Supabase anon key used by the initialized server client.',
      true,
      'VITE_SUPABASE_ANON_KEY'
    ),
    checkEnvItem(
      'SUPABASE_STORAGE_BUCKET',
      'Supabase Storage',
      'Target bucket name for uploaded department photos and files.',
      false,
      'VITE_SUPABASE_STORAGE_BUCKET'
    ),
    checkEnvItem(
      'SUPABASE_PHOTOS_TABLE',
      'Supabase Storage',
      'Database table recording uploaded file URLs, branch IDs, and captions.',
      false,
      'VITE_SUPABASE_PHOTOS_TABLE'
    ),
    checkEnvItem(
      'SUPABASE_PROJECT_REF',
      'Supabase Storage',
      'Optional Supabase project ref (auto-detected from SUPABASE_URL).',
      false
    ),
    checkEnvItem(
      'SUPABASE_ACCESS_TOKEN',
      'Supabase Storage',
      'Optional Personal Access Token for automatic Management API storage setup.',
      false
    ),
    checkEnvItem(
      'SUPABASE_DATABASE_URL',
      'Supabase Storage',
      'Optional Postgres connection string for automatic direct SQL storage setup.',
      false
    ),
    checkEnvItem(
      'RESEND_API_KEY',
      'Email & Notifications',
      'Server-side Resend API key for automated onboarding and password reset emails.',
      false
    ),
    checkEnvItem(
      'EMAIL_FROM',
      'Email & Notifications',
      'Verified sender address used on outbound HMS emails.',
      false
    ),
    checkEnvItem(
      'EMAIL_REPLY_TO',
      'Email & Notifications',
      'Reply-To address for staff and guest email replies.',
      false
    ),
    checkEnvItem(
      'GEMINI_API_KEY',
      'AI Services',
      'Optional server-side API key if AI-powered features are enabled.',
      false
    ),
    checkEnvItem(
      'PAYSTACK_SECRET_KEY',
      'Payments',
      'Server-side Paystack secret key for online payment verification and webhooks.',
      false
    ),
    checkEnvItem(
      'FLUTTERWAVE_SECRET_KEY',
      'Payments',
      'Server-side Flutterwave secret key for online settlement verification.',
      false
    ),
    checkEnvItem(
      'SESSION_SECRET',
      'Core & Security',
      'HMAC-SHA256 secret signing staff session tokens across restarts.',
      true
    ),
    checkEnvItem(
      'APP_URL',
      'Core & Security',
      'Canonical public origin URL used in welcome emails and webhook references.',
      false
    ),
    checkEnvItem(
      'PORT',
      'Core & Security',
      'HTTP listening port (managed automatically by Render / hosting runtime).',
      false
    ),
  ];

  const builtInNames = new Set(builtIns.map((b) => b.name));
  const extras: EnvVarStatusItem[] = [];
  for (const def of customEnvVars) {
    if (builtInNames.has(def.name)) continue;
    extras.push(
      checkEnvItem(def.name, def.category, def.description, def.required, undefined, {
        id: def.id,
        isCustom: true,
      })
    );
  }
  return [...builtIns, ...extras];
}

function isBlockedIpAddress(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (
    normalized === '::1' ||
    normalized === '::' ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd')
  ) {
    return true;
  }
  const v4Match = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (net.isIPv4(v4Match)) {
    const parts = v4Match.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function validateSafeExternalUrl(rawUrl: string, requireHttps = true): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid URL starting with https://.');
  }

  if (requireHttps && parsed.protocol !== 'https:') {
    throw new Error('Webhook and external integration URLs must use https://.');
  }
  if (!requireHttps && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('URL must use https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in URLs are not permitted.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('Local, private, and internal hostnames are not permitted.');
  }

  if (net.isIP(hostname) && isBlockedIpAddress(hostname)) {
    throw new Error('Private, loopback, and link-local IP addresses are not permitted.');
  }

  return parsed.toString();
}

export async function assertSafePublicWebhookTarget(rawUrl: string): Promise<URL> {
  const validated = validateSafeExternalUrl(rawUrl, true);
  const parsed = new URL(validated);
  const hostname = parsed.hostname;

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error('Webhook destination resolves to a blocked internal IP address.');
    }
    return parsed;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Could not resolve webhook hostname "${hostname}".`);
  }
  if (!addresses.length) {
    throw new Error(`Webhook hostname "${hostname}" did not resolve to a public IP.`);
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error('Webhook destination resolves to a blocked private or loopback address.');
    }
  }
  return parsed;
}
