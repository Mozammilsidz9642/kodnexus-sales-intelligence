import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeOutreachWebhook } from '../src/lib/outreach-webhooks.js';

const secret = 'fixture-signature-secret-at-least-32-characters';
const event = { eventId: 'reply-1', provider: 'smtp', providerMessageId: '<smtp-id@example.test>',
  recipient: 'person@example.test', kind: 'unsubscribe' };
const relay = (raw: string, stamp: number) => new Headers({
  'x-outreach-timestamp': String(stamp),
  'x-outreach-signature': 'sha256=' + createHmac('sha256', secret).update(`${stamp}.${raw}`).digest('hex'),
});

it('verifies relay signatures over exact bytes and rejects old deliveries and altered payloads', async () => {
  const raw = JSON.stringify(event);
  const stamp = Math.floor(Date.now() / 1000);
  await expect(decodeOutreachWebhook('relay', secret, relay(raw, stamp), raw)).resolves.toEqual(event);
  await expect(decodeOutreachWebhook('relay', secret, relay(raw, stamp), raw + ' ')).resolves.toBe('unauthorized');
  await expect(decodeOutreachWebhook('relay', secret, relay(raw, stamp - 301), raw)).resolves.toBe('unauthorized');
});

it.each([['Permanent', 'hard_bounce'], ['Temporary', 'ignored']] as const)('maps signed %s Resend bounce events', async (type, expected) => {
  const stamp = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify({ type: 'email.bounced', data: { email_id: 'resend-id', to: [event.recipient], bounce: { type } } });
  const id = 'msg_fixture';
  const key = Buffer.from(secret, 'utf8');
  const headers = new Headers({ 'svix-id': id, 'svix-timestamp': String(stamp),
    'svix-signature': 'v1,' + createHmac('sha256', key).update(`${id}.${stamp}.${raw}`).digest('base64') });
  const parsed = await decodeOutreachWebhook('resend', 'whsec_' + key.toString('base64'), headers, raw);
  if (expected === 'ignored') expect(parsed).toBe('ignored');
  else expect(parsed).toMatchObject({ eventId: id, kind: expected, providerMessageId: 'resend-id', recipient: event.recipient });
});
