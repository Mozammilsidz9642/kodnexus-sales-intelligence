import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SupabaseEnv = {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

function readSetting(key: keyof SupabaseEnv, bindings?: SupabaseEnv): string | undefined {
  const value = bindings?.[key] ?? (typeof process === 'undefined' ? undefined : process.env[key]);
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function isSupabaseConfigured(bindings?: SupabaseEnv): boolean {
  return Boolean(
    readSetting('SUPABASE_URL', bindings) &&
    readSetting('SUPABASE_ANON_KEY', bindings) &&
    readSetting('SUPABASE_SERVICE_ROLE_KEY', bindings),
  );
}

const serverAuthOptions = {
  autoRefreshToken: false,
  detectSessionInUrl: false,
  persistSession: false,
};

/** Request-scoped client that queries PostgREST under the caller's RLS policies. */
export function createUserSupabaseClient(token: string, bindings?: SupabaseEnv): SupabaseClient | null {
  const url = readSetting('SUPABASE_URL', bindings);
  const key = readSetting('SUPABASE_ANON_KEY', bindings);
  if (!url || !key || !token.trim()) return null;

  return createClient(url, key, {
    auth: serverAuthOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

/** For trusted server operations that explicitly require bypassing RLS. */
export function createAdminSupabaseClient(bindings?: SupabaseEnv): SupabaseClient | null {
  const url = readSetting('SUPABASE_URL', bindings);
  const key = readSetting('SUPABASE_SERVICE_ROLE_KEY', bindings);
  if (!url || !key) return null;

  return createClient(url, key, { auth: serverAuthOptions });
}
