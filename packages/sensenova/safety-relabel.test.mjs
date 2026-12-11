import { describe, expect, test } from "bun:test";
import {
  isSafetyRefusalBody,
  relabelledResponse,
  safetyRelabelFetch,
} from "./lib/safety-relabel.mjs";

const SECURITY = JSON.stringify({
  error: { code: null, message: "SenseNova: Inappropriate input/output rejected for security reasons (HTTP 400)", param: null, type: "invalid_request_error" },
});
const RACCOON = JSON.stringify({
  error: { code: "100041", message: "商汤小浣熊: Inappropriate input/output rejected for security reasons", param: null, type: "invalid_request_error" },
});
const CHECK = JSON.stringify({ type: "content_check_error", code: "content_check_rejected", message: "The request contains sensitive content." });
const GENERIC = JSON.stringify({ error: { code: null, message: "SenseNova: inference request is invalid (HTTP 400)", type: "invalid_request_error" } });
const GO_SHAPE = JSON.stringify({ error: { message: "invalid request: json: cannot unmarshal object into Go struct field", type: "invalid_request_error" } });

function res(status, body) {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

describe("sensenova safety-refusal relabel", () => {
  test("detects the three refusal shapes and nothing else", () => {
    expect(isSafetyRefusalBody(400, SECURITY)).toBe(true);
    expect(isSafetyRefusalBody(400, RACCOON)).toBe(true);
    expect(isSafetyRefusalBody(400, CHECK)).toBe(true);
    expect(isSafetyRefusalBody(400, GENERIC)).toBe(false);
    expect(isSafetyRefusalBody(400, GO_SHAPE)).toBe(false);
    expect(isSafetyRefusalBody(200, SECURITY)).toBe(false);
    expect(isSafetyRefusalBody(429, SECURITY)).toBe(false);
    expect(isSafetyRefusalBody(400, "")).toBe(false);
  });

  test("relabel keeps the status, the vendor message and adds the content_filter class", async () => {
    const out = relabelledResponse(res(400, SECURITY), SECURITY);
    expect(out.status).toBe(400);
    const body = JSON.parse(await out.text());
    expect(body.error.type).toBe("content_filter");
    expect(body.error.code).toBe("content_filter");
    expect(body.error.upstream_message).toContain("Inappropriate input/output rejected for security reasons");
    expect(body.error.message).toContain("content filter");
    expect(body.error.message).toContain("upstream said");
  });

  test("relabel without a JSON body still relabels, without upstream_message", async () => {
    const out = relabelledResponse(res(400, "Inappropriate input/output rejected for security reasons"), "Inappropriate input/output rejected for security reasons");
    const body = JSON.parse(await out.text());
    expect(body.error.type).toBe("content_filter");
    expect(body.error.upstream_message).toBeUndefined();
  });

  test("wrapper passes through everything but a safety 400", async () => {
    const marker = new Response("untouched", { status: 200 });
    const next = async (input, init) => {
      const url = String(input);
      if (url.endsWith("safety")) return res(400, SECURITY);
      if (url.endsWith("generic")) return res(400, GENERIC);
      if (url.endsWith("ok")) return marker;
      return res(429, "busy");
    };
    const wrapped = safetyRelabelFetch(next);
    const ok = await wrapped("http://x/ok", {});
    expect(ok).toBe(marker);
    expect((await wrapped("http://x/busy", {})).status).toBe(429);
    const generic = await wrapped("http://x/generic", {});
    expect(generic.status).toBe(400);
    expect(await generic.text()).toBe(GENERIC);
    const safety = await wrapped("http://x/safety", {});
    expect(safety.status).toBe(400);
    const body = JSON.parse(await safety.text());
    expect(body.error.type).toBe("content_filter");
  });

  test("revert-fix: a wrapper that never relabels passes the vendor class through", async () => {
    // Neuter the real wrapper's relabel branch by hand (behaviour disabled,
    // symbols intact): call the same chain but stop before relabelling.
    const passthrough = async (input, init) => {
      const out = res(400, SECURITY);
      let text = "";
      try { text = await out.clone().text(); } catch { /* keep */ }
      if (!isSafetyRefusalBody(out.status, text)) return out;
      return out; // the relabel is skipped: this is the reverted behaviour
    };
    const out = await passthrough("http://x/safety", {});
    const body = JSON.parse(await out.text());
    // The vendor's own invalid_request_error class is exactly what this fix
    // exists to change; with the relabel disabled it survives.
    expect(body.error.type).toBe("invalid_request_error");
  });
});