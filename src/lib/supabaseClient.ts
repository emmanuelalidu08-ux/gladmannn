import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = import.meta.env ?? {};

export const SUPABASE_STORAGE_BUCKET: string =
  env.VITE_SUPABASE_STORAGE_BUCKET || 'department-photos';

export const SUPABASE_PHOTOS_TABLE: string =
  env.VITE_SUPABASE_PHOTOS_TABLE || 'department_photos';

const supabaseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const supabaseAnonKey = (env.VITE_SUPABASE_ANON_KEY || '').trim();

let cachedClient: SupabaseClient | null = null;

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSupabaseConfigured(): boolean {
  return (
    Boolean(supabaseUrl) &&
    Boolean(supabaseAnonKey) &&
    isValidHttpUrl(supabaseUrl) &&
    !supabaseUrl.includes('YOUR_PROJECT_REF') &&
    !supabaseAnonKey.includes('YOUR_SUPABASE_ANON_KEY')
  );
}

/**
 * Lazily returns a singleton Supabase client when VITE_SUPABASE_URL and
 * VITE_SUPABASE_ANON_KEY are configured. Returns null otherwise so the app
 * remains usable in non-Supabase environments.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }
  return cachedClient;
}
