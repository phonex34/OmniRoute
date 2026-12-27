import test from "node:test";
import assert from "node:assert";
import {
  coerceSchemaNumericFields,
  normalizeClaudeToolInputSchema,
  stripInvalidSchemaConstructs,
  coerceToolSchemas,
  injectEmptyReasoningContentForToolCalls,
  injectOptionalEnumOmissionForTools,
  injectOptionalEnumOmissionSentinel,
  sanitizeClaudeToolSchema,
  sanitizeToolDescription,
  sanitizeToolDescriptions,
} from "../../open-sse/translator/helpers/schemaCoercion.ts";

interface DeepRecord {
  [key: string]: DeepRecord & unknown;
}
const rec = (value: unknown): DeepRecord => value as DeepRecord;

test("coerceSchemaNumericFields converts string numbers to actual numbers", () => {
  const schema = {
    type: "object",
    properties: {
      items: {
        type: "array",
        minItems: "1",
        maxItems: "2",
      },
    },
    minimum: "5",
  };

  const result = coerceSchemaNumericFields(schema);

  assert.strictEqual(rec(result).minimum, 5);
  assert.strictEqual(rec(result).properties.items.minItems, 1);
  assert.strictEqual(rec(result).properties.items.maxItems, 2);
});

test("coerceSchemaNumericFields ignores non-numeric strings", () => {
  const schema = {
    minimum: "abc",
    maximum: "10.5",
  };

  const result = coerceSchemaNumericFields(schema);

  assert.strictEqual(rec(result).minimum, "abc");
  assert.strictEqual(rec(result).maximum, 10.5);
});

test("coerceToolSchemas applies coercion to OpenAI tools", () => {
  const tools = [
    {
      type: "function",
      function: {
        name: "test",
        parameters: {
          properties: { val: { minLength: "2" } },
        },
      },
    },
  ];

  const result = coerceToolSchemas(tools);
  assert.strictEqual(result[0].function.parameters.properties.val.minLength, 2);
});

test("coerceToolSchemas applies coercion to Claude tools", () => {
  const tools = [
    {
      name: "test",
      input_schema: {
        properties: { val: { maxLength: "10" } },
      },
    },
  ];

  const result = coerceToolSchemas(tools);
  assert.strictEqual(result[0].input_schema.properties.val.maxLength, 10);
});

test("sanitizeToolDescription converts null to empty string (OpenAI format)", () => {
  const tool = {
    type: "function",
    function: { name: "test", description: null, parameters: {} },
  };
  const result = sanitizeToolDescription(tool);
  assert.equal(rec(result).function.description, "");
});

test("sanitizeToolDescription converts number to string (OpenAI format)", () => {
  const tool = {
    type: "function",
    function: { name: "test", description: 42, parameters: {} },
  };
  const result = sanitizeToolDescription(tool);
  assert.equal(rec(result).function.description, "42");
});

test("sanitizeToolDescription handles Claude format", () => {
  const tool = { name: "test", description: null, input_schema: {} };
  const result = sanitizeToolDescription(tool);
  assert.equal(rec(result).description, "");
});

test("sanitizeToolDescription preserves valid string descriptions", () => {
  const tool = {
    type: "function",
    function: { name: "test", description: "A useful tool", parameters: {} },
  };
  const result = sanitizeToolDescription(tool);
  assert.equal(rec(result).function.description, "A useful tool");
});

test("sanitizeToolDescriptions works on arrays", () => {
  const tools = [
    { name: "test1", description: null, input_schema: {} },
    { type: "function", function: { name: "test2", description: 42, parameters: {} } },
  ];
  const result = sanitizeToolDescriptions(tools);
  assert.strictEqual(result[0].description, "");
  assert.strictEqual(result[1].function.description, "42");
});

test("injectEmptyReasoningContentForToolCalls supports DeepSeek V4 models across providers", () => {
  const messages = [
    { role: "user", content: "hello" },
    { role: "assistant", tool_calls: [{ id: "call_1" }] },
  ];

  for (const provider of ["openrouter", "fireworks", "deepinfra"]) {
    const result = injectEmptyReasoningContentForToolCalls(
      messages,
      provider,
      "accounts/fireworks/models/deepseek-v4-pro"
    ) as Array<{ reasoning_content?: string }>;

    assert.equal(result[1].reasoning_content, "");
  }
});

