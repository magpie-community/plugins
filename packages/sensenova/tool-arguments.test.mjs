import { describe, expect, test } from "bun:test";
import {
  isSenseNovaFlash68,
  shortModelId,
  stringifyToolArguments,
} from "./lib/normalize-tool-arguments.mjs";

const MODEL = "sensenova-token-plan/sensenova-6.8-flash-lite";
const RACCOON = "raccoon/sn-sensenova-6-8-flash";

function body(args, extra = {}) {
  return {
    model: MODEL,
    messages: [
      { role: "user", content: "Call echo with q=x." },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "echo", arguments: args } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "ok" },
      ...(extra.messages || []),
    ],
  };
}

describe("sensenova tool-call argument normalization", () => {
  test("model filter covers both token-plan and raccoon 6.8 flash", () => {
    expect(isSenseNovaFlash68(MODEL)).toBe(true);
    expect(isSenseNovaFlash68(RACCOON)).toBe(true);
    expect(isSenseNovaFlash68("sensenova-token-plan/deepseek-flash")).toBe(false);
    expect(isSenseNovaFlash68("sensenova-6.8-pro")).toBe(false);
    expect(shortModelId("sensenova-token-plan/SenseNova-6.8-Flash")).toBe("sensenova-6.8-flash");
  });

  test("object arguments become a JSON string", () => {
    const b = body({ q: "x" });
    expect(stringifyToolArguments(b, { modelId: MODEL })).toBe(1);
    expect(b.messages[1].tool_calls[0].function.arguments).toBe('{"q":"x"}');
  });

  test("array arguments become a JSON string", () => {
    const b = body([1, "two"]);
    expect(stringifyToolArguments(b, { modelId: MODEL })).toBe(1);
    expect(b.messages[1].tool_calls[0].function.arguments).toBe('[1,"two"]');
  });

  test("number/boolean/null arguments become JSON strings", () => {
    for (const [input, expected] of [[1, "1"], [true, "true"], [null, "null"]]) {
      const b = body(input);
      expect(stringifyToolArguments(b, { modelId: MODEL })).toBe(1);
      expect(b.messages[1].tool_calls[0].function.arguments).toBe(expected);
    }
  });

  test("already-string arguments are byte-for-byte unchanged", () => {
    const original = '{"already":"string"}';
    const b = body(original);
    expect(stringifyToolArguments(b, { modelId: MODEL })).toBe(0);
    expect(b.messages[1].tool_calls[0].function.arguments).toBe(original);
  });

  test("missing arguments and malformed tool calls are no-ops", () => {
    const b = { messages: [
      { role: "assistant", tool_calls: [{ function: {} }] },
      { role: "assistant", tool_calls: [null, {}] },
      { role: "user", content: "no calls" },
    ] };
    expect(stringifyToolArguments(b, { modelId: MODEL })).toBe(0);
  });

  test("non-SenseNova and disabled normalization are no-ops", () => {
    const b = body({ q: "x" });
    expect(stringifyToolArguments(b, { modelId: "sensenova-token-plan/deepseek-flash" })).toBe(0);
    expect(b.messages[1].tool_calls[0].function.arguments).toEqual({ q: "x" });
    expect(stringifyToolArguments(b, { modelId: MODEL, enabled: false })).toBe(0);
    expect(b.messages[1].tool_calls[0].function.arguments).toEqual({ q: "x" });
  });

  test("revert-fix: disabling the stringify branch reproduces the 400 shape", () => {
    // The upstream 400 is caused by leaving an object in `arguments`. This
    // fixture pins that shape so a future revert of the fix cannot silently
    // pass: with the fix disabled, `arguments` stays an object.
    const b = body({ q: "x" });
    expect(stringifyToolArguments(b, { modelId: MODEL, enabled: false })).toBe(0);
    expect(typeof b.messages[1].tool_calls[0].function.arguments).toBe("object");
    expect(stringifyToolArguments(b, { modelId: MODEL, enabled: true })).toBe(1);
    expect(typeof b.messages[1].tool_calls[0].function.arguments).toBe("string");
  });
});
