import { describe, expect, it } from 'vitest';
import {
  evaluateWorkspacePlanUsage,
  FREE_WORKSPACE_PLAN_LIMITS,
  workspacePlanTierSchema,
  workspaceUsageSchema,
} from '../src/index.js';

const freeUsage = {
  activeWorkspaces: 1,
  monthlyLeadsDiscovered: 100,
  monthlyEmailsSent: 25,
  activeSeats: 5,
};

describe('workspace plan usage', () => {
  it('defaults to free and permits projected totals at the free caps', () => {
    expect(workspacePlanTierSchema.parse(undefined)).toBe('free');
    expect(workspacePlanTierSchema.safeParse('trial').success).toBe(false);
    expect(evaluateWorkspacePlanUsage({ usage: freeUsage })).toMatchObject({
      effectiveTier: 'free',
      canProceed: true,
      canActivatePaidFeatures: false,
      requiresPaidActivation: false,
      limits: freeUsage,
      exceededLimits: [],
    });
  });

  it.each(Object.entries(freeUsage))('enforces the free quota for %s', (counter, limit) => {
    const usage = { ...freeUsage, [counter]: limit + 1 };
    expect(evaluateWorkspacePlanUsage({ usage })).toMatchObject({
      canProceed: false,
      exceededLimits: [{ counter, usage: limit + 1, limit }],
    });
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid usage counters (%s)', (activeSeats) => {
    expect(workspaceUsageSchema.safeParse({ ...freeUsage, activeSeats }).success).toBe(false);
  });

  it.each(['growth', 'enterprise'] as const)('blocks unactivated %s features', (tier) => {
    const paidLimits = { ...freeUsage, activeSeats: 50 };
    expect(evaluateWorkspacePlanUsage({ tier, usage: freeUsage, paidLimits })).toMatchObject({
      effectiveTier: 'free',
      canProceed: false,
      requiresPaidActivation: true,
      canActivatePaidFeatures: false,
      limits: FREE_WORKSPACE_PLAN_LIMITS,
    });
  });

  it('honors an active paid plan and enforces its configured limits', () => {
    const paidLimits = { ...freeUsage, activeSeats: 10 };
    const plan = { tier: 'growth', paidPlanActive: true, paidLimits } as const;
    expect(evaluateWorkspacePlanUsage({ ...plan, usage: paidLimits })).toMatchObject({
      effectiveTier: 'growth',
      canProceed: true,
      canActivatePaidFeatures: true,
      requiresPaidActivation: false,
    });
    expect(evaluateWorkspacePlanUsage({ ...plan, usage: { ...paidLimits, activeSeats: 11 } })).toMatchObject({
      canProceed: false,
      exceededLimits: [{ counter: 'activeSeats', usage: 11, limit: 10 }],
    });
  });

  it('honors a revenue-funded override for a selected paid tier and keeps default caps', () => {
    expect(evaluateWorkspacePlanUsage({
      tier: 'enterprise', usage: freeUsage, revenueFundedOverride: true,
    })).toMatchObject({
      effectiveTier: 'enterprise',
      canProceed: true,
      canActivatePaidFeatures: true,
      limits: FREE_WORKSPACE_PLAN_LIMITS,
    });
  });

  it('keeps the free guardrails even when paid settings are supplied for free', () => {
    const usage = { ...freeUsage, activeSeats: 6 };
    expect(evaluateWorkspacePlanUsage({
      usage, paidPlanActive: true, revenueFundedOverride: true, paidLimits: usage,
    })).toMatchObject({ effectiveTier: 'free', canProceed: false, canActivatePaidFeatures: false });
  });
});
