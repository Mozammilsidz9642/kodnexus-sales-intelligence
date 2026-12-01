import { outreachRelayEventSchema, resendEventEnvelopeSchema, type OutreachRelayEvent } from '@kodnexus/shared';
const utf8 = new TextEncoder();

function base64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function authentic(key: Uint8Array<ArrayBuffer>, content: string, signatures: Uint8Array<ArrayBuffer>[]) {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const signature of signatures) {
    if (signature.length === 32 && await crypto.subtle.verify('HMAC', imported, signature, utf8.encode(content))) return true;
  }
  return false;
}

export async function decodeOutreachWebhook(mode: 'relay' | 'resend', secret: string, headers: Headers, raw: string):
  Promise<OutreachRelayEvent | 'ignored' | 'unauthorized' | 'invalid'> {
  const timestamp = headers.get(mode === 'resend' ? 'svix-timestamp' : 'x-outreach-timestamp');
  if (!timestamp || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return 'unauthorized';
  const delivery = headers.get('svix-id');
  try {
    const valid = mode === 'resend'
      ? secret.startsWith('whsec_') && delivery && /^[A-Za-z0-9_-]{1,200}$/.test(delivery) &&
        await authentic(base64(secret.slice(6)), `${delivery}.${timestamp}.${raw}`,
          (headers.get('svix-signature') ?? '').split(' ').slice(0, 8).flatMap((value) => value.startsWith('v1,') ? [base64(value.slice(3))] : []))
      : secret.length >= 32 && !secret.startsWith('whsec_') &&
        /^sha256=[0-9a-f]{64}$/i.test(headers.get('x-outreach-signature') ?? '') &&
        await authentic(utf8.encode(secret), `${timestamp}.${raw}`, [Uint8Array.from(
          (headers.get('x-outreach-signature') ?? '').slice(7).match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))]);
    if (!valid) return 'unauthorized';
  } catch { return 'unauthorized'; }

  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return 'invalid'; }
  if (mode === 'relay') {
    const input = outreachRelayEventSchema.safeParse(payload);
    return input.success ? input.data : 'invalid';
  }
  if (!payload || typeof payload !== 'object' || !('type' in payload) || typeof payload.type !== 'string') return 'invalid';
  if (!['email.bounced', 'email.complained', 'email.delivered'].includes(payload.type)) return 'ignored';
  const input = resendEventEnvelopeSchema.safeParse(payload);
  if (!input.success || !delivery) return 'invalid';
  const { type: eventType, data } = input.data;
  if (eventType === 'email.bounced' && data.bounce?.type !== 'Permanent') return 'ignored';
  return { eventId: delivery, provider: 'resend', providerMessageId: data.email_id, recipient: data.to[0]!,
    kind: eventType === 'email.bounced' ? 'hard_bounce' : eventType === 'email.complained' ? 'complaint' : 'delivered' };
}
