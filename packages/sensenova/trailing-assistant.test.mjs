import { describe, expect, test } from "bun:test";
import {
  CONTINUE,
  isSenseNovaFlashLite68,
  repairTrailingAssistant,
} from "./lib/normalize-trailing-assistant.mjs";

const MODEL = "sensenova-token-plan/sensenova-6.8-flash-lite";

const base = (tail) => ({
  model: MODEL,
  messages: [{ role: "user", content: "What is 3+5?" }, ...tail],
});

describe("sensenova trailing-assistant repair", () => {
  test("model filter covers both flash-lite ids and nothing else", () => {
    expect(isSenseNovaFlashLite68(MODEL)).toBe(true);
    expect(isSenseNovaFlashLite68("raccoon/sn-sensenova-6-8-flash-lite")).toBe(true);
    // the non-lite flash models answer this shape normally: left alone
    expect(isSenseNovaFlashLite68("sensenova-token-plan/sensenova-6.8-flash")).toBe(false);
    expect(isSenseNovaFlashLite68("raccoon/sn-sensenova-6-8-flash")).toBe(false);
    expect(isSenseNovaFlashLite68("sensenova-token-plan/deepseek-flash")).toBe(false);
    expect(isSenseNovaFlashLite68("sensenova-6.8-pro")).toBe(false);
  });

  test("a non-lite flash request is left byte-for-byte unchanged", () => {
    const body = base([{ role: "assistant", content: "4" }]);
    body.model = "sensenova-token-plan/sensenova-6.8-flash";
    const before = JSON.stringify(body);
    expect(repairTrailingAssistant(body, { modelId: body.model })).toBe(false);
    expect(JSON.stringify(body)).toBe(before);
  });

  test("a trailing assistant without tool_calls gets a continuation user turn", () => {
    const body = base([{ role: "assistant", content: "4" }]);
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(true);
    expect(body.messages.at(-1)).toEqual({ role: "user", content: CONTINUE });
  });

  test("a trailing assistant with tool_calls is untouched", () => {
    const body = base([{ role: "assistant", content: null, tool_calls: [{ id: "c1" }] }]);
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(false);
    expect(body.messages.at(-1).role).toBe("assistant");
  });

  test("a request already ending in user is untouched", () => {
    const body = base([{ role: "assistant", content: "4" }, { role: "user", content: "Again" }]);
    const before = JSON.stringify(body);
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(false);
    expect(JSON.stringify(body)).toBe(before);
  });

  test("non-SenseNova and disabled paths are no-ops", () => {
    const body = base([{ role: "assistant", content: "4" }]);
    expect(repairTrailingAssistant(body, { modelId: "sensenova-token-plan/deepseek-flash" })).toBe(false);
    expect(body.messages.at(-1).role).toBe("assistant");
    expect(repairTrailingAssistant(body, { modelId: MODEL, enabled: false })).toBe(false);
    expect(body.messages.at(-1).role).toBe("assistant");
  });

  test("empty messages and malformed input are no-ops", () => {
    expect(repairTrailingAssistant({}, { modelId: MODEL })).toBe(false);
    expect(repairTrailingAssistant({ messages: [] }, { modelId: MODEL })).toBe(false);
    expect(repairTrailingAssistant({ messages: [null] }, { modelId: MODEL })).toBe(false);
  });

  test("revert-fix: disabling repair keeps the empty-reply shape", () => {
    const body = base([{ role: "assistant", content: "4" }]);
    expect(repairTrailingAssistant(body, { modelId: MODEL, enabled: false })).toBe(false);
    expect(body.messages.at(-1).role).toBe("assistant");
    expect(repairTrailingAssistant(body, { modelId: MODEL, enabled: true })).toBe(true);
    expect(body.messages.at(-1).role).toBe("user");
  });
});
