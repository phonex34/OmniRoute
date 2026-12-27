/**
 * @file comboStepBulkOps.ts
 * @description Pure multi-step operations for the combo editor: block move, cluster
 * selection, duplicate/replace account pinning and removal. No React, no I/O, inputs are
 * never mutated.
 */

export type BulkStep = Record<string, unknown> & {
  kind?: string;
  model?: string;
  providerId?: string;
  connectionId?: string | null;
  label?: string;
  id?: string;
};

/** `selected` = indexes of the affected steps in the NEW array, ascending. */
export interface BulkResult<T> {
  steps: T[];
  selected: number[];
}

export type MoveTarget = "top" | "bottom" | "up" | "down" | { beforeIndex: number };

export type StepClusterKey = "provider" | "model" | "account";

export interface BulkAccount {
  connectionId: string;
  label?: string;
}

/** Ascending, de-duplicated, in-range indexes. */
function normalizeSelection(selected: readonly number[], length: number): number[] {
  const unique = new Set<number>();
  for (const index of selected) {
    if (Number.isInteger(index) && index >= 0 && index < length) unique.add(index);
  }
  return [...unique].sort((a, b) => a - b);
}

function rangeFrom(start: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => start + i);
}

/** A concrete model step: `kind: "model"`, or a legacy entry with no `kind` but a `model`. */
export function isBulkModelStep(step: BulkStep | null | undefined): boolean {
  if (!step) return false;
  return step.kind === "model" || (step.kind === undefined && typeof step.model === "string");
}

function connectionOf(step: BulkStep): string | null {
  return typeof step.connectionId === "string" && step.connectionId.length > 0
    ? step.connectionId
    : null;
}

/** `providerId`, or the routing prefix of a legacy `provider/model` entry without one. */
function providerOf(step: BulkStep): string | null {
  if (typeof step.providerId === "string" && step.providerId.length > 0) return step.providerId;
  if (typeof step.model !== "string") return null;
  const slash = step.model.indexOf("/");
  return slash > 0 ? step.model.slice(0, slash) : null;
}

export function moveSelectedSteps<T>(
  steps: readonly T[],
  selected: readonly number[],
  target: MoveTarget
): BulkResult<T> {
  const picked = normalizeSelection(selected, steps.length);
  if (picked.length === 0) return { steps: [...steps], selected: [] };

  const pickedSet = new Set(picked);
  const block = picked.map((i) => steps[i]);
  const rest = steps.filter((_, i) => !pickedSet.has(i));

  let insertAt: number;
  if (target === "top") {
    insertAt = 0;
  } else if (target === "bottom") {
    insertAt = rest.length;
  } else if (target === "up") {
    // Collapse at the first member's slot, then shift past one unselected neighbour.
    insertAt = Math.max(0, picked[0] - 1);
  } else if (target === "down") {
    const last = picked[picked.length - 1];
    insertAt = Math.min(rest.length, last + 1 - picked.length + 1);
  } else {
    const before = target.beforeIndex;
    if (!Number.isFinite(before)) return { steps: [...steps], selected: picked };
    const limit = Math.min(Math.max(Math.trunc(before), 0), steps.length);
    insertAt = limit - picked.filter((i) => i < limit).length;
  }

  const next = [...rest];
  next.splice(insertAt, 0, ...block);
  return { steps: next, selected: rangeFrom(insertAt, block.length) };
}

export function selectStepRange(anchorIndex: number, index: number): number[] {
  if (!Number.isInteger(anchorIndex) || !Number.isInteger(index)) return [];
  const start = Math.max(0, Math.min(anchorIndex, index));
  const end = Math.max(anchorIndex, index);
  return end < start ? [] : rangeFrom(start, end - start + 1);
}

