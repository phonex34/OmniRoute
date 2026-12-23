/**
 * An empty `response.completed` is a valid silent turn only when it came from an authenticated
 * execution of the registered Codex endpoint. The same body from a custom base URL, or with no
 * execution evidence, keeps the empty-content guard (fails over).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pipeWithDisconnect, createStreamController } from "../../open-sse/utils/streamHandler.ts";
import { FORMATS } from "../../open-sse/translator/formats.ts";
import { createSSEStream } from "../../open-sse/utils/stream.ts";
import { validateResponseQuality } from "../../open-sse/services/combo/validateQuality.ts";
import {
  hasTrustedEmptyTurn,
  markEmptyTurnExecution,
} from "../../open-sse/utils/emptyTurnPolicy.ts";
import { getRegistryEntry } from "../../open-sse/config/providerRegistry.ts";

const frame = (event: Record<string, unknown>) =>
  `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;

const emptyCompletedTurn = [
  frame({ type: "response.created", response: { id: "r", status: "in_progress", output: [] } }),
  frame({
    type: "response.completed",
    response: {
      id: "r",
      object: "response",
      status: "completed",
      error: null,
      output: [],
      usage: { input_tokens: 99, output_tokens: 4 },
    },
  }),
].join("");

const NATIVE_URL = getRegistryEntry("codex")!.baseUrl!;
const CUSTOM_URL = "https://codex-proxy.example.com/backend-api/codex/responses";
const NATIVE_WSS_URL = NATIVE_URL.replace(/^https:/, "wss:");

async function runTurn(requestUrl: string | null) {
  const raw = new Response(emptyCompletedTurn, { headers: { "Content-Type": "text/event-stream" } });
  const upstream = requestUrl
    ? markEmptyTurnExecution(raw, requestUrl, {
        connectionId: "codex-conn",
        accessToken: "codex-token",
      })
    : raw;
  const watched = pipeWithDisconnect(
    upstream,
    createSSEStream({
      targetFormat: FORMATS.OPENAI_RESPONSES,
      sourceFormat: FORMATS.OPENAI_RESPONSES,
      provider: "codex",
      trustedEmptyTurn: () => hasTrustedEmptyTurn(upstream),
      model: "gpt-6.1-sol",
      body: { input: "hi" },
    }),
    createStreamController({
      provider: "codex",
      model: "m",
      clientResponseFormat: FORMATS.OPENAI_RESPONSES,
    })
  );
  const text = await new Response(watched).text().catch((error: Error) => `THREW ${error.message}`);
  const quality = await validateResponseQuality(
    new Response(text, { headers: { "Content-Type": "text/event-stream" } }),
    true,
    { warn: () => undefined },
    undefined,
    undefined,
    () => hasTrustedEmptyTurn(upstream),
    false,
    "codex"
  );
  return { text, quality, trusted: hasTrustedEmptyTurn(upstream) };
}

test("registered Codex endpoint (https and its wss twin) grants the empty-turn exception", async () => {
  for (const url of [NATIVE_URL, NATIVE_WSS_URL]) {
    const { text, quality, trusted } = await runTurn(url);
    assert.equal(trusted, true, url);
    assert.doesNotMatch(text, /response\.failed|"type":"error"|THREW/, url);
    assert.equal(quality.valid, true, `${url}: ${quality.reason}`);
  }
});

test("a custom Codex base URL does not inherit the exception", async () => {
  const { trusted, quality } = await runTurn(CUSTOM_URL);
  assert.equal(trusted, false);
  assert.equal(quality.valid, false);
});

test("an empty completed turn with no execution evidence keeps the guard", async () => {
  const { trusted, quality } = await runTurn(null);
  assert.equal(trusted, false);
  assert.equal(quality.valid, false);
});
