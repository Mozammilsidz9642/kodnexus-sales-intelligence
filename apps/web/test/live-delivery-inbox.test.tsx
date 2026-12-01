import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LiveDeliveryInbox } from '../src/components/pipeline/LiveDeliveryInbox.js';

it('shows persisted delivery receipts and lets sales roles record inbound events', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const save = vi.fn().mockResolvedValue(true);
  const data = { drafts: [{ id: 'draft', subject: 'Reviewed fixture' }], deliveries: [{
    id: 'delivery', draft_id: 'draft', delivery_status: 'sent', provider: 'smtp',
    provider_message_id: '<fixture@example.test>', sent_at: '2026-11-30T12:00:00Z',
  }] };
  try {
    await act(async () => root.render(<LiveDeliveryInbox data={data} sales save={save} />));
    expect(mount.textContent).toContain('Message ID <fixture@example.test>');
    expect(mount.querySelector('time')?.dateTime).toBe('2026-11-30T12:00:00Z');
    const form = mount.querySelector('form')!;
    form.querySelector<HTMLSelectElement>('[name="deliveryId"]')!.value = 'delivery';
    form.querySelector<HTMLSelectElement>('[name="kind"]')!.value = 'unsubscribe';
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(save).toHaveBeenCalledWith('POST', 'inbound', expect.objectContaining({ deliveryId: 'delivery', kind: 'unsubscribe',
      eventId: expect.any(String) }));
    await act(async () => root.render(<LiveDeliveryInbox data={data} sales={false} save={save} />));
    expect(mount.querySelector('form')).toBeNull();
  } finally {
    act(() => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
