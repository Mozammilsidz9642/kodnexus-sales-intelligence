import { teamMemberInviteSchema } from '@kodnexus/shared';
import { Hono } from 'hono';
import { parseUuid } from '../middleware/role-context.js';
import { createAdminSupabaseClient, createPublicSupabaseClient, type SupabaseEnv } from '../lib/supabase.js';

type DeliveryError = { code: string; message: string };
type InvitationDelivery = { emailDelivery: 'requested' } | { emailDelivery: 'failed'; emailDeliveryError: DeliveryError };

const deliveryErrors = {
  email_address_not_authorized: 'Supabase’s default mailer only sends to members of the Supabase project organization. Configure custom SMTP in Supabase Auth for external invitees, then use Resend code.',
  over_email_send_rate_limit: 'Supabase Auth reached an email rate limit. Check Authentication → Rate Limits, wait for the cooldown, then use Resend code.',
  over_request_rate_limit: 'Supabase Auth is receiving too many requests. Wait a few minutes before using Resend code.',
  signup_disabled: 'Supabase Auth has disabled new signups. Allow new signups for first-time invitees, then use Resend code.',
  email_provider_disabled: 'Enable the Email provider in Supabase Auth, then use Resend code.',
  provider_disabled: 'Enable the Email provider in Supabase Auth, then use Resend code.',
  otp_disabled: 'Email code sign-in is disabled in Supabase Auth. Enable email OTP, then use Resend code.',
  email_address_invalid: 'Supabase Auth rejected this email address. Check the address and correct the pending invitation.',
  captcha_failed: 'Supabase Auth requires a CAPTCHA challenge for this request. Check Auth bot-protection settings before retrying.',
} as const;

function deliveryFailed(code: string, message: string): InvitationDelivery {
  return { emailDelivery: 'failed', emailDeliveryError: { code, message } };
}

function authDeliveryFailure(error: { code?: string; status?: number }): InvitationDelivery {
  const { code, status } = error;
  if (code && Object.hasOwn(deliveryErrors, code)) {
    return deliveryFailed(code, deliveryErrors[code as keyof typeof deliveryErrors]);
  }
  if (status === 429) return deliveryFailed('auth_rate_limited', 'Supabase Auth is rate-limiting email requests. Wait before using Resend code.');
  if (status === 401 || status === 403) {
    return deliveryFailed('auth_request_denied', 'Supabase Auth refused the email request. Check Auth Logs and verify the project URL and public API key are for the same project.');
  }
  if (status === 0 || status === 502 || status === 503 || status === 504) {
    return deliveryFailed('auth_unavailable', 'The API could not reach Supabase Auth. Check service availability, then use Resend code.');
  }
  return deliveryFailed('auth_email_request_failed',
    'Supabase Auth could not request the email. Check Auth Logs for the OTP request and review the SMTP sender, email template, and provider rejection details.');
}

export async function sendInvitationCode(email: string, env: SupabaseEnv): Promise<InvitationDelivery> {
  try {
    const client = createPublicSupabaseClient(env);
    if (!client) return deliveryFailed('auth_not_configured', 'Configure SUPABASE_URL and a Supabase publishable or anon key on the API, then use Resend code.');
    const { error } = await client.auth.signInWithOtp({ email });
    return error ? authDeliveryFailure(error) : { emailDelivery: 'requested' };
  } catch {
    return deliveryFailed('auth_request_failed', 'The API could not start the Supabase Auth email request. Check the project URL and API connectivity before retrying.');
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
      if (membership.error?.code === 'PGRST202') return c.json({ error: {
        code: 'INVITATION_ACTIVATION_UNAVAILABLE',
        message: 'Your code was verified, but workspace activation is unavailable. Ask an administrator to check migration 0015 and the Supabase schema cache before requesting a fresh code.',
      } }, 503);
      if (membership.error) return c.json(unavailable, 503);
      if (membership.data !== true) return c.json({ error: { code: 'NO_WORKSPACE_ACCESS', message: 'No active workspace or pending invitation matches this email.' } }, 403);
      return c.json({ access_token: session.access_token, refresh_token: session.refresh_token });
    } catch {
      return c.json(unavailable, 503);
    }
  });
