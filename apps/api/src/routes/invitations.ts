import { teamMemberInviteSchema } from '@kodnexus/shared';
import { Hono } from 'hono';
import { parseUuid } from '../middleware/role-context.js';
import { createAdminSupabaseClient, createPublicSupabaseClient, type SupabaseEnv } from '../lib/supabase.js';

export async function sendInvitationCode(email: string, env: SupabaseEnv) {
  try {
    const client = createPublicSupabaseClient(env);
    if (!client) return false;
    const { error } = await client.auth.signInWithOtp({ email });
    return !error;
  } catch {
    return false;
  }
}

const unavailable = { error: { code: 'INVITATIONS_UNAVAILABLE', message: 'Could not verify invitations. Try again with a fresh code.' } };
const invalidCode = { error: { code: 'INVALID_EMAIL_CODE', message: 'That email code is invalid or expired.' } };
const validation = { error: { code: 'VALIDATION_ERROR', message: 'Enter your invitation email and the numeric code.' } };

export const invitations = new Hono<{ Bindings: SupabaseEnv }>()
  .post('/verify', async (c) => {
    c.header('Cache-Control', 'no-store');
    const payload = await c.req.json().catch(() => null);
    const email = teamMemberInviteSchema.shape.email.safeParse(payload?.email);
    const token = payload?.token;
    if (!email.success || typeof token !== 'string' || !/^\d{6,10}$/.test(token)) return c.json(validation, 400);

    try {
      const client = createPublicSupabaseClient(c.env);
      const admin = createAdminSupabaseClient(c.env);
      if (!client || !admin) return c.json(unavailable, 503);
      const result = await client.auth.verifyOtp({ email: email.data.toLowerCase(), token, type: 'email' });
      if (result.error?.status === 429) return c.json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' } }, 429);
      if (result.error && (!result.error.status || result.error.status >= 500)) return c.json(unavailable, 503);
      const userId = parseUuid(result.data.user?.id);
      const session = result.data.session;
      if (result.error || !session || !userId) return c.json(invalidCode, 401);

      const membership = await admin.rpc('accept_workspace_invitations', { verified_user_id: userId });
      if (membership.error) return c.json(unavailable, 503);
      if (membership.data !== true) return c.json({ error: { code: 'NO_WORKSPACE_ACCESS', message: 'No active workspace or pending invitation matches this email.' } }, 403);
      return c.json({ access_token: session.access_token, refresh_token: session.refresh_token });
    } catch {
      return c.json(unavailable, 503);
    }
  });
