import { z } from 'zod';
import { setTimeout as sleep } from 'node:timers/promises';
import { DeliveryFailure, ResendRateLimit, type EmailSender } from './email-sender.js';
import { StaleLease, type Rpc } from './live-discovery.js';

const leaseSchema = z.object({ deliveryId: z.uuid(), token: z.uuid() });
const dispatchSchema = z.object({ key: z.string(), from: z.string(), to: z.string(), subject: z.string(), body: z.string() });

export async function runLiveDelivery(workspaceId: string, limit: number, sender: EmailSender, rpc: Rpc) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error('Use --limit 1..10');
  await sender.verify();
  const summary = { claimed: 0, sent: 0, blocked: 0, failed: 0, needsReview: 0, pauseReason: null as string | null };
  for (let index = 0; index < limit; index++) {
    const claim = await rpc('claim_email_delivery', { scope_id: workspaceId, provider_key: sender.provider, authorized_sender: sender.from });
    if (claim.state === 'idle') break;
    if (claim.state === 'paused') {
      summary.pauseReason = String(claim.reason);
      break;
    }
    if (claim.state !== 'leased') throw new Error('Unexpected delivery claim result');
    const { deliveryId, token } = leaseSchema.parse(claim);
    const lease = { scope_id: workspaceId, delivery_id: deliveryId, token };
    summary.claimed++;
    try {
      let dispatch = await rpc('begin_email_delivery', lease);
      const waitUntil = Date.now() + 10_000;
      while (dispatch.state === 'wait') {
        if (typeof dispatch.waitMs !== 'number' || dispatch.waitMs < 1 || dispatch.waitMs > 2_000) throw new Error('Invalid delivery pacing delay');
        if (Date.now() + dispatch.waitMs > waitUntil) { summary.pauseReason = 'provider_pacing'; return summary; }
        await sleep(dispatch.waitMs);
        dispatch = await rpc('begin_email_delivery', lease);
      }
      if (dispatch.state === 'blocked') { summary.blocked++; continue; }
      if (dispatch.state !== 'dispatching') throw new Error('Unexpected dispatch state');
      let receipt: Record<string, string>;
      try {
        const messageId = await sender.send(dispatchSchema.parse(dispatch));
        receipt = { result: 'accepted', message_id: messageId };
      } catch (error) {
        // A definitive HTTP 429 rejected this request. Ambiguous outcomes still never retry.
        if (error instanceof ResendRateLimit && sender.provider === 'resend') {
          const result = await rpc('defer_resend_delivery', { ...lease, retry_seconds: error.retrySeconds });
          if (result.state === 'failed') summary.failed++;
          else if (result.state !== 'deferred') throw new Error('Unexpected Resend deferral state');
          summary.pauseReason = 'resend_quota';
          break;
        }
        const failure = error instanceof DeliveryFailure ? error : new DeliveryFailure('provider_outcome_unknown', true);
        receipt = { result: failure.uncertain ? 'unknown' : 'failed', failure_code: failure.code };
      }
      // Retrying this worker never retries the external send after the durable begin.
      const saved = await rpc('finish_email_delivery', { ...lease, ...receipt });
      if (saved.state === 'sent') summary.sent++;
      else if (saved.state === 'failed') summary.failed++;
      else if (saved.state === 'unknown' || saved.state === 'accepted_review') summary.needsReview++;
      else throw new Error('Unexpected delivery result');
    } catch (error) {
      if (!(error instanceof StaleLease)) throw error;
      summary.needsReview++;
    }
  }
  return summary;
}
