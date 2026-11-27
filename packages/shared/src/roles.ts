export const ROLES = ['Founder', 'Admin', 'Business Developer', 'Researcher', 'Viewer'] as const;
export type Role = (typeof ROLES)[number];

export const MEMBER_STATUSES = ['invited', 'active', 'inactive'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

type MemberState = Readonly<{ role: Role; status: MemberStatus }>;

export function isReadOnlyRole(role: Role): boolean {
  return role === 'Viewer';
}

export function canWrite(role: Role): boolean {
  return !isReadOnlyRole(role);
}

export function canManageTeam(role: Role): boolean {
  return role === 'Founder' || role === 'Admin';
}

export function canAssignRole(actorRole: Role, targetRole: Role): boolean {
  return canManageTeam(actorRole) && (targetRole !== 'Founder' || actorRole === 'Founder');
}

/**
 * Use the active Founder count from the same workspace. A null next state means removal.
 * The database enforces this invariant under concurrent writes.
 */
export function canChangeMember(
  actorRole: Role,
  current: MemberState,
  next: MemberState | null,
  activeFounderCount: number,
): boolean {
  if (!canAssignRole(actorRole, current.role) || (next && !canAssignRole(actorRole, next.role))) {
    return false;
  }

  const removesActiveFounder =
    current.role === 'Founder' &&
    current.status === 'active' &&
    (next?.role !== 'Founder' || next.status !== 'active');

  return !removesActiveFounder || activeFounderCount > 1;
}
