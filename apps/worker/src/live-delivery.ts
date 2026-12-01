import { z } from 'zod';
import { DeliveryFailure, type EmailSender } from './email-sender.js';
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
      const dispatch = await rpc('begin_email_delivery', lease);
      if (dispatch.state === 'blocked') { summary.blocked++; continue; }
      if (dispatch.state !== 'dispatching') throw new Error('Unexpected dispatch state');
      let receipt: Record<string, string>;
      try {
        const messageId = await sender.send(dispatchSchema.parse(dispatch));
        receipt = { result: 'accepted', message_id: messageId };
      } catch (error) {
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
