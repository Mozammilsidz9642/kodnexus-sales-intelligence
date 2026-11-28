import { z } from 'zod';
import { MEMBER_STATUSES, ROLES } from './roles.js';

export const roleSchema = z.enum(ROLES);
export const memberStatusSchema = z.enum(MEMBER_STATUSES);

const workspaceNameSchema = z.string().trim().min(1);
const workspaceSlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const workspaceCreateSchema = z.strictObject({
  name: workspaceNameSchema.max(120),
  slug: z.string().trim().max(63).pipe(workspaceSlugSchema),
});

export const workspaceAccessSchema = z.strictObject({
  workspace: z.strictObject({ id: z.uuid(), name: workspaceNameSchema, slug: workspaceSlugSchema }),
  membership: z.strictObject({
    id: z.uuid(), workspaceId: z.uuid(), userId: z.uuid(), role: roleSchema, status: z.literal('active'),
  }),
}).refine(({ workspace, membership }) => workspace.id === membership.workspaceId);

export const workspaceListSchema = z.strictObject({ workspaces: workspaceAccessSchema.array() });
export type WorkspaceAccess = z.infer<typeof workspaceAccessSchema>;

export const workspaceSettingsSchema = z.strictObject({
  excludeIndiaDefault: z.boolean().default(true),
  dailySendCap: z.number().int().nonnegative().max(2_147_483_647),
  emergencyKillSwitch: z.boolean(),
});

export const teamMemberInviteSchema = z.strictObject({
  email: z.email(),
  role: roleSchema,
  fullName: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
});

// For trusted onboarding after a Supabase Auth user has been resolved.
export const teamMemberCreateSchema = teamMemberInviteSchema.extend({
  userId: z.uuid(),
  status: memberStatusSchema.default('active'),
});

export const teamMemberRoleUpdateSchema = z.strictObject({ role: roleSchema });

export const auditLogEntrySchema = z.strictObject({
  id: z.uuid(),
  workspaceId: z.uuid(),
  actorUserId: z.uuid().nullable(),
  actorRole: roleSchema.nullable(),
  action: z.string().trim().min(1),
  entityType: z.string().trim().min(1),
  entityId: z.uuid().nullable(),
  metadataJson: z.record(z.string(), z.json()),
  createdAt: z.iso.datetime(),
});

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;
export type TeamMemberInvite = z.infer<typeof teamMemberInviteSchema>;
export type TeamMemberCreate = z.infer<typeof teamMemberCreateSchema>;
export type TeamMemberRoleUpdate = z.infer<typeof teamMemberRoleUpdateSchema>;
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;
