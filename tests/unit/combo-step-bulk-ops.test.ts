import test from "node:test";
import assert from "node:assert/strict";

import {
  duplicateStepsForAccount,
  moveSelectedSteps,
  removeSelectedSteps,
  replaceStepsAccount,
  selectStepCluster,
  selectStepRange,
  type BulkStep,
} from "../../src/lib/combos/comboStepBulkOps.ts";

const letters = (count: number) =>
  Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i));
const join = (items: readonly string[]) => items.join("");

function model(
  providerId: string,
  name: string,
  connectionId?: string | null,
  extra: Partial<BulkStep> = {}
): BulkStep {
  return {
    kind: "model",
    providerId,
    model: `${providerId}/${name}`,
    ...(connectionId ? { connectionId } : {}),
    ...extra,
  };
}

const names = (steps: readonly BulkStep[]) =>
  steps.map((s) => `${s.model}${s.connectionId ? `@${s.connectionId}` : ""}`);

test("move top/bottom keeps relative order of a non-contiguous selection", () => {
  const steps = letters(6);
  const top = moveSelectedSteps(steps, [4, 1, 3], "top");
  assert.equal(join(top.steps), "bdeacf");
  assert.deepEqual(top.selected, [0, 1, 2]);
  const bottom = moveSelectedSteps(steps, [1, 3, 4], "bottom");
  assert.equal(join(bottom.steps), "acfbde");
  assert.deepEqual(bottom.selected, [3, 4, 5]);
});

test("move up shifts a contiguous block past one unselected neighbour", () => {
  const up = moveSelectedSteps(letters(6), [3, 4], "up");
  assert.equal(join(up.steps), "abdecf");
  assert.deepEqual(up.selected, [2, 3]);
});

test("move up of a non-contiguous selection collapses at the first member and shifts", () => {
  const up = moveSelectedSteps(letters(7), [2, 4, 5], "up");
  // rest = a b d g, block c e f lands before b (index 1)
  assert.equal(join(up.steps), "acefbdg");
  assert.deepEqual(up.selected, [1, 2, 3]);
});

test("move down collapses at the last member and shifts by one", () => {
  const down = moveSelectedSteps(letters(7), [1, 2, 4], "down");
  // rest = a d f g, block b c e: collapsed at last member slot (after d), then shifted past f
  assert.equal(join(down.steps), "adfbceg");
  assert.deepEqual(down.selected, [3, 4, 5]);
});

test("move up/down at the edge only collapses", () => {
  const up = moveSelectedSteps(letters(5), [0, 2], "up");
  assert.equal(join(up.steps), "acbde");
  assert.deepEqual(up.selected, [0, 1]);
  const down = moveSelectedSteps(letters(5), [2, 4], "down");
  assert.equal(join(down.steps), "abdce");
  assert.deepEqual(down.selected, [3, 4]);
});

test("move is a no-op for a contiguous block already at the edge", () => {
  const steps = letters(4);
  assert.deepEqual(moveSelectedSteps(steps, [0, 1], "up").steps, steps);
  assert.deepEqual(moveSelectedSteps(steps, [2, 3], "down").steps, steps);
  assert.deepEqual(moveSelectedSteps(steps, [0, 1], "top").steps, steps);
  assert.deepEqual(moveSelectedSteps(steps, [2, 3], "bottom").steps, steps);
});

test("move beforeIndex inserts the block before the original step", () => {
  const steps = letters(7);
  const moved = moveSelectedSteps(steps, [1, 5], { beforeIndex: 3 });
  assert.equal(join(moved.steps), "acbfdeg");
  assert.deepEqual(moved.selected, [2, 3]);
  const end = moveSelectedSteps(steps, [0, 2], { beforeIndex: steps.length });
  assert.equal(join(end.steps), "bdefgac");
  assert.deepEqual(end.selected, [5, 6]);
  const start = moveSelectedSteps(steps, [3, 6], { beforeIndex: 0 });
  assert.equal(join(start.steps), "dgabcef");
});

test("move beforeIndex inside the selection lands where that step was", () => {
  const steps = letters(6);
  // target b (index 1) is itself selected: block {b, d} stays put
  const same = moveSelectedSteps(steps, [1, 3], { beforeIndex: 1 });
  assert.equal(join(same.steps), "abdcef");
  assert.deepEqual(same.selected, [1, 2]);
  // target d (index 3) is selected: block {b, d} lands before the unselected steps that followed b
  const other = moveSelectedSteps(steps, [1, 3], { beforeIndex: 3 });
  assert.equal(join(other.steps), "acbdef");
  assert.deepEqual(other.selected, [2, 3]);
});

