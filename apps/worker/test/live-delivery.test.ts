import { expect, it, vi } from 'vitest';
import { createEmailSender, DeliveryFailure, type EmailSender } from '../src/email-sender.js';
import { runLiveDelivery } from '../src/live-delivery.js';
import type { Rpc } from '../src/live-discovery.js';

const deliveryId = '750ca680-382b-45af-949f-23dada6d06aa';
const token = '834ff4ed-afb4-44f6-b50a-74021e262c08';
const key = `outreach/${deliveryId}`;
const env = { OUTREACH_FROM_EMAIL: 'sales@example.test', OUTREACH_REPLY_TO_EMAIL: 'inbox@example.test' };
const message = { key, from: env.OUTREACH_FROM_EMAIL, to: 'recipient@example.test', subject: 'Approved copy', body: 'Approved body' };

it('uses the Resend idempotency header and injects a monitored opt-out footer', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'provider-id' }));
  const sender = createEmailSender({ ...env, RESEND_API_KEY: 're_fixture' }, 'resend', { fetcher });
  await expect(sender.send(message)).resolves.toBe('provider-id');
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://api.resend.com/emails');
  expect(init).toMatchObject({ redirect: 'error', method: 'POST', headers: { 'Idempotency-Key': key } });
  expect(JSON.parse(String(init?.body))).toMatchObject({
    from: env.OUTREACH_FROM_EMAIL, to: [message.to], reply_to: env.OUTREACH_REPLY_TO_EMAIL,
    text: expect.stringContaining('reply with "unsubscribe" or email inbox@example.test'),
    html: expect.stringContaining('>Approved body</p>'),
    headers: { 'List-Unsubscribe': '<mailto:inbox@example.test?subject=unsubscribe>' },
  });
});

it('formats separate paragraphs and escapes approved text rather than interpreting it as markup', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'provider-id' }));
  const sender = createEmailSender({ ...env, RESEND_API_KEY: 're_fixture' }, 'resend', { fetcher });
  const body = 'Hi,\n\nCan we compare A & B? <img src=x>\n\nBest,\nKodnexus';
  await sender.send({ ...message, body });
  const payload = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
  expect(payload.text).toBe(`${body}\n\nOpt out of future outreach: reply with "unsubscribe" or email inbox@example.test.\n`);
  expect(payload.html).toContain('A &amp; B? &lt;img src=x&gt;');
  expect(payload.html).toContain('Best,<br>Kodnexus');
  expect(payload.html).not.toContain('<img');
  expect(payload.html).toContain('Opt out of future outreach');
});

it('uses the reset window for definitive Resend daily quota rejection', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-01T23:00:00Z'));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ name: 'daily_quota_exceeded' }, {
      status: 429, headers: { 'Retry-After': '2' },
    }));
    const sender = createEmailSender({ ...env, RESEND_API_KEY: 're_fixture' }, 'resend', { fetcher });
    await expect(sender.send(message)).rejects.toMatchObject({ code: 'resend_quota', retrySeconds: 3600 });
  } finally { vi.useRealTimers(); }
});

it('requires TLS and formats a single SMTP recipient with a stable Message-ID and unsubscribe header', async () => {
  const verify = vi.fn().mockResolvedValue(true);
  const sendMail = vi.fn().mockResolvedValue({ accepted: [message.to] });
  const connect = vi.fn(() => ({ verify, sendMail }));
  const sender = createEmailSender({ ...env, SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'account', SMTP_PASS: 'fixture' }, 'smtp', { connect });
  await sender.verify();
  await expect(sender.send(message)).resolves.toBe(`<kodnexus-${deliveryId}@example.test>`);
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({ requireTLS: true, secure: false }));
  expect(verify).toHaveBeenCalledOnce();
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    to: message.to, replyTo: env.OUTREACH_REPLY_TO_EMAIL, text: expect.stringContaining('Opt out of future outreach'),
    html: expect.stringContaining('>Approved body</p>'),
    messageId: `<kodnexus-${deliveryId}@example.test>`, disableFileAccess: true, disableUrlAccess: true,
  }));
  await expect(sender.send({ ...message, subject: 'Injection\r\nCc: x@example.test' })).rejects.toMatchObject({ code: 'invalid_message' });
  expect(sendMail).toHaveBeenCalledOnce();
});

it('fails configuration before claiming and never sends when the database preflight blocks', async () => {
  expect(() => createEmailSender({ ...env }, 'resend')).toThrow('RESEND_API_KEY');
  expect(() => createEmailSender({ ...env }, 'smtp')).toThrow('SMTP_HOST');
  const verify = vi.fn().mockRejectedValueOnce(new Error('SMTP verification failed')).mockResolvedValue(undefined);
  const send = vi.fn();
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'leased', deliveryId, token })
    .mockResolvedValueOnce({ state: 'blocked', reason: 'stage_b_required' });
  const sender: EmailSender = { provider: 'smtp', from: message.from, verify, send };
  await expect(runLiveDelivery('workspace', 1, sender, rpc)).rejects.toThrow('SMTP verification failed');
  expect(rpc).not.toHaveBeenCalled();
  await expect(runLiveDelivery('workspace', 1, sender, rpc)).resolves.toMatchObject({ blocked: 1 });
  expect(send).not.toHaveBeenCalled();
});

it.each(['accepted', 'unknown'] as const)('attempts the provider once and persists %s separately', async (result) => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'leased', deliveryId, token })
    .mockResolvedValueOnce({ state: 'dispatching', ...message })
    .mockResolvedValueOnce({ state: result === 'accepted' ? 'sent' : 'unknown' })
    .mockResolvedValueOnce({ state: 'idle' });
  const send = vi.fn().mockImplementation(async () => {
    if (result === 'unknown') throw new DeliveryFailure('smtp_transport_error', true);
    return 'provider-id';
  });
  await expect(runLiveDelivery('workspace', 3, { provider: 'smtp', from: message.from, verify: async () => {}, send }, rpc))
    .resolves.toMatchObject({ sent: result === 'accepted' ? 1 : 0, needsReview: result === 'unknown' ? 1 : 0 });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[1]!);
  expect(rpc.mock.calls[2]).toEqual(['finish_email_delivery', expect.objectContaining({ result, delivery_id: deliveryId, token })]);
});
