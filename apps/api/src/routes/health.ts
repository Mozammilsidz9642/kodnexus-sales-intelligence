import { Hono } from 'hono';
import { isSupabaseConfigured, type SupabaseEnv } from '../lib/supabase.js';

const liveness = { ok: true, service: 'kodnexus-api', phase: 1 };

export const health = new Hono<{ Bindings: SupabaseEnv }>()
  .get('/health', (c) => c.json(liveness))
  .get('/api/v1/health', (c) => c.json({ ...liveness, supabaseConfigured: isSupabaseConfigured(c.env) }));