test("move ignores out-of-range and duplicate indexes, and never mutates", () => {
  const steps = letters(4);
  const frozen = Object.freeze([...steps]);
  const result = moveSelectedSteps(frozen, [2, 2, 9, -1, 1.5, Number.NaN], "top");
  assert.equal(join(result.steps), "cabd");
  assert.deepEqual(result.selected, [0]);
  assert.equal(join(frozen), "abcd");
  const none = moveSelectedSteps(frozen, [7, -3], "top");
  assert.deepEqual(none.steps, steps);
  assert.deepEqual(none.selected, []);
  assert.notEqual(none.steps, frozen);
  assert.deepEqual(moveSelectedSteps(frozen, [1], { beforeIndex: 99 }).steps, ["a", "c", "d", "b"]);
  assert.deepEqual(moveSelectedSteps(frozen, [1], { beforeIndex: -5 }).steps, ["b", "a", "c", "d"]);
});

test("selectStepRange is inclusive and order independent", () => {
  assert.deepEqual(selectStepRange(2, 5), [2, 3, 4, 5]);
  assert.deepEqual(selectStepRange(5, 2), [2, 3, 4, 5]);
  assert.deepEqual(selectStepRange(3, 3), [3]);
});

test("selectStepCluster matches by provider, model and account", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "acc-1"),
    model("cc", "sonnet", "acc-2"),
    model("gh", "opus", "acc-1"),
    { kind: "combo-ref", model: "cc/opus", comboName: "nested" },
    model("cc", "opus"),
    model("gh", "gpt"),
  ];
  assert.deepEqual(selectStepCluster(steps, 0, "provider"), [0, 1, 4]);
  assert.deepEqual(selectStepCluster(steps, 0, "model"), [0, 4]);
  assert.deepEqual(selectStepCluster(steps, 0, "account"), [0, 2]);
});

test("selectStepCluster with an unpinned anchor only selects unpinned steps of the same provider", () => {
  const steps: BulkStep[] = [
    model("cc", "opus"),
    model("cc", "sonnet", "acc-1"),
    model("gh", "gpt"),
    model("cc", "haiku"),
  ];
  assert.deepEqual(selectStepCluster(steps, 0, "account"), [0, 3]);
});

test("selectStepCluster returns only the anchor for a non-model anchor", () => {
  const steps: BulkStep[] = [
    { kind: "combo-ref", model: "cc/opus", comboName: "nested", providerId: "cc" },
    model("cc", "opus"),
  ];
  for (const by of ["provider", "model", "account"] as const) {
    assert.deepEqual(selectStepCluster(steps, 0, by), [0]);
  }
  assert.deepEqual(selectStepCluster(steps, 7, "provider"), [7]);
});

test("selectStepCluster treats a legacy kind-less entry as a model step with a prefix provider", () => {
  const steps: BulkStep[] = [{ model: "cc/opus" }, { model: "cc/sonnet" }, { model: "gh/gpt" }];
  assert.deepEqual(selectStepCluster(steps, 0, "provider"), [0, 1]);
});

test("duplicate pins a copy right after the source and selects the copies", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "acc-1", { id: "s1", label: "one@x.io" }),
    model("cc", "sonnet", "acc-1", { id: "s2", label: "one@x.io" }),
    model("gh", "gpt"),
  ];
  const result = duplicateStepsForAccount(steps, [0, 1], {
    connectionId: "acc-2",
    label: "two@x.io",
  });
  assert.deepEqual(names(result.steps), [
    "cc/opus@acc-1",
    "cc/opus@acc-2",
    "cc/sonnet@acc-1",
    "cc/sonnet@acc-2",
    "gh/gpt",
  ]);
  assert.deepEqual(result.selected, [1, 3]);
  assert.equal(result.added, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.steps[1].label, "two@x.io");
  assert.equal(result.steps[0].label, "one@x.io");
});

test("duplicate skips an existing (model, account) pair, a repeat and a source already on the account", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "acc-1"),
    model("cc", "opus", "acc-2"),
    model("cc", "sonnet", "acc-1"),
    model("cc", "haiku", "acc-2"),
    model("cc", "sonnet"),
  ];
  const result = duplicateStepsForAccount(steps, [0, 1, 2, 3, 4], { connectionId: "acc-2" });
  // opus@acc-1 -> exists; opus@acc-2 -> already there; sonnet@acc-1 -> copied; haiku@acc-2 -> already there;
  // unpinned sonnet -> pair was just added
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 4);
  assert.deepEqual(names(result.steps), [
    "cc/opus@acc-1",
    "cc/opus@acc-2",
    "cc/sonnet@acc-1",
    "cc/sonnet@acc-2",
    "cc/haiku@acc-2",
    "cc/sonnet",
  ]);
});

test("duplicate inserts after the end of the same-model run containing the source", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "a1"),
    model("cc", "opus", "a3"),
    model("gh", "gpt"),
    model("cc", "opus", "a4"),
    model("cc", "opus", "a5"),
    model("cc", "opus", "a6"),
    model("gh", "other"),
  ];
  const first = duplicateStepsForAccount(steps, [0], { connectionId: "a2" });
  assert.deepEqual(names(first.steps).slice(0, 4), [
    "cc/opus@a1",
    "cc/opus@a3",
    "cc/opus@a2",
    "gh/gpt",
  ]);
  const second = duplicateStepsForAccount(steps, [4], { connectionId: "a2" });
  assert.deepEqual(names(second.steps).slice(3, 8), [
    "cc/opus@a4",
    "cc/opus@a5",
    "cc/opus@a6",
    "cc/opus@a2",
    "gh/other",
  ]);
  assert.deepEqual(second.selected, [6]);
});

