import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export type SupabaseEnv = {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  OUTREACH_WEBHOOK_SECRET?: string;
  OUTREACH_FROM_EMAIL?: string;
  RESEND_WEBHOOK_SECRET?: string;
};

const urlKeys = ['SUPABASE_URL'] as const;
const publicKeyNames = ['SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY'] as const;
const adminKeyNames = ['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY'] as const;

function readFrom(source: SupabaseEnv | undefined, keys: readonly (keyof SupabaseEnv)[]) {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
}

function loadLocalSupabaseEnv(): void {
  if (typeof process === 'undefined' || process.release?.name !== 'node') return;

  let local: SupabaseEnv;
  try {
    const contents = readFileSync(new URL('../../../../.env', import.meta.url), 'utf8');
    local = parseEnv(contents.replace(/^\uFEFF/, ''));
  } catch {
    // The file is optional. Configuration can still come from the runtime environment.
    return;
  }

  for (const keys of [urlKeys, publicKeyNames, adminKeyNames, ['OUTREACH_WEBHOOK_SECRET'], ['RESEND_WEBHOOK_SECRET'], ['OUTREACH_FROM_EMAIL']] as const) {
    // A runtime alias takes priority even if the file uses the primary name.
    if (readFrom(process.env, keys)) continue;
    for (const key of keys) {
      const value = local[key];
      if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
    }
  }
}

loadLocalSupabaseEnv();

function readSettings(bindings?: SupabaseEnv) {
  const environment = typeof process === 'undefined' ? undefined : process.env;
  return {
    url: readFrom(bindings, urlKeys) ?? readFrom(environment, urlKeys),
    publicKey: readFrom(bindings, publicKeyNames) ?? readFrom(environment, publicKeyNames),
    adminKey: readFrom(bindings, adminKeyNames) ?? readFrom(environment, adminKeyNames),
  };
}

export function isSupabaseConfigured(bindings?: SupabaseEnv): boolean {
  const { url, publicKey, adminKey } = readSettings(bindings);
  return Boolean(url && publicKey && adminKey);
}

const serverAuthOptions = {
  autoRefreshToken: false,
  detectSessionInUrl: false,
  persistSession: false,
};

export function createPublicSupabaseClient(bindings?: SupabaseEnv): SupabaseClient | null {
  const { url, publicKey } = readSettings(bindings);
  return url && publicKey ? createClient(url, publicKey, { auth: serverAuthOptions }) : null;
}

/** Request-scoped client that queries PostgREST under the caller's RLS policies. */
export function createUserSupabaseClient(token: string, bindings?: SupabaseEnv): SupabaseClient | null {
  const { url, publicKey } = readSettings(bindings);
  if (!url || !publicKey || !token.trim()) return null;

  return createClient(url, publicKey, {
    auth: serverAuthOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

/** For trusted server operations that explicitly require bypassing RLS. */
export function createAdminSupabaseClient(bindings?: SupabaseEnv): SupabaseClient | null {
  const { url, adminKey } = readSettings(bindings);
  if (!url || !adminKey) return null;

  return createClient(url, adminKey, { auth: serverAuthOptions });
}
