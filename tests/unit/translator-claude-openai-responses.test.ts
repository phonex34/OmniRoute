import assert from "node:assert/strict";
import test from "node:test";

const { FORMATS } = await import("../../open-sse/translator/formats.ts");
const { initState, translateResponse } = await import("../../open-sse/translator/index.ts");

function translateClaudeStream(chunks) {
  const state = initState(FORMATS.OPENAI_RESPONSES);
  const events = [];

  for (const chunk of chunks) {
    events.push(...translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES, chunk, state));
  }

  return events;
}

test("Claude -> Responses: the terminal waits for message_stop and keeps the stop reason", () => {
  const chunks = [
    { type: "message_start", message: { id: "claude_cut", model: "claude-test" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
  ];
  const isTerminal = (event) => /^response\.(completed|incomplete)$/.test(event.event);

  assert.equal(translateClaudeStream(chunks).some(isTerminal), false);
  const terminal = translateClaudeStream([...chunks, { type: "message_stop" }]).find(isTerminal);
  assert.equal(terminal?.event, "response.incomplete");
  assert.deepEqual(terminal?.data.response.incomplete_details, { reason: "max_output_tokens" });
});

test("Claude -> Responses: EOF without message_stop completes only after a real stop_reason", () => {
  const isTerminal = (event) => /^response\.(completed|incomplete|failed)$/.test(event.event);
  const flush = (chunks) => {
    const state = initState(FORMATS.OPENAI_RESPONSES);
    const events = [];
    for (const chunk of chunks) {
      events.push(...translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES, chunk, state));
    }
    events.push(...translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES, null, state));
    return events.filter(isTerminal);
  };
  const start = { type: "message_start", message: { id: "claude_eof", model: "claude-test" } };
  const text = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } };

  // A relay that drops message_stop after a real stop_reason still completes, exactly once.
  const stopped = flush([start, text, { type: "message_delta", delta: { stop_reason: "end_turn" } }]);
  assert.deepEqual(
    stopped.map((event) => event.event),
    ["response.completed"]
  );

  // EOF with no stop_reason at all is a truncated stream, never a success.
  const truncated = flush([start, text]);
  assert.deepEqual(
    truncated.map((event) => event.event),
    ["response.failed"]
  );
  assert.match(String(truncated[0].data.response.error?.message), /without a terminal marker/);
});

function findReasoningDone(events) {
  return events.find(
    (event) => event.event === "response.output_item.done" && event.data.item.type === "reasoning"
  );
}

function findReasoningDoneItems(events) {
  return events
    .filter(
      (event) => event.event === "response.output_item.done" && event.data.item.type === "reasoning"
    )
    .map((event) => event.data.item);
}

test("Claude -> Responses: streams thinking summaries and keeps the final signature encrypted", () => {
  const events = translateClaudeStream([
    { type: "message_start", message: { id: "claude_1", model: "claude-test" } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "plan" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_1" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "answer" } },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { input_tokens: 3, output_tokens: 4 },
    },
    { type: "message_stop" },
  ]);

  assert.ok(
    events.some(
      (event) =>
        event.event === "response.reasoning_summary_text.delta" && event.data.delta === "plan"
    )
  );
  assert.equal(findReasoningDone(events)?.data.item.encrypted_content, "sig_1");
  assert.ok(
    events.some(
      (event) => event.event === "response.output_text.delta" && event.data.delta === "answer"
    )
  );

  const completed = events.find((event) => event.event === "response.completed");
  assert.deepEqual(completed?.data.response.usage, {
    input_tokens: 3,
    output_tokens: 4,
    total_tokens: 7,
  });
});

test("Claude -> Responses: signature-only thinking does not create summary text", () => {
  const events = translateClaudeStream([
    { type: "message_start", message: { id: "claude_2", model: "claude-test" } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_only" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 1 },
    },
  ]);

  assert.equal(
    events.some((event) => event.event === "response.reasoning_summary_text.delta"),
    false
  );
  assert.equal(findReasoningDone(events)?.data.item.encrypted_content, "sig_only");
});

test("Claude -> Responses: separates multiple visible and redacted reasoning blocks", () => {
  const opaquePayload = "opaque_second";
  const events = translateClaudeStream([
    {
      type: "message_start",
      message: { id: "claude_multiple", model: "claude-test", usage: { input_tokens: 7 } },
    },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "first" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_first" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "redacted_thinking", data: opaquePayload },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ]);

  assert.deepEqual(findReasoningDoneItems(events), [
    {
      id: "rs_resp_claude_multiple_0",
      type: "reasoning",
      summary: [{ type: "summary_text", text: "first" }],
      status: "completed",
      encrypted_content: "sig_first",
    },
    {
      id: "rs_resp_claude_multiple_1",
      type: "reasoning",
      summary: [],
      status: "completed",
      encrypted_content: opaquePayload,
    },
  ]);
  assert.equal(
    events.some(
      (event) =>
        event.event.startsWith("response.reasoning_summary") &&
        JSON.stringify(event.data).includes(opaquePayload)
    ),
    false
  );
  const completed = events.find((event) => event.event === "response.completed");
  assert.deepEqual(completed?.data.response.usage, {
    input_tokens: 7,
    output_tokens: 5,
    total_tokens: 12,
  });
});

test("Claude -> Responses: signature-only thinking omits the summary lifecycle", () => {
  const events = translateClaudeStream([
    { type: "message_start", message: { id: "claude_omitted", model: "claude-test" } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_omitted" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} },
  ]);

  assert.equal(
    events.some((event) => event.event.startsWith("response.reasoning_summary")),
    false
  );
  assert.deepEqual(findReasoningDone(events)?.data.item, {
    id: "rs_resp_claude_omitted_0",
    type: "reasoning",
    summary: [],
    status: "completed",
    encrypted_content: "sig_omitted",
  });
});

test("Claude -> Responses: redacted thinking stays opaque and out of reasoning summaries", () => {
  const opaquePayload = "opaque_redacted_payload";
  const events = translateClaudeStream([
    {
      type: "message_start",
      message: { id: "claude_3", model: "claude-test", usage: { input_tokens: 2 } },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "redacted_thinking", data: opaquePayload },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 1 },
    },
  ]);

  const reasoningDone = findReasoningDone(events);
  assert.equal(reasoningDone?.data.item.encrypted_content, opaquePayload);
  assert.equal(
    events.some(
      (event) =>
        event.event.startsWith("response.reasoning_summary") &&
        JSON.stringify(event.data).includes(opaquePayload)
    ),
    false
  );
});
