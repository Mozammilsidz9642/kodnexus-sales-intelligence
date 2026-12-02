import nodemailer, { type SendMailOptions } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { z } from 'zod';

export type EmailProvider = 'resend' | 'smtp';
export type DispatchMessage = { key: string; from: string; to: string; subject: string; body: string };
export type EmailSender = {
  provider: EmailProvider;
  from: string;
  verify: () => Promise<void>;
  send: (message: DispatchMessage) => Promise<string>;
};
export class DeliveryFailure extends Error {
  constructor(readonly code: string, readonly uncertain = false) { super(code); }
}
export class ResendRateLimit extends DeliveryFailure {
  constructor(readonly retrySeconds: number) { super('resend_quota'); }
}

async function resendRetrySeconds(response: Response): Promise<number> {
  const now = new Date();
  const header = response.headers.get('Retry-After') ?? response.headers.get('ratelimit-reset');
  const seconds = header && /^\d+$/.test(header) ? Number(header)
    : header ? Math.ceil((Date.parse(header) - now.getTime()) / 1000) : 300;
  const error = z.object({ name: z.string() }).safeParse(await response.json().catch(() => null));
  const kind = error.success ? error.data.name : undefined;
  const untilMidnight = Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);
  const quotaDelay = kind === 'daily_quota_exceeded' ? untilMidnight : kind === 'monthly_quota_exceeded' ? 86400 : 1;
  return Math.min(2_678_400, Math.max(quotaDelay, Number.isFinite(seconds) ? seconds : 300));
}

type SmtpConnection = {
  verify: () => Promise<unknown>;
  sendMail: (options: SendMailOptions) => Promise<{ messageId?: string; accepted?: readonly unknown[] }>;
};
const address = z.email().max(254);
const deliveryKey = /^outreach\/[0-9a-f-]{36}$/i;

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function formatMessage(message: DispatchMessage, authorizedSender: string, replyTo: string) {
  if (!deliveryKey.test(message.key) || message.from.trim().toLowerCase() !== authorizedSender.toLowerCase() ||
    !address.safeParse(message.to).success || !message.subject.trim() || /[\r\n\x00]/.test(message.subject) ||
    message.subject.length > 500 || !message.body.trim() || Buffer.byteLength(message.body) > 50_000) {
    throw new DeliveryFailure('invalid_message');
  }
  const body = message.body.trimEnd().replace(/\r\n?/g, '\n');
  const footer = `Opt out of future outreach: reply with "unsubscribe" or email ${replyTo}.`;
  const paragraphs = body.split(/\n[ \t]*\n+/).map((paragraph) =>
    `<p style="margin:0 0 16px;white-space:pre-wrap">${escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`).join('');
  return {
    from: authorizedSender, to: message.to, subject: message.subject,
    text: `${body}\n\n${footer}\n`,
    html: `<!doctype html><html lang="en"><body><main style="max-width:600px;margin:0 auto;padding:20px 12px;font:15px/1.55 Arial,sans-serif">${paragraphs}<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #aaa;font-size:13px">${escapeHtml(footer)}</p></main></body></html>`,
    replyTo,
    headers: { 'List-Unsubscribe': `<mailto:${encodeURIComponent(replyTo).replace('%40', '@')}?subject=unsubscribe>` },
  };
}

export function createEmailSender(env: NodeJS.ProcessEnv, selected?: string, dependencies: {
  fetcher?: typeof fetch; connect?: (options: SMTPTransport.Options) => SmtpConnection;
} = {}): EmailSender {
  const provider = selected || env.OUTREACH_EMAIL_PROVIDER?.trim() || (env.RESEND_API_KEY?.trim() ? 'resend' : 'smtp');
  const from = address.safeParse(env.OUTREACH_FROM_EMAIL?.trim());
  const replyTo = address.safeParse(env.OUTREACH_REPLY_TO_EMAIL?.trim() || (from.success ? from.data : undefined));
  if (!from.success || !replyTo.success) throw new Error('Configure OUTREACH_FROM_EMAIL and a valid monitored reply-to address');
  const format = (message: DispatchMessage) => formatMessage(message, from.data, replyTo.data);
  if (provider === 'resend') {
    const key = env.RESEND_API_KEY?.trim();
    if (!key || !/^re_[A-Za-z0-9_-]+$/.test(key)) throw new Error('Configure a valid RESEND_API_KEY');
    return {
      provider, from: from.data, verify: async () => {},
      async send(message) {
        const { replyTo: reply_to, to, ...fields } = format(message);
        try {
          const response = await (dependencies.fetcher ?? fetch)('https://api.resend.com/emails', {
            method: 'POST', signal: AbortSignal.timeout(20_000), redirect: 'error',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': message.key },
            body: JSON.stringify({ ...fields, to: [to], reply_to }),
          });
          if (!response.ok) {
            if (response.status === 429) throw new ResendRateLimit(await resendRetrySeconds(response));
            void response.body?.cancel().catch(() => {});
            throw new DeliveryFailure(`resend_http_${response.status}`, response.status >= 500 || [408, 409].includes(response.status));
          }
          const receipt = z.object({ id: z.string().trim().min(1).max(255) }).safeParse(await response.json());
          if (!receipt.success) throw new DeliveryFailure('resend_invalid_receipt', true);
          return receipt.data.id;
        } catch (error) {
          if (error instanceof DeliveryFailure) throw error;
          throw new DeliveryFailure('resend_transport_error', true);
        }
      },
    };
  }
  if (provider !== 'smtp') throw new Error('Select resend or smtp for outreach delivery');
  const host = env.SMTP_HOST?.trim();
  const port = Number(env.SMTP_PORT);
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS;
  if (!host || !/^[A-Za-z0-9.-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !pass?.trim()) {
    throw new Error('Configure SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS');
  }
  const connection = (dependencies.connect ?? ((options) => nodemailer.createTransport(options)))({
    host, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user, pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  return {
    provider, from: from.data,
    async verify() {
      try { await connection.verify(); }
      catch { throw new Error('SMTP verification failed. Check credentials, hostname and TLS settings'); }
    },
    async send(message) {
      const formatted = format(message);
      const messageId = `<kodnexus-${message.key.slice('outreach/'.length)}@${from.data.split('@')[1]}>`;
      try {
        const result = await connection.sendMail({ ...formatted, messageId, disableFileAccess: true, disableUrlAccess: true });
        if (!result.accepted?.some((item) => typeof item === 'string' && item.toLowerCase() === message.to.toLowerCase())) {
          throw new DeliveryFailure('smtp_recipient_not_confirmed', true);
        }
        return result.messageId || messageId;
      } catch (error) {
        if (error instanceof DeliveryFailure) throw error;
        const code = error && typeof error === 'object' && 'responseCode' in error ? error.responseCode : undefined;
        if (typeof code === 'number' && code >= 400 && code <= 599) throw new DeliveryFailure(`smtp_reply_${code}`);
        throw new DeliveryFailure('smtp_transport_error', true);
      }
    },
  };
}