test("duplicate keeps source order when several copies land in the same run", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "a1", { label: "L1" }),
    model("cc", "opus", "a1", { label: "L1b" }),
    model("gh", "x"),
  ];
  // both sources share (model, a1), only the first copy is added; second counts as skipped
  const result = duplicateStepsForAccount(steps, [1, 0], { connectionId: "a2" });
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 1);

  const multi: BulkStep[] = [
    model("cc", "opus", "a1"),
    model("cc", "opus", "a1"),
    model("cc", "sonnet", "a1"),
  ];
  const copies = duplicateStepsForAccount(multi, [0, 2], { connectionId: "a2" });
  assert.deepEqual(names(copies.steps), [
    "cc/opus@a1",
    "cc/opus@a1",
    "cc/opus@a2",
    "cc/sonnet@a1",
    "cc/sonnet@a2",
  ]);
  assert.deepEqual(copies.selected, [2, 4]);
});

test("duplicate handles ids: makeId when the source has one, dropped otherwise", () => {
  const steps: BulkStep[] = [model("cc", "opus", "a1", { id: "old" }), model("cc", "sonnet", "a1")];
  let counter = 0;
  const makeId = () => `new-${++counter}`;
  const withMaker = duplicateStepsForAccount(steps, [0, 1], { connectionId: "a2" }, makeId);
  assert.equal(withMaker.steps[1].id, "new-1");
  assert.equal("id" in withMaker.steps[3], false);
  assert.equal(counter, 1);

  const without = duplicateStepsForAccount(steps, [0], { connectionId: "a2" });
  assert.equal("id" in without.steps[1], false);
  assert.equal(without.steps[0].id, "old");
});

test("duplicate ignores non-model steps and out-of-range indexes and does not mutate", () => {
  const steps: BulkStep[] = Object.freeze([
    { kind: "combo-ref", model: "nested", comboName: "nested" },
    model("cc", "opus", "a1", { label: "old" }),
  ]) as unknown as BulkStep[];
  const result = duplicateStepsForAccount(steps, [0, 5, -1, 1, 1], { connectionId: "a2" });
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 0);
  assert.equal("label" in result.steps[2], false);
  assert.equal(steps.length, 2);
  assert.equal(steps[1].label, "old");
  assert.equal(steps[1].connectionId, "a1");
});

test("replace re-pins the selection and drops later duplicates", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "a1", { label: "one" }),
    model("cc", "opus", "a2", { label: "two" }),
    model("cc", "sonnet", "a1", { label: "one" }),
    model("cc", "haiku"),
  ];
  const result = replaceStepsAccount(steps, [0, 2, 3], { connectionId: "a2", label: "two" });
  // opus@a1 -> opus@a2 collides with the existing later opus@a2: the earlier (re-pinned) one is kept
  assert.deepEqual(names(result.steps), ["cc/opus@a2", "cc/sonnet@a2", "cc/haiku@a2"]);
  assert.equal(result.removedDuplicates, 1);
  assert.deepEqual(result.selected, [0, 1, 2]);
  assert.equal(steps[0].connectionId, "a1");
});

test("replace drops a re-pinned step that collides with an earlier step and collapses selected twins", () => {
  const steps: BulkStep[] = [
    model("cc", "opus", "a2"),
    model("cc", "opus", "a1"),
    model("cc", "opus", "a3"),
    model("cc", "sonnet", "a1"),
  ];
  const result = replaceStepsAccount(steps, [1, 2, 3], { connectionId: "a2" });
  assert.deepEqual(names(result.steps), ["cc/opus@a2", "cc/sonnet@a2"]);
  assert.equal(result.removedDuplicates, 2);
  assert.deepEqual(result.selected, [1]);
});

test("replace clears a stale label when none is given and skips non-model steps", () => {
  const steps: BulkStep[] = [
    { kind: "combo-ref", model: "nested", comboName: "nested" },
    model("cc", "opus", "a1", { label: "old" }),
  ];
  const result = replaceStepsAccount(steps, [0, 1, 9], { connectionId: "a2" });
  assert.deepEqual(result.steps[0], steps[0]);
  assert.equal(result.steps[1].connectionId, "a2");
  assert.equal("label" in result.steps[1], false);
  assert.deepEqual(result.selected, [1]);
  assert.equal(steps[1].connectionId, "a1");
});

test("remove drops the selection and clears it", () => {
  const steps = letters(5);
  const result = removeSelectedSteps(steps, [3, 1, 1, 42]);
  assert.equal(join(result.steps), "ace");
  assert.deepEqual(result.selected, []);
  assert.equal(join(steps), "abcde");
  assert.deepEqual(removeSelectedSteps(steps, []).steps, steps);
});
