import {
  campaignSchema,
  canManageTeam,
  companyOfferingSchema,
  companyProfileSchema,
  icpProfileSchema,
  type Campaign,
  type CompanyOffering,
  type CompanyProfile,
  type IcpProfile,
  type Role,
} from '@kodnexus/shared';

type Saved<T> = T & { id: string };
export type Offering = Saved<CompanyOffering>;
export type IdealCustomer = Saved<IcpProfile>;
export type SavedCampaign = Saved<Campaign>;
export type ProfileFields = Omit<CompanyProfile, 'approvedBy' | 'approvedAt'>;

export type CompanyState = {
  profile: CompanyProfile | null;
  offerings: Offering[];
  icps: IdealCustomer[];
  campaigns: SavedCampaign[];
};

export const initialCompany: CompanyState = { profile: null, offerings: [], icps: [], campaigns: [] };

export type CompanyChange =
  | { type: 'saveProfile'; fields: ProfileFields }
  | { type: 'approveProfile'; approvedAt: string }
  | { type: 'saveOffering'; id: string; fields: CompanyOffering }
  | { type: 'toggleOffering'; id: string }
  | { type: 'saveIcp'; id: string; fields: IcpProfile }
  | { type: 'saveCampaign'; id: string; fields: Campaign };

// Demo identities mirror the role preview in the workspace shell.
const previewApprover = {
  Founder: '00000000-0000-4000-8000-000000000001',
  Admin: '00000000-0000-4000-8000-000000000002',
};

export function canPlanCampaigns(role: Role): boolean {
  return canManageTeam(role) || role === 'Business Developer';
}

type ChangeResult = { company: CompanyState; event: string } | { error: string };

function saveItem<T extends { id: string; name: string }>(items: T[], item: T, label: string) {
  const exists = items.some(({ id }) => id === item.id);
  return {
    items: exists ? items.map((current) => (current.id === item.id ? item : current)) : [...items, item],
    event: `${exists ? 'Updated' : 'Created'} ${label} ${item.name}`,
  };
}

export function applyCompanyChange(
  company: CompanyState,
  actor: Role,
  change: CompanyChange,
): ChangeResult {
  const canEdit = change.type === 'saveIcp' || change.type === 'saveCampaign'
    ? canPlanCampaigns(actor)
    : canManageTeam(actor);
  if (!canEdit) return { error: 'This role has read-only access here.' };

  switch (change.type) {
    case 'saveProfile': {
      const parsed = companyProfileSchema.safeParse({
        ...change.fields,
        approvedBy: null,
        approvedAt: null,
      });
      if (!parsed.success) return { error: 'Enter a valid HTTP(S) website and a company summary.' };
      const previous = company.profile;
      const unchanged = previous &&
        JSON.stringify({ ...previous, approvedBy: null, approvedAt: null }) === JSON.stringify(parsed.data);
      const profile = unchanged ? { ...previous } : parsed.data;
      return { company: { ...company, profile }, event: 'Saved company profile' };
    }
    case 'approveProfile': {
      if (!company.profile || (actor !== 'Founder' && actor !== 'Admin')) {
        return { error: 'Save the company profile before approving it.' };
      }
      if (company.profile.approvedAt) return { error: 'The company profile is already approved.' };
      const parsed = companyProfileSchema.safeParse({
        ...company.profile,
        approvedAt: change.approvedAt,
        approvedBy: previewApprover[actor],
      });
      if (!parsed.success) return { error: 'The company profile could not be approved.' };
      return { company: { ...company, profile: parsed.data }, event: 'Approved company profile' };
    }
    case 'saveOffering': {
      const parsed = companyOfferingSchema.safeParse(change.fields);
      if (!parsed.success) return { error: 'Enter an offering name, category, and description.' };
      const { items: offerings, event } = saveItem(company.offerings, { ...parsed.data, id: change.id }, 'offering');
      return { company: { ...company, offerings }, event };
    }
    case 'toggleOffering': {
      const previous = company.offerings.find(({ id }) => id === change.id);
      if (!previous) return { error: 'This offering is unavailable.' };
      const { id, ...fields } = previous;
      const isActive = !fields.isActive;
      const parsed = companyOfferingSchema.safeParse({ ...fields, isActive });
      if (!parsed.success) return { error: 'This offering could not be updated.' };
      const offerings = company.offerings.map((item) =>
        item.id === id ? { ...parsed.data, id } : item,
      );
      return { company: { ...company, offerings }, event: `${isActive ? 'Activated' : 'Deactivated'} offering ${previous.name}` };
    }
    case 'saveIcp': {
      const parsed = icpProfileSchema.safeParse(change.fields);
      if (!parsed.success) return { error: 'Enter an ICP name and scores from 0 to 100.' };
      const { items: icps, event } = saveItem(company.icps, { ...parsed.data, id: change.id }, 'ICP');
      return { company: { ...company, icps }, event };
    }
    case 'saveCampaign': {
      const parsed = campaignSchema.safeParse(change.fields);
      if (!parsed.success) return { error: 'Choose an ICP and offering and enter a positive whole-number daily target.' };
      const { icpId, offeringId } = parsed.data;
      if (!company.icps.some(({ id }) => id === icpId) || !company.offerings.some(({ id }) => id === offeringId)) {
        return { error: 'Choose an ICP and offering from this workspace.' };
      }
      const { items: campaigns, event } = saveItem(company.campaigns, { ...parsed.data, id: change.id }, 'campaign');
      return { company: { ...company, campaigns }, event };
    }
  }
}
