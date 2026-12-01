import { OUTREACH_INBOUND_KINDS } from '@kodnexus/shared';
import { PipelineForm, rowsFor, type Rows, type Save } from './PipelineForm.js';

const labels = {
  reply: 'Reply', interested: 'Interested reply', hard_bounce: 'Hard bounce', complaint: 'Spam complaint', unsubscribe: 'Unsubscribe',
};

export function LiveDeliveryInbox({ data, sales, save }: { data: Rows; sales: boolean; save: Save }) {
  const drafts = rowsFor(data, 'drafts');
  const deliveries = rowsFor(data, 'deliveries');
  const options = deliveries.filter((delivery) => typeof delivery.provider_message_id === 'string').map((delivery) => ({
    value: delivery.id,
    label: `${String(drafts.find(({ id }) => id === delivery.draft_id)?.subject ?? 'Email')} · ${String(delivery.provider_message_id)}`,
  }));
  const inbound = rowsFor(data, 'inboundEvents');
  const replies = rowsFor(data, 'replies');
  return <section className="panel live-pipeline-panel" aria-label="Delivery and replies">
    <div className="panel-heading"><h2>Delivery and replies</h2></div>
    {deliveries.length === 0 && <p>No tracked deliveries yet.</p>}
    <ul className="live-pipeline-list">{deliveries.map((delivery) => <li key={delivery.id}>
      <div>
        <strong>{String(drafts.find(({ id }) => id === delivery.draft_id)?.subject ?? 'Email')}</strong>
        <p>{String(delivery.delivery_status).replaceAll('_', ' ')} · {String(delivery.provider)}</p>
        {typeof delivery.provider_message_id === 'string' && <p>Message ID {delivery.provider_message_id}</p>}
        {typeof delivery.sent_at === 'string' && <p>Sent <time dateTime={delivery.sent_at}>{new Date(delivery.sent_at).toLocaleString()}</time></p>}
        {typeof delivery.error_message === 'string' && <p>{delivery.error_message.replaceAll('_', ' ')}</p>}
      </div>
    </li>)}</ul>
    {sales && <div>
      <p>Recording a bounce, complaint, or unsubscribe suppresses the recipient and cancels queued outreach to matching targets.</p>
      <PipelineForm fields={[
        { name: 'deliveryId', label: 'Tracked delivery', required: true, options },
        { name: 'kind', label: 'Inbound event', required: true, options: OUTREACH_INBOUND_KINDS.map((kind) => ({ value: kind, label: labels[kind] })) },
        { name: 'excerpt', label: 'Reply excerpt', type: 'textarea' },
      ]} disabled={!options.length} action="Record inbound event" onSave={(values) => save('POST', 'inbound', { ...values, eventId: crypto.randomUUID() })} />
    </div>}
    {inbound.length > 0 && <ul className="live-pipeline-list" aria-label="Inbound events">{inbound.map((event) => <li key={event.id}>
      {String(event.kind).replaceAll('_', ' ')} · {String(event.source)} · {new Date(String(event.received_at)).toLocaleString()}
    </li>)}</ul>}
    {replies.length > 0 && <ul className="live-pipeline-list" aria-label="Saved replies">{replies.map((reply) => <li key={reply.id}>
      <div><strong>{String(reply.classification)}</strong>{typeof reply.body_excerpt === 'string' && <p>{reply.body_excerpt}</p>}</div>
    </li>)}</ul>}
  </section>;
}