test("injectEmptyReasoningContentForToolCalls supports Kimi K2 models", () => {
  const messages = [
    { role: "user", content: "hello" },
    { role: "assistant", tool_calls: [{ id: "call_1" }] },
  ];

  for (const model of ["kimi-k2", "kimi-k2.5", "kimi-k2.6", "kimi-k2-thinking"]) {
    const result = injectEmptyReasoningContentForToolCalls(messages, "moonshot", model) as Array<{
      reasoning_content?: string;
    }>;

    assert.equal(result[1].reasoning_content, "", `should inject reasoning_content for ${model}`);
  }
});

test("injectEmptyReasoningContentForToolCalls supports Kimi K2 via Qoder provider", () => {
  const messages = [
    { role: "user", content: "hello" },
    { role: "assistant", tool_calls: [{ id: "call_1" }] },
  ];

  const result = injectEmptyReasoningContentForToolCalls(
    messages,
    "qoder",
    "kimi-k2-thinking"
  ) as Array<{ reasoning_content?: string }>;

  assert.equal(result[1].reasoning_content, "");
});

test("injectEmptyReasoningContentForToolCalls supports all reasoning replay providers", () => {
  const messages = [
    { role: "user", content: "hello" },
    { role: "assistant", tool_calls: [{ id: "call_1" }] },
  ];

  const reasoningProviders = [
    { provider: "deepseek", model: "deepseek-chat" },
    { provider: "opencode-go", model: "some-model" },
    { provider: "nebius", model: "qwq-32b" },
    { provider: "sambanova", model: "qwen3-thinking" },
    { provider: "fireworks", model: "glm-5-thinking" },
    { provider: "together", model: "mimo-v2.5" },
    { provider: "xiaomi-mimo", model: "mimo-v2.5-pro" },
  ];

  for (const { provider, model } of reasoningProviders) {
    const result = injectEmptyReasoningContentForToolCalls(messages, provider, model) as Array<{
      reasoning_content?: string;
    }>;

    assert.equal(
      result[1].reasoning_content,
      "",
      `should inject reasoning_content for ${provider}/${model}`
    );
  }
});

test("injectEmptyReasoningContentForToolCalls skips non-reasoning models", () => {
  const messages = [{ role: "assistant", tool_calls: [{ id: "call_1" }] }];

  const nonReasoningModels = [
    { provider: "openai", model: "gpt-4" },
    { provider: "anthropic", model: "claude-sonnet-4" },
    { provider: "google", model: "gemini-pro" },
    { provider: "groq", model: "llama-3" },
    { provider: "siliconflow", model: "deepseek-r1" },
    { provider: "deepinfra", model: "deepseek-reasoner" },
  ];

  for (const { provider, model } of nonReasoningModels) {
    const result = injectEmptyReasoningContentForToolCalls(messages, provider, model) as Array<{
      reasoning_content?: string;
    }>;

    assert.equal(
      result[0].reasoning_content,
      undefined,
      `should NOT inject reasoning_content for ${provider}/${model}`
    );
  }
});

// #7023 — optional-enum null-omission sentinel
test("injectOptionalEnumOmissionSentinel: no-op on non-object schema", () => {
  assert.strictEqual(injectOptionalEnumOmissionSentinel(null), null);
  assert.strictEqual(injectOptionalEnumOmissionSentinel("not-a-schema"), "not-a-schema");
});

test("injectOptionalEnumOmissionSentinel: no-op when schema has no properties", () => {
  const schema = { type: "object" };
  assert.deepStrictEqual(injectOptionalEnumOmissionSentinel(schema), schema);
});

test("injectOptionalEnumOmissionSentinel: preserves an already-present null in enum without duplicating", () => {
  const schema = {
    type: "object",
    properties: { mode: { type: ["string", "null"], enum: ["a", "b", null] } },
    required: [],
  };
  const result = injectOptionalEnumOmissionSentinel(schema) as {
    properties: { mode: { enum: unknown[] } };
  };
  assert.deepStrictEqual(result.properties.mode.enum, ["a", "b", null]);
});

test("injectOptionalEnumOmissionForTools: non-array input passed through unchanged", () => {
  assert.strictEqual(injectOptionalEnumOmissionForTools(null), null);
  assert.strictEqual(injectOptionalEnumOmissionForTools(undefined), undefined);
});

test("injectOptionalEnumOmissionForTools: Chat Completions {function:{parameters}} shape is left untouched", () => {
  const tools = [
    {
      type: "function",
      function: {
        name: "Agent",
        parameters: {
          type: "object",
          properties: { isolation: { type: "string", enum: ["worktree", "remote"] } },
          required: [],
        },
      },
    },
  ];
  const result = injectOptionalEnumOmissionForTools(tools) as Array<{
    function: { parameters: { properties: { isolation: { enum: unknown[] } } } };
  }>;
  // Chat Completions shape (nested under `.function`) is out of scope for this
  // Responses-API-only injector — assert it is not mutated.
  assert.deepStrictEqual(result[0].function.parameters.properties.isolation.enum, [
    "worktree",
    "remote",
  ]);
});

