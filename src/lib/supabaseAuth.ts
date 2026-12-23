import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseClient } from './supabaseClient';

export interface SignUpWithEmailOptions {
  email: string;
  password: string;
  /** Optional display name or profile metadata saved in user_metadata. */
  fullName?: string;
  /** Optional branch ID associated with the staff/user profile. */
  branchId?: string;
  /** Optional role hint stored in metadata (never trusted for server authorization). */
  metadata?: Record<string, unknown>;
  /** Path on the current origin to redirect users to after verifying their email. Defaults to "/login". */
  loginPath?: string;
  /** Optional explicit full redirect URL (must share the app origin or an allowed origin). */
  redirectTo?: string;
  /** Optional extra allowed origins for emailRedirectTo validation. */
  allowedOrigins?: string[];
  /** Optional injected SupabaseClient (defaults to env-configured singleton). */
  supabaseClient?: SupabaseClient;
  /** Optional minimum password length. Defaults to 10. */
  minPasswordLength?: number;
}

export interface SignUpWithEmailResult {
  user: User | null;
  /** True when Supabase created/processed the signup without starting a session because email verification is required. */
  requiresEmailConfirmation: boolean;
  /** Exact redirect URL passed to Supabase so the user returns to the login page after verifying. */
  emailRedirectTo: string;
  /** User-friendly confirmation message safe to display directly in the UI. */
  message: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeText(value: string, maxLength = 120): string {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates signup email format and baseline password strength before calling Supabase Auth.
 */
export function validateSignupCredentials(
  email: string,
  password: string,
  minPasswordLength = 10
): { cleanEmail: string } {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
    throw new Error('Please enter a valid email address.');
  }
  if (typeof password !== 'string' || password.length < minPasswordLength) {
    throw new Error(`Password must be at least ${minPasswordLength} characters long.`);
  }
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  if (!hasUpper || !hasLower || !hasDigit || !hasSymbol) {
    throw new Error(
      'Password must include uppercase and lowercase letters, a number, and a special character.'
    );
  }
  return { cleanEmail };
}

/**
 * Builds and validates a safe redirect URL pointing back to the app's login page
 * so Supabase email confirmation links never become open redirects.
 */
export function resolveLoginRedirectUrl(options?: {
  loginPath?: string;
  redirectTo?: string;
  allowedOrigins?: string[];
  defaultOrigin?: string;
}): string {
  const fallbackOrigin =
    options?.defaultOrigin ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');

  const allowedSet = new Set<string>();
  if (fallbackOrigin) {
    try {
      allowedSet.add(new URL(fallbackOrigin).origin);
    } catch {
      // ignore invalid fallback origin
    }
  }
  const configuredAppUrl = (import.meta.env?.VITE_APP_URL || '').trim();
  if (configuredAppUrl) {
    try {
      allowedSet.add(new URL(configuredAppUrl).origin);
    } catch {
      // ignore invalid configured URL
    }
  }
  for (const origin of options?.allowedOrigins || []) {
    try {
      allowedSet.add(new URL(origin).origin);
    } catch {
      // ignore invalid origin
    }
  }

  let candidate: URL;
  if (options?.redirectTo) {
    try {
      candidate = new URL(options.redirectTo);
    } catch {
      throw new Error('The email verification redirect URL is invalid.');
    }
    if (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') {
      throw new Error('The email verification redirect URL must use HTTP or HTTPS.');
    }
    if (allowedSet.size > 0 && !allowedSet.has(candidate.origin)) {
      throw new Error('The email verification redirect URL must match an allowed app origin.');
    }
  } else {
    if (!fallbackOrigin) {
      throw new Error(
        'Cannot determine login redirect URL. Provide redirectTo or run in a browser environment.'
      );
    }
    const rawPath = (options?.loginPath || '/login').trim();
    // Ensure relative path only (prevent protocol-relative "//evil.com" bypasses)
    const safePath =
      rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : `/${rawPath.replace(/^\/+/, '')}`;
    candidate = new URL(safePath, fallbackOrigin);
  }

  if (!candidate.searchParams.has('verified')) {
    candidate.searchParams.set('verified', '1');
  }
  return candidate.toString();
}

/**
 * Signs up a user with Supabase Auth using email confirmation redirect back to the login page.
 *
 * IMPORTANT: Enforcement of email confirmation itself is a server-side setting in the
 * Supabase Dashboard (Authentication -> Providers -> Email -> "Confirm email" ON).
 * Ensure the resolved redirect URL (e.g. "https://<your-domain>/login?verified=1" or
 * wildcard "https://<your-domain>/login*") is also allowlisted in
 * Authentication -> URL Configuration -> Redirect URLs.
 */
export async function signUpUserWithEmailConfirmation(
  options: SignUpWithEmailOptions
): Promise<SignUpWithEmailResult> {
  const { cleanEmail } = validateSignupCredentials(
    options.email,
    options.password,
    options.minPasswordLength ?? 10
  );

  const client = options.supabaseClient ?? getSupabaseClient();
  if (!client) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before signing up users.'
    );
  }

  const emailRedirectTo = resolveLoginRedirectUrl({
    loginPath: options.loginPath ?? '/login',
    redirectTo: options.redirectTo,
    allowedOrigins: options.allowedOrigins,
  });

  const userMetadata: Record<string, unknown> = {
    ...(options.metadata || {}),
    ...(options.fullName ? { full_name: sanitizeText(options.fullName, 120) } : {}),
    ...(options.branchId ? { branch_id: sanitizeText(options.branchId, 64) } : {}),
  };

  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password: options.password,
    options: {
      emailRedirectTo,
      ...(Object.keys(userMetadata).length > 0 ? { data: userMetadata } : {}),
    },
  });

  if (error) {
    console.error('Supabase signUp error:', error);
    // Return generic safe message to avoid leaking internal auth details
    throw new Error('Unable to complete signup right now. Please check your details and try again.');
  }

  const requiresEmailConfirmation = !data.session;

  return {
    user: data.user ?? null,
    requiresEmailConfirmation,
    emailRedirectTo,
    message: requiresEmailConfirmation
      ? 'If this email is eligible, a verification link has been sent. Please verify your email, then sign in on the login page.'
      : 'Account created. You can now sign in. (Note: enable "Confirm email" in Supabase Auth settings to require email verification before login.)',
  };
}

/**
 * Resends the Supabase signup confirmation email redirecting back to the login page.
 */
export async function resendSignupConfirmationEmail(
  email: string,
  options?: {
    loginPath?: string;
    redirectTo?: string;
    allowedOrigins?: string[];
    supabaseClient?: SupabaseClient;
  }
): Promise<{ emailRedirectTo: string; message: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
    throw new Error('Please enter a valid email address.');
  }

  const client = options?.supabaseClient ?? getSupabaseClient();
  if (!client) {
    throw new Error('Supabase is not configured.');
  }

  const emailRedirectTo = resolveLoginRedirectUrl({
    loginPath: options?.loginPath ?? '/login',
    redirectTo: options?.redirectTo,
    allowedOrigins: options?.allowedOrigins,
  });

  const { error } = await client.auth.resend({
    type: 'signup',
    email: cleanEmail,
    options: { emailRedirectTo },
  });

  if (error) {
    console.error('Supabase resend confirmation error:', error);
    throw new Error('Unable to resend verification email right now. Please try again later.');
  }

  return {
    emailRedirectTo,
    message: 'If an unverified account matches that email, a fresh verification link has been sent.',
  };
}
