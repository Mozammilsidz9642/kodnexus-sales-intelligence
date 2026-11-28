import { z } from 'zod';

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const workspacePlanTierSchema = z.enum(['free', 'growth', 'enterprise']).default('free');
export const workspaceUsageSchema = z.strictObject({
  activeWorkspaces: counter,
  monthlyLeadsDiscovered: counter,
  monthlyEmailsSent: counter,
  activeSeats: counter,
});

export const workspacePlanUsageSchema = z.strictObject({
  tier: workspacePlanTierSchema,
  usage: workspaceUsageSchema,
  paidPlanActive: z.boolean().default(false),
  revenueFundedOverride: z.boolean().default(false),
  paidLimits: workspaceUsageSchema.optional(),
});

export type WorkspacePlanTier = z.infer<typeof workspacePlanTierSchema>;
export type WorkspaceUsage = z.infer<typeof workspaceUsageSchema>;
export type WorkspacePlanUsageInput = z.input<typeof workspacePlanUsageSchema>;

export const FREE_WORKSPACE_PLAN_LIMITS: Readonly<WorkspaceUsage> = Object.freeze({
  activeWorkspaces: 1,
  monthlyLeadsDiscovered: 100,
  monthlyEmailsSent: 25,
  activeSeats: 5,
});

const usageCounters = workspaceUsageSchema.keyof().options;

/** Compare projected totals and use activation flags and limits from trusted server state. */
export function evaluateWorkspacePlanUsage(input: WorkspacePlanUsageInput) {
  const { tier, usage, paidPlanActive, revenueFundedOverride, paidLimits } =
    workspacePlanUsageSchema.parse(input);
  const paidTierRequested = tier !== 'free';
  const canActivatePaidFeatures = paidTierRequested && (paidPlanActive || revenueFundedOverride);
  const effectiveTier: WorkspacePlanTier = canActivatePaidFeatures ? tier : 'free';
  const limits = canActivatePaidFeatures && paidLimits ? paidLimits : FREE_WORKSPACE_PLAN_LIMITS;
  const exceededLimits = usageCounters
    .filter((key) => usage[key] > limits[key])
    .map((key) => ({ counter: key, usage: usage[key], limit: limits[key] }));

  return {
    effectiveTier,
    canActivatePaidFeatures,
    requiresPaidActivation: paidTierRequested && !canActivatePaidFeatures,
    canProceed: (!paidTierRequested || canActivatePaidFeatures) && exceededLimits.length === 0,
    limits,
    exceededLimits,
  };
}
