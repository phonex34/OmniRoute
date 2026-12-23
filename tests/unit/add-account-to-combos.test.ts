import test from "node:test";
import assert from "node:assert/strict";

import {
  countPinnedSteps,
  placementAfterStep,
  planAccountPlacement,
  type PlannableCombo,
} from "../../src/lib/combos/addAccountToCombos.ts";
import { duplicateStepsForAccount, type BulkStep } from "../../src/lib/combos/comboStepBulkOps.ts";

const TEMPLATE = "acct-template";
const TARGET = "acct-target";
const OTHER = "acct-other";

function step(name: string, connectionId?: string | null): BulkStep {
  return {
    kind: "model",
    providerId: "claude",
    model: `claude/${name}`,
    weight: 0,
    ...(connectionId ? { connectionId, label: connectionId } : {}),
  };
}

const ref = (comboName: string): BulkStep => ({ kind: "combo-ref", comboName, weight: 0 });

function combo(id: string, models: BulkStep[]): PlannableCombo {
  return { id, name: `combo-${id}`, models };
}

test("plans every combo that pins the template account and omits the others", () => {
  const combos = [
    combo("a", [step("opus", TEMPLATE), step("sonnet", OTHER)]),
    combo("b", [step("sonnet", OTHER), step("haiku")]),
    combo("c", [step("haiku"), step("sonnet", TEMPLATE)]),
  ];
  const plan = planAccountPlacement(combos, TEMPLATE, TARGET);
  assert.deepEqual(plan, [
    {
      comboId: "a",
      comboName: "combo-a",
      candidates: [{ stepIndex: 0, model: "claude/opus", covered: false }],
    },
    {
      comboId: "c",
      comboName: "combo-c",
      candidates: [{ stepIndex: 1, model: "claude/sonnet", covered: false }],
    },
  ]);
});

test("a candidate is covered only by the same model pinned to the target account", () => {
  const combos = [
    combo("a", [
      step("opus", TEMPLATE),
      step("opus", TARGET),
      step("sonnet", TEMPLATE),
      step("haiku", TARGET),
    ]),
  ];
  const [plan] = planAccountPlacement(combos, TEMPLATE, TARGET);
  assert.deepEqual(plan.candidates, [
    { stepIndex: 0, model: "claude/opus", covered: true },
    { stepIndex: 2, model: "claude/sonnet", covered: false },
  ]);
});

test("a model the template pins twice in one combo yields a single, first candidate", () => {
  const combos = [
    combo("a", [step("opus", TEMPLATE), step("sonnet", OTHER), step("opus", TEMPLATE)]),
  ];
  const [plan] = planAccountPlacement(combos, TEMPLATE, TARGET);
  assert.deepEqual(plan.candidates, [{ stepIndex: 0, model: "claude/opus", covered: false }]);
});

test("combo-ref and unpinned steps are ignored", () => {
  const combos = [
    combo("a", [ref("other"), step("opus"), { ...step("sonnet"), connectionId: null }]),
    combo("b", [ref("other"), step("opus", TEMPLATE)]),
  ];
  const plan = planAccountPlacement(combos, TEMPLATE, TARGET);
  assert.deepEqual(
    plan.map((entry) => entry.comboId),
    ["b"]
  );
  assert.equal(plan[0].candidates[0].stepIndex, 1);
  assert.equal(countPinnedSteps(combos).size, 1);
});

test("a combo without a models array is skipped", () => {
  assert.deepEqual(
    planAccountPlacement(
      [
        { id: "x", name: "x" },
        { id: "y", name: "y", models: "bad" },
      ],
      TEMPLATE,
      TARGET
    ),
    []
  );
});

test("countPinnedSteps counts model steps per account across all combos", () => {
  const combos = [
    combo("a", [step("opus", TEMPLATE), step("sonnet", TEMPLATE), step("haiku", OTHER)]),
    combo("b", [step("opus", TEMPLATE), ref("a"), step("haiku")]),
  ];
  const counts = countPinnedSteps(combos);
  assert.equal(counts.get(TEMPLATE), 3);
  assert.equal(counts.get(OTHER), 1);
  assert.equal(counts.size, 2);
});

test("applying the uncovered candidates places copies after the same-model run", () => {
  const steps = [
    step("opus", TEMPLATE),
    step("opus", OTHER),
    step("sonnet", TEMPLATE),
    step("haiku", TEMPLATE),
    step("haiku", TARGET),
  ];
  const [plan] = planAccountPlacement([combo("a", steps)], TEMPLATE, TARGET);
  assert.deepEqual(
    plan.candidates.map((c) => [c.model, c.covered]),
    [
      ["claude/opus", false],
      ["claude/sonnet", false],
      ["claude/haiku", true],
    ]
  );

  const uncovered = plan.candidates.filter((c) => !c.covered).map((c) => c.stepIndex);
  const result = duplicateStepsForAccount(steps, uncovered, { connectionId: TARGET, label: "T" });

  assert.equal(result.added, 2);
  assert.equal(result.skipped, 0);
  assert.deepEqual(
    result.steps.map((s) => `${s.model}:${s.connectionId}`),
    [
      `claude/opus:${TEMPLATE}`,
      `claude/opus:${OTHER}`,
      `claude/opus:${TARGET}`,
      `claude/sonnet:${TEMPLATE}`,
      `claude/sonnet:${TARGET}`,
      `claude/haiku:${TEMPLATE}`,
      `claude/haiku:${TARGET}`,
    ]
  );
  assert.deepEqual(
    uncovered.map((index) => placementAfterStep(steps, index)),
    [2, 3]
  );
});

test("applying a plan whose candidates are all covered adds nothing", () => {
  const steps = [step("opus", TEMPLATE), step("opus", TARGET)];
  const [plan] = planAccountPlacement([combo("a", steps)], TEMPLATE, TARGET);
  assert.equal(plan.candidates[0].covered, true);
  const result = duplicateStepsForAccount(steps, [plan.candidates[0].stepIndex], {
    connectionId: TARGET,
  });
  assert.equal(result.added, 0);
  assert.equal(result.steps.length, 2);
});