export function selectStepCluster<T extends BulkStep>(
  steps: readonly T[],
  anchorIndex: number,
  by: StepClusterKey
): number[] {
  const anchor = steps[anchorIndex];
  if (!anchor || !isBulkModelStep(anchor)) return [anchorIndex];

  const anchorProvider = providerOf(anchor);
  const anchorConnection = connectionOf(anchor);
  const matches = (step: T): boolean => {
    if (by === "provider") return providerOf(step) === anchorProvider;
    if (by === "model") return step.model === anchor.model;
    if (anchorConnection !== null) return connectionOf(step) === anchorConnection;
    return connectionOf(step) === null && providerOf(step) === anchorProvider;
  };

  const result: number[] = [];
  steps.forEach((step, i) => {
    if (isBulkModelStep(step) && matches(step)) result.push(i);
  });
  return result;
}

function pinTo<T extends BulkStep>(step: T, account: BulkAccount): T {
  const next: Record<string, unknown> = { ...step, connectionId: account.connectionId };
  // A label naming the previous account would be stale.
  if (account.label !== undefined) next.label = account.label;
  else delete next.label;
  return next as T;
}

export function duplicateStepsForAccount<T extends BulkStep>(
  steps: readonly T[],
  selected: readonly number[],
  account: BulkAccount,
  makeId?: () => string
): BulkResult<T> & { added: number; skipped: number } {
  const picked = normalizeSelection(selected, steps.length);
  const taken = new Set<string>();
  for (const step of steps) {
    if (isBulkModelStep(step) && connectionOf(step) === account.connectionId) {
      taken.add(String(step.model));
    }
  }

  // Original index of the run end -> copies to insert after it, in source order.
  const afterRunEnd = new Map<number, T[]>();
  let skipped = 0;
  for (const index of picked) {
    const source = steps[index];
    if (!isBulkModelStep(source)) continue;
    const model = String(source.model);
    if (connectionOf(source) === account.connectionId || taken.has(model)) {
      skipped += 1;
      continue;
    }
    taken.add(model);

    const copy = pinTo(source, account) as Record<string, unknown>;
    if (source.id !== undefined && makeId) copy.id = makeId();
    else delete copy.id;

    let runEnd = index;
    while (runEnd + 1 < steps.length && steps[runEnd + 1].model === source.model) runEnd += 1;
    const group = afterRunEnd.get(runEnd);
    if (group) group.push(copy as T);
    else afterRunEnd.set(runEnd, [copy as T]);
  }

  const next: T[] = [];
  const added: number[] = [];
  steps.forEach((step, i) => {
    next.push(step);
    for (const copy of afterRunEnd.get(i) ?? []) {
      added.push(next.length);
      next.push(copy);
    }
  });
  return { steps: next, selected: added, added: added.length, skipped };
}

export function replaceStepsAccount<T extends BulkStep>(
  steps: readonly T[],
  selected: readonly number[],
  account: BulkAccount
): BulkResult<T> & { removedDuplicates: number } {
  const picked = new Set(normalizeSelection(selected, steps.length));
  const seen = new Set<string>();
  const repinnedKeys = new Set<string>();
  const next: T[] = [];
  const survivors: number[] = [];
  let removedDuplicates = 0;

  steps.forEach((step, i) => {
    const repin = picked.has(i) && isBulkModelStep(step);
    const current = repin ? pinTo(step, account) : step;
    const connection = isBulkModelStep(current) ? connectionOf(current) : null;
    const key = connection === null ? null : `${String(current.model)}\u0000${connection}`;

    if (key !== null && (repin ? seen.has(key) : repinnedKeys.has(key))) {
      removedDuplicates += 1;
      return;
    }
    if (key !== null) {
      seen.add(key);
      if (repin) repinnedKeys.add(key);
    }
    if (repin) survivors.push(next.length);
    next.push(current);
  });
  return { steps: next, selected: survivors, removedDuplicates };
}

export function removeSelectedSteps<T>(
  steps: readonly T[],
  selected: readonly number[]
): BulkResult<T> {
  const picked = new Set(normalizeSelection(selected, steps.length));
  return { steps: steps.filter((_, i) => !picked.has(i)), selected: [] };
}
