// A relay keepalive whose whole data is `{}` is dropped by the native-Claude frame guard, but
// that leniency must never let an empty frame stand in for the success terminal.

import test from "node:test";
import assert from "node:assert/strict";

import { createSSEDataLineNormalizer } from "../../open-sse/utils/streamHelpers.ts";

function run(frames: string[][]): string[] {
  const normalizer = createSSEDataLineNormalizer(undefined, {
    guardClaude: true,
    holdClaudeStop: true,
  });
  const out = normalizer.normalize(frames.flat());
  return [...out, ...normalizer.normalize([], true)];
}

const STOP = ["event: message_stop", 'data: {"type":"message_stop"}', ""];

test("a `data: {}` keepalive is dropped and the real message_stop is still released", () => {
  for (const named of [["event: content_block_delta"], ["event: ping"], []]) {
    const out = run([[...named, "data: {}", ""], STOP]);
    assert.deepEqual(out, STOP, `named=${named.join("")}`);
  }
});

test("`event: message_stop` carrying `data: {}` stays an invalid frame, never a terminal", () => {
  assert.deepEqual(run([["event: message_stop", "data: {}", ""]]), []);
  // An earlier harmless keepalive does not rehabilitate a later phantom stop.
  assert.deepEqual(run([["event: ping", "data: {}", ""], ["event: message_stop", "data: {}", ""]]), []);
});

test("an empty `{}` frame alone never counts as a stop", () => {
  assert.deepEqual(run([["data: {}", ""]]), []);
});

test("a keepalive `{}` in a later chunk never clears an already-invalid stream", () => {
  const normalizer = createSSEDataLineNormalizer(undefined, {
    guardClaude: true,
    holdClaudeStop: true,
  });
  // Each normalize() call is a separate upstream chunk; `invalid` must stay latched across them.
  const out = [
    ...normalizer.normalize(STOP),
    ...normalizer.normalize(["event: content_block_delta", 'data: {"no":"type"}', ""]),
  ];
  assert.equal(normalizer.invalid(), true);
  out.push(...normalizer.normalize(["data: {}", ""]));
  assert.equal(normalizer.invalid(), true, "an empty frame must not reset the failure");
  out.push(...normalizer.normalize([], true));
  assert.deepEqual(out, [], "a stream that failed validation must not release its message_stop");
});
