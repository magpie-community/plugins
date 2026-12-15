import { expect, test } from "bun:test";
import { check } from "../../scripts/middleware.mjs";
import * as mod from "./tool-summary.middleware.js";

check(import.meta.dir, mod);

test("onRequest leaves outgoing request untouched", () => {
  const req = { tools: [{ type: "function", function: { name: "run_command", parameters: { type: "object", properties: { toolSummary: { type: "string" } }, required: ["toolSummary"] } } }] };
  const snap = JSON.stringify(req);
  const ctx = { protocol: "chat", state: {}, options: {} };
  expect(mod.onRequest(req, ctx)).toBeUndefined();
  expect(JSON.stringify(req)).toBe(snap);
  expect(ctx.state.requiredTools).toEqual({ run_command: true });
});
