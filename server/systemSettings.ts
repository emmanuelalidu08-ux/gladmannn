import dns from 'node:dns/promises';
import net from 'node:net';
import type {
  EnvVarStatusItem,
  EnvVarStatusState,
  ExternalSiteCategory,
  PaymentGatewaySetting,
  SystemSettingsConfig,
  WebhookEventType,
} from '../src/types/hotel.ts';

export const ALLOWED_EXTERNAL_SITE_CATEGORIES: ExternalSiteCategory[] = [
  'OTA / Booking Channel',
  'Corporate Portal',
  'Webhook Endpoint',
  'CRM & Analytics',
  'Custom Integration',
];

export const ALLOWED_WEBHOOK_EVENTS: WebhookEventType[] = [
  'reservation.created',
  'guest.checked_in',
  'guest.checked_out',
  'payment.received',
  'void.approved',
];

export const ALLOWED_STORAGE_MIMES: Array<'image/jpeg' | 'image/png' | 'image/webp'> = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

export function createDefaultPaymentGateways(): PaymentGatewaySetting[] {
  return [
    {
      id: 'pg_paystack',
      provider: 'Paystack',
      enabled: true,
      mode: 'Test',
      settlementCurrency: 'NGN',
      envSecretName: 'PAYSTACK_SECRET_KEY',
    },
    {
      id: 'pg_flutterwave',
      provider: 'Flutterwave',
      enabled: false,
      mode: 'Test',
      settlementCurrency: 'NGN',
      envSecretName: 'FLUTTERWAVE_SECRET_KEY',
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
        process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY
          ? 'Hybrid'
          : 'Local Encrypted Store',
      maxUploadSizeMb: 5,
      maxImageDimensionPx: 1280,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      useSignedUrls: false,
      signedUrlExpirySeconds: 3600,
    },
    email: {
      senderName: 'Gladmann Hotel HMS',
      fromAddress: 'noreply@gladmannhotel.ng',
      replyToAddress: 'it-support@gladmannhotel.ng',
      welcomeEmailEnabled: true,
      deliveryMode: process.env.RESEND_API_KEY ? 'Live Send' : 'Queue Only',
    },
    paymentGateways: createDefaultPaymentGateways(),
    externalSites: [],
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
    paymentGateways:
      Array.isArray(raw.paymentGateways) && raw.paymentGateways.length > 0
        ? raw.paymentGateways
        : defaults.paymentGateways,
    externalSites: Array.isArray(raw.externalSites) ? raw.externalSites : [],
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
  fallbackName?: string
): EnvVarStatusItem {
  const primaryStatus = classifyEnvValue(process.env[name]);
  if (primaryStatus !== 'missing' || !fallbackName) {
    return {
      name,
      category,
      description,
      required,
      status: primaryStatus,
      fallbackUsed: null,
    };
  }
  const fallbackStatus = classifyEnvValue(process.env[fallbackName]);
  return {
    name,
    category,
    description,
    required,
    status: fallbackStatus,
    fallbackUsed: fallbackStatus !== 'missing' ? fallbackName : null,
  };
}

/**
 * Returns strictly non-secret presence statuses for Render / server environment
 * variables. Never returns secret values, prefixes, or lengths.
 */
export function getEnvironmentIntegrationChecklist(): EnvVarStatusItem[] {
  return [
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
}

function isBlockedIpAddress(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::' || normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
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

/**
 * Validates an external site or webhook URL and blocks unsafe schemes and
 * internal/loopback/metadata hostnames.
 */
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

/**
 * Performs DNS resolution check before an outbound webhook test request to
 * prevent SSRF / DNS rebinding against private or loopback addresses.
 */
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
