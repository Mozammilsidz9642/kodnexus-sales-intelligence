import {
  canWrite,
  dealSchema,
  followUpTaskSchema,
  meetingSchema,
  replyClassificationSchema,
  suppressionEntrySchema,
  type Deal,
  type EmailReply,
  type FollowUpTask,
  type Meeting,
  type ReplyClassification,
  type Role,
  type SuppressionEntry,
} from '@kodnexus/shared';

export type PreviewReply = EmailReply & { id: string; senderEmail: string };
export type OutreachPreview = {
  replies: PreviewReply[];
  suppressionEntries: SuppressionEntry[];
  optedOutRecipients: string[];
  tasks: FollowUpTask[];
  meetings: Meeting[];
  deal: Deal;
};

type OpportunityUpdate = Pick<Deal, 'proposalStatus' | 'negotiationStatus' | 'outcome'
  | 'estimatedValue' | 'collectedRevenue' | 'deliveryExpenses'>;

export type OutreachChange =
  | { type: 'addSuppression'; emailOrDomain: string; reason: string }
  | { type: 'removeSuppression'; emailOrDomain: string }
  | { type: 'classifyReply'; id: string; classification: ReplyClassification }
  | { type: 'createTask'; leadId: string; title: string; dueDate: string }
  | { type: 'createMeeting'; leadId: string; title: string; scheduledAt: string; timezone: string }
  | { type: 'updateDeal'; fields: Record<keyof OpportunityUpdate, unknown> };

export function applyOutreachChange(
  outreach: OutreachPreview,
  actor: Role,
  change: OutreachChange,
): { outreach: OutreachPreview; summary: string } | { error: string } | null {
  if (!canWrite(actor)) return { error: 'This role has read-only access here.' };

  switch (change.type) {
    case 'addSuppression': {
      const parsed = suppressionEntrySchema.safeParse({
        emailOrDomain: change.emailOrDomain, reason: change.reason, source: 'Preview operator',
      });
      if (!parsed.success) return { error: 'Enter a valid email address or domain and a reason.' };
      if (outreach.suppressionEntries.some(({ emailOrDomain }) => emailOrDomain === parsed.data.emailOrDomain)) {
        return { error: 'That address or domain is already suppressed.' };
      }
      return {
        outreach: { ...outreach, suppressionEntries: [...outreach.suppressionEntries, parsed.data] },
        summary: 'Added an outreach suppression entry',
      };
    }
    case 'removeSuppression': {
      const suppressionEntries = outreach.suppressionEntries.filter(
        ({ emailOrDomain }) => emailOrDomain !== change.emailOrDomain,
      );
      if (suppressionEntries.length === outreach.suppressionEntries.length) return null;
      return { outreach: { ...outreach, suppressionEntries }, summary: 'Removed an outreach suppression entry' };
    }
    case 'classifyReply': {
      const reply = outreach.replies.find(({ id }) => id === change.id);
      const parsed = replyClassificationSchema.safeParse(change.classification);
      if (!reply || !parsed.success) return { error: 'Select a valid preview reply classification.' };
      const entry = parsed.data === 'Unsubscribe'
        ? suppressionEntrySchema.parse({
            emailOrDomain: reply.senderEmail, reason: 'Unsubscribe', source: 'Preview reply',
          })
        : null;
      const addEntry = entry && !outreach.suppressionEntries.some(({ emailOrDomain }) =>
        emailOrDomain === entry.emailOrDomain);
      const addOptOut = entry && !outreach.optedOutRecipients.includes(entry.emailOrDomain);
      if (reply.classification === parsed.data && !addEntry && !addOptOut) return null;
      return {
        outreach: {
          ...outreach,
          replies: outreach.replies.map((item) =>
            item.id === reply.id ? { ...item, classification: parsed.data } : item),
          suppressionEntries: addEntry ? [...outreach.suppressionEntries, entry] : outreach.suppressionEntries,
          optedOutRecipients: addOptOut ? [...outreach.optedOutRecipients, entry.emailOrDomain] : outreach.optedOutRecipients,
        },
        summary: entry
          ? 'Classified a preview reply as Unsubscribe and recorded suppression'
          : `Classified a preview reply as ${parsed.data}`,
      };
    }
    case 'createTask': {
      const parsed = followUpTaskSchema.safeParse({
        leadId: change.leadId, title: change.title, dueDate: change.dueDate,
      });
      if (!parsed.success) return { error: 'Enter a title and valid due date for the follow-up.' };
      return {
        outreach: { ...outreach, tasks: [...outreach.tasks, parsed.data] },
        summary: `Created follow-up task “${parsed.data.title}”`,
      };
    }
    case 'createMeeting': {
      const parsed = meetingSchema.safeParse({
        leadId: change.leadId, title: change.title, scheduledAt: change.scheduledAt, timezone: change.timezone,
      });
      if (!parsed.success) return { error: 'Enter a title and valid local meeting time.' };
      return {
        outreach: { ...outreach, meetings: [...outreach.meetings, parsed.data] },
        summary: `Created preview meeting “${parsed.data.title}”`,
      };
    }
    case 'updateDeal': {
      const parsed = dealSchema.safeParse({ ...outreach.deal, ...change.fields });
      if (!parsed.success) return { error: 'Enter valid deal statuses and nonnegative amounts.' };
      if (JSON.stringify(outreach.deal) === JSON.stringify(parsed.data)) return null;
      return { outreach: { ...outreach, deal: parsed.data }, summary: 'Updated preview deal pipeline and financials' };
    }
  }
}