test("numeric coercion reaches nested schema maps and conditional lists without mutating input", () => {
  const leaf = { minimum: "3" };
  const schema = { dependentSchemas: { x: { if: { anyOf: [leaf] }, else: { not: leaf } } } };
  assert.deepStrictEqual(coerceSchemaNumericFields(schema), {
    dependentSchemas: { x: { if: { anyOf: [{ minimum: 3 }] }, else: { not: { minimum: 3 } } } },
  });
  assert.equal(leaf.minimum, "3");
});

test("schema slots and property maps preserve booleans but replace placeholders", () => {
  const fields = { items: false, required: "[MaxDepth]", type: { minimum: "2" } };
  assert.deepStrictEqual(
    stripInvalidSchemaConstructs({
      properties: fields,
      $defs: fields,
      items: false,
      contains: "[MaxDepth]",
      description: "[MaxDepth]",
    }),
    {
      properties: { items: false, required: {}, type: { minimum: 2 } },
      $defs: { items: false, required: {}, type: { minimum: 2 } },
      items: false,
      contains: {},
      description: "[MaxDepth]",
    }
  );
});

test("root unions keep earlier properties and combine shared requirements with allOf", () => {
  assert.deepStrictEqual(
    normalizeClaudeToolInputSchema({
      anyOf: [{ properties: { x: false }, required: ["x"] }],
      allOf: [{ properties: { x: true, y: {} }, required: ["y", "y"] }],
    }),
    { type: "object", properties: { x: false, y: {} }, required: ["x", "y"] }
  );
});

// Anthropic rejects `oneOf`/`allOf`/`anyOf` at the TOP LEVEL of a tool
// input_schema (`tools.N.custom.input_schema: input_schema does not support
// oneOf, allOf, or anyOf at the top level`). Nested combinators remain valid
// and must be preserved. See production incident 2026-07-06 (opencode + MCP
// tools routed to a claude OAuth account).
test("sanitizeClaudeToolSchema flattens top-level allOf into merged properties", () => {
  const schema = {
    type: "object",
    allOf: [
      { properties: { a: { type: "string" } }, required: ["a"] },
      { properties: { b: { type: "number" } }, required: ["b"] },
    ],
  };

  const result = rec(sanitizeClaudeToolSchema(schema));

  assert.strictEqual(result.allOf, undefined, "top-level allOf must be removed");
  assert.strictEqual(result.type, "object");
  assert.deepStrictEqual(Object.keys(result.properties as object).sort(), ["a", "b"]);
  assert.deepStrictEqual((result.required as unknown as string[]).sort(), ["a", "b"]);
});

test("sanitizeClaudeToolSchema flattens top-level anyOf into an object schema", () => {
  const schema = {
    anyOf: [
      { type: "null" },
      { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
    ],
  };

  const result = rec(sanitizeClaudeToolSchema(schema));

  assert.strictEqual(result.anyOf, undefined, "top-level anyOf must be removed");
  assert.strictEqual(result.type, "object");
  assert.ok(result.properties && "x" in result.properties);
});

test("sanitizeClaudeToolSchema flattens top-level oneOf into an object schema", () => {
  const schema = {
    description: "pick one",
    oneOf: [
      { type: "object", properties: { m: { type: "string" } } },
      { type: "object", properties: { n: { type: "number" } } },
    ],
  };

  const result = rec(sanitizeClaudeToolSchema(schema));

  assert.strictEqual(result.oneOf, undefined, "top-level oneOf must be removed");
  assert.strictEqual(result.type, "object");
  assert.ok(result.properties, "flattened schema must expose properties");
});

test("sanitizeClaudeToolSchema preserves NESTED anyOf inside a property", () => {
  const schema = {
    type: "object",
    properties: {
      value: {
        anyOf: [{ type: "string" }, { type: "number" }],
      },
    },
  };

  const result = rec(sanitizeClaudeToolSchema(schema));

  assert.ok(Array.isArray(result.properties.value.anyOf), "nested anyOf must survive");
  assert.strictEqual(result.properties.value.anyOf.length, 2);
});

test("sanitizeClaudeToolSchema returns a valid object schema when a combinator has no usable variant", () => {
  const schema = { anyOf: [{ type: "null" }] };

  const result = rec(sanitizeClaudeToolSchema(schema));

  assert.strictEqual(result.anyOf, undefined);
  assert.strictEqual(result.type, "object");
  assert.deepStrictEqual(result.properties, {});
});
