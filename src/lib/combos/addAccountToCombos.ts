/**
 * @file addAccountToCombos.ts
 * @description Pure planner for "add an account to many combos by copying the placement of an
 * account that is already pinned there". Reads combos, never mutates them, does no I/O. The
 * step insertion itself is `duplicateStepsForAccount` (comboStepBulkOps.ts).
 */

import { isBulkModelStep, type BulkStep } from "./comboStepBulkOps";

export interface PlannableCombo {
  id: string;
  name: string;
  models?: unknown;
}

export interface PlacementCandidate {
  /** Index, in the combo's `models`, of the template account's step to copy. */
  stepIndex: number;
  model: string;
  /** The combo already has a step with this model pinned to the target account. */
  covered: boolean;
}

export interface ComboPlacementPlan {
  comboId: string;
  comboName: string;
  candidates: PlacementCandidate[];
}

/** The account a model step is pinned to, or null for dynamic/unpinned and non-model steps. */
function pinnedAccount(step: BulkStep | null | undefined): string | null {
  if (!step || !isBulkModelStep(step)) return null;
  return typeof step.connectionId === "string" && step.connectionId.length > 0
    ? step.connectionId
    : null;
}

/** How many model steps each account is pinned to across `combos`. */
export function countPinnedSteps(combos: readonly PlannableCombo[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const combo of combos) {
    const steps = Array.isArray(combo.models) ? (combo.models as BulkStep[]) : [];
    for (const step of steps) {
      const account = pinnedAccount(step);
      if (account) counts.set(account, (counts.get(account) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * For every combo with a model step pinned to `templateConnectionId`: one candidate per model
 * (the first such step wins), flagged `covered` when the combo already pins that model to
 * `targetConnectionId`. Combos without a template step are omitted.
 */
export function planAccountPlacement(
  combos: readonly PlannableCombo[],
  templateConnectionId: string,
  targetConnectionId: string
): ComboPlacementPlan[] {
  const plans: ComboPlacementPlan[] = [];
  for (const combo of combos) {
    const steps = Array.isArray(combo.models) ? (combo.models as BulkStep[]) : [];
    const coveredModels = new Set<string>();
    steps.forEach((step) => {
      if (pinnedAccount(step) === targetConnectionId) coveredModels.add(String(step.model));
    });

    const seen = new Set<string>();
    const candidates: PlacementCandidate[] = [];
    steps.forEach((step, stepIndex) => {
      if (pinnedAccount(step) !== templateConnectionId) return;
      const model = String(step.model);
      if (seen.has(model)) return;
      seen.add(model);
      candidates.push({ stepIndex, model, covered: coveredModels.has(model) });
    });
    if (candidates.length > 0) {
      plans.push({ comboId: combo.id, comboName: combo.name, candidates });
    }
  }
  return plans;
}

/**
 * 1-based position of the last step of the contiguous same-model run that contains
 * `stepIndex`: the copy lands directly after it (see `duplicateStepsForAccount`).
 */
export function placementAfterStep(steps: readonly BulkStep[], stepIndex: number): number {
  let end = stepIndex;
  while (end + 1 < steps.length && steps[end + 1]?.model === steps[stepIndex]?.model) end += 1;
  return end + 1;
}
