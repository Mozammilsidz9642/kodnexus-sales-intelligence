import { describe, expect, it } from 'vitest';
import {
  ROLES,
  canAssignRole,
  canChangeMember,
  canManageTeam,
  canWrite,
  isReadOnlyRole,
  roleSchema,
  teamMemberCreateSchema,
  teamMemberInviteSchema,
  teamMemberRoleUpdateSchema,
  workspaceSettingsSchema,
} from '@kodnexus/shared';

const expectedRoles = ['Founder', 'Admin', 'Business Developer', 'Researcher', 'Viewer'] as const;
const nonFounderRoles = ['Admin', 'Business Developer', 'Researcher', 'Viewer'] as const;
const activeFounder = { role: 'Founder', status: 'active' } as const;
const activeAdmin = { role: 'Admin', status: 'active' } as const;
const activeViewer = { role: 'Viewer', status: 'active' } as const;

describe('workspace roles and permissions', () => {
  it('recognizes exactly the five workspace roles', () => {
    expect(ROLES).toEqual(expectedRoles);
    for (const role of expectedRoles) {
      expect(roleSchema.parse(role)).toBe(role);
    }
    expect(roleSchema.safeParse('Owner').success).toBe(false);
    expect(roleSchema.safeParse('founder').success).toBe(false);
  });

  it.each(nonFounderRoles)('blocks Founder assignment and promotion by %s', (role) => {
    expect(canAssignRole(role, 'Founder')).toBe(false);
    expect(canChangeMember(role, activeAdmin, activeFounder, 1)).toBe(false);
  });

  it('allows a Founder to promote another member and an Admin to change non-Founder roles', () => {
    expect(canAssignRole('Founder', 'Founder')).toBe(true);
    expect(canChangeMember('Founder', activeAdmin, activeFounder, 1)).toBe(true);
    expect(canChangeMember('Admin', activeViewer, activeAdmin, 1)).toBe(true);
    expect(canChangeMember('Admin', activeFounder, activeAdmin, 2)).toBe(false);
  });

  it.each([
    { action: 'remove', next: null },
    { action: 'demote', next: activeAdmin },
    { action: 'deactivate', next: { role: 'Founder', status: 'inactive' } },
  ] as const)('allows a Founder to $action an active Founder only if another remains', ({ next }) => {
    expect(canChangeMember('Founder', activeFounder, next, 1)).toBe(false);
    expect(canChangeMember('Founder', activeFounder, next, 2)).toBe(true);
  });

  it('blocks Viewer writes and team administration', () => {
    expect(isReadOnlyRole('Viewer')).toBe(true);
    expect(canWrite('Viewer')).toBe(false);
    expect(canManageTeam('Viewer')).toBe(false);
    expect(canAssignRole('Viewer', 'Viewer')).toBe(false);
    expect(canChangeMember('Viewer', activeViewer, null, 1)).toBe(false);
    expect(canChangeMember('Viewer', activeViewer, activeAdmin, 1)).toBe(false);
    expect(canWrite('Researcher')).toBe(true);
    expect(canManageTeam('Admin')).toBe(true);
  });
});

describe('workspace settings schema', () => {
  const settings = { dailySendCap: 0, emergencyKillSwitch: false };

  it('defaults India exclusion to true and preserves an explicit false', () => {
    expect(workspaceSettingsSchema.parse(settings)).toEqual({
      ...settings,
      excludeIndiaDefault: true,
    });
    expect(workspaceSettingsSchema.parse({ ...settings, excludeIndiaDefault: false })).toEqual({
      ...settings,
      excludeIndiaDefault: false,
    });
  });

  it.each([-1, 0.5, 2_147_483_648])('rejects invalid send cap %s', (dailySendCap) => {
    expect(workspaceSettingsSchema.safeParse({ ...settings, dailySendCap }).success).toBe(false);
  });

  it('requires a boolean emergency kill switch', () => {
    expect(workspaceSettingsSchema.safeParse({ ...settings, emergencyKillSwitch: 'false' }).success)
      .toBe(false);
    expect(workspaceSettingsSchema.safeParse({ dailySendCap: 0 }).success).toBe(false);
  });
});

describe('team member schemas', () => {
  const invite = { email: 'team@example.com', role: 'Researcher' };
  const userId = '00000000-0000-4000-8000-000000000001';

  it('validates invites without accepting server-controlled identity or status', () => {
    expect(teamMemberInviteSchema.parse(invite)).toEqual(invite);
    expect(teamMemberInviteSchema.safeParse({ ...invite, email: 'invalid' }).success).toBe(false);
    expect(teamMemberInviteSchema.safeParse({ ...invite, role: 'Owner' }).success).toBe(false);
    expect(teamMemberInviteSchema.safeParse({ ...invite, userId }).success).toBe(false);
    expect(teamMemberInviteSchema.safeParse({ ...invite, status: 'active' }).success).toBe(false);
  });

  it('validates trusted member creation and defaults status to active', () => {
    expect(teamMemberCreateSchema.parse({ ...invite, userId })).toEqual({
      ...invite,
      userId,
      status: 'active',
    });
    expect(teamMemberCreateSchema.safeParse(invite).success).toBe(false);
    expect(teamMemberCreateSchema.safeParse({ ...invite, userId: 'invalid' }).success).toBe(false);
    expect(teamMemberCreateSchema.safeParse({ ...invite, userId, status: 'unknown' }).success).toBe(
      false,
    );
  });

  it('validates role-update shape while leaving authorization to the guards', () => {
    expect(teamMemberRoleUpdateSchema.parse({ role: 'Founder' })).toEqual({ role: 'Founder' });
    expect(teamMemberRoleUpdateSchema.safeParse({ role: 'Owner' }).success).toBe(false);
    expect(teamMemberRoleUpdateSchema.safeParse({ role: 'Admin', status: 'active' }).success).toBe(
      false,
    );
  });
});
