import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function readWebSupabaseEnv() {
  return {
    url: import.meta.env.VITE_SUPABASE_URL?.trim(),
    key: import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ||
      import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim(),
  };
}

export function isWebSupabaseConfigured(): boolean {
  const { url, key } = readWebSupabaseEnv();
  return Boolean(url && key);
}

let browserClient: SupabaseClient | undefined;

export function getBrowserSupabaseClient(): SupabaseClient | null {
  const { url, key } = readWebSupabaseEnv();
  if (!url || !key) return null;

  browserClient ??= createClient(url, key);
  return browserClient;
}
