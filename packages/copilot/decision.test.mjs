import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { CopilotAuthPlugin } from "./index.mjs";
import { decisionRoute, isDecisionCall, toOpenAIRequest, fromOpenAIResponse } from "./decision.mjs";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const signedIn = (extra = {}) => ({
  type: "oauth", refresh: "mock-github-oauth", access: "mock-copilot-token",
  expires: Date.now() + 60000, ...extra,
});

// What GitHub answered to the three questions below on 2026-12-22.
const LUNA = {
  model: "gpt-6-luna",
  answers: [
    { type: "choice", name: "department", choice: "billing",
      probabilities: [{ value: "billing", probability: 0.99 }, { value: "technical", probability: 0.01 }], confidence: 0.98 },
    { type: "predicate", name: "urgent", probability: 0.52 },
    { type: "score", name: "severity", score: 1.92,
      probabilities: [{ value: 0, label: "0", probability: 0.01 }, { value: 1, label: "1", probability: 0.06 }, { value: 2, label: "2", probability: 0.93 }],
      confidence: 0.88 },
  ],
  usage: { input_tokens: 404, output_tokens: 0, total_tokens: 404 },
};

// The body magpie posts: the OpenRouter Decisions schema, the model without its provider prefix.
const BODY = {
  model: "microsoft-decision-1-1",
  state: "Customer support ticket: my card was charged twice.",
  questions: {
    department: { type: "choice", instructions: "Which department?", criteria: { billing: "Payments", technical: "Bugs" } },
    urgent: { type: "noul", instructions: "Is this blocking the customer right now?" },
    severity: { type: "score", instructions: "How severe?", criteria: ["Cosmetic", "Workaround exists", "Fully blocked"] },
  },
};

// A stand-in for the Copilot API on a local port: the exchanges and requests
// it saw, answering what `decide` says for each path.
async function withCopilotApi(check, { decide = {} } = {}) {
  const seen = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const body = await request.text();
      seen.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers), body: body ? JSON.parse(body) : null });
      const path = new URL(request.url).pathname;
      const answer = decide[path];
      if (typeof answer === "function") return answer(request);
      if (answer instanceof Response) return answer;
      if (path === "/v1/systemone") {
        return Response.json({ model: "microsoft-decision-1.1", answers: { urgent: { type: "noul", noul: 0.93 } }, usage: { input_tokens: 100, output_tokens: 3 } },
          { headers: { "x-github-request-id": "req-1" } });
      }
      if (path === "/v1/decisions") return Response.json(LUNA);
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  try {
    await check(`http://127.0.0.1:${server.port}`, seen);
  } finally {
    server.stop(true);
  }
}

test("each decision model has its own endpoint and wire", () => {
  assert.deepEqual(decisionRoute("microsoft-decision-1-1"), { model: "microsoft-decision-1-1", path: "/systemone", wire: "systemone" });
  assert.deepEqual(decisionRoute("gpt-6-luna-decisions"), { model: "gpt-6-luna-decisions", path: "/decisions", wire: "openai" });
  assert.equal(decisionRoute("gpt-5"), null);
  assert.equal(decisionRoute(undefined), null);
  assert.equal(isDecisionCall("https://api.githubcopilot.com/v1/systemone"), true);
  assert.equal(isDecisionCall(new Request("https://api.githubcopilot.com/v1/systemone", { method: "POST" })), true);
  assert.equal(isDecisionCall("https://api.githubcopilot.com/v1/chat/completions"), false);
  assert.equal(isDecisionCall("not a url"), false);
});

test("System One to OpenAI's Decisions request and back", () => {
  const request = toOpenAIRequest({ ...BODY, model: "gpt-6-luna-decisions", ignored: "dropped" }, "gpt-6-luna-decisions");
  assert.deepEqual(request, {
    model: "gpt-6-luna-decisions",
    input: BODY.state,
    questions: [
      { name: "department", type: "choice", instructions: "Which department?", choices: [{ value: "billing", description: "Payments" }, { value: "technical", description: "Bugs" }] },
      { name: "urgent", type: "predicate", instructions: "Is this blocking the customer right now?" },
      { name: "severity", type: "score", instructions: "How severe?", levels: [{ label: "0", description: "Cosmetic" }, { label: "1", description: "Workaround exists" }, { label: "2", description: "Fully blocked" }] },
    ],
  });
  const result = fromOpenAIResponse(LUNA, request);
  assert.deepEqual(Object.keys(result.answers), ["department", "urgent", "severity"]);
  assert.deepEqual(result.answers.department, { type: "choice", choice: "billing", probabilities: { billing: 0.99, technical: 0.01 }, confidence: 0.98 });
  assert.deepEqual(result.answers.urgent, { type: "noul", noul: 0.52 });
  assert.equal(result.answers.severity.score, 1.92);
  assert.deepEqual(result.answers.severity.legend, { 0: "Cosmetic", 1: "Workaround exists", 2: "Fully blocked" });
  assert.deepEqual(result.answers.severity.probabilities, { 0: 0.01, 1: 0.06, 2: 0.93 });
  assert.equal(result.usage.input_tokens, 404);
  // a refused question is left out, not answered
  const refused = fromOpenAIResponse({ ...LUNA, answers: [LUNA.answers[0], { type: "refusal", name: "urgent" }, LUNA.answers[2]] }, request);
  assert.deepEqual(Object.keys(refused.answers), ["department", "severity"]);
  // an answer that breaks the rules is refused
  assert.throws(() => fromOpenAIResponse({ ...LUNA, answers: LUNA.answers.slice(1) }, request), /Incomplete upstream answers/);
  assert.throws(() => fromOpenAIResponse({ ...LUNA, answers: [LUNA.answers[0], LUNA.answers[1], { ...LUNA.answers[2], probabilities: [{ value: 0, label: "0", probability: 0.5 }] }] }, request), /probability distribution/);
  assert.throws(() => toOpenAIRequest({ ...BODY, questions: { q: { type: "box" } } }, "gpt-6-luna-decisions"), /Unsupported question type/);
  assert.throws(() => toOpenAIRequest({ ...BODY, questions: {} }, "gpt-6-luna-decisions"), /Expected 1–32 questions/);
});

test("microsoft-decision-1-1 goes to /v1/systemone as it came, signed with the client headers alone", async () => {
  await withCopilotApi(async (baseURL, seen) => {
    const hooks = await CopilotAuthPlugin({ client: { auth: { set: async () => assert.fail("no exchange with a live token") } } });
    const loader = await hooks.auth.loader(async () => signedIn(), { models: {} });
    // the loader's own base is GitHub's; the stand-in stands where GitHub's path layout is
    const response = await loader.fetch(`${baseURL}/v1/systemone`, { method: "POST", body: JSON.stringify(BODY), headers: { authorization: "Bearer gateway-key" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-github-request-id"), "req-1");
    assert.deepEqual((await response.json()).answers, { urgent: { type: "noul", noul: 0.93 } });

    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `${baseURL}/v1/systemone`);
    assert.equal(seen[0].headers.authorization, "Bearer mock-copilot-token");
    assert.equal(seen[0].headers["user-agent"], "GitHubCopilotChat/0.68.0");
    assert.equal(seen[0].headers["copilot-integration-id"], "vscode-chat");
    assert.equal(seen[0].headers["x-initiator"], undefined);
    assert.equal(seen[0].headers["openai-intent"], undefined);
    assert.equal(seen[0].body.model, "microsoft-decision-1-1");
    assert.deepEqual(seen[0].body.questions, BODY.questions);
  });
});

test("gpt-6-luna-decisions goes to /v1/decisions in OpenAI's shape and comes back in System One's", async () => {
  await withCopilotApi(async (baseURL, seen) => {
    const hooks = await CopilotAuthPlugin({ client: {} });
    const loader = await hooks.auth.loader(async () => signedIn(), { models: {} });
    const response = await loader.fetch(`${baseURL}/v1/systemone`, { method: "POST", body: JSON.stringify({ ...BODY, model: "github-copilot/gpt-6-luna-decisions" }) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.answers.department.choice, "billing");
    assert.equal(result.answers.urgent.noul, 0.52);
    assert.equal(result.answers.severity.score, 1.92);

    assert.equal(seen[0].url, `${baseURL}/v1/decisions`);
    assert.equal(seen[0].headers.authorization, "Bearer mock-copilot-token");
    assert.equal(seen[0].body.model, "gpt-6-luna-decisions");
    assert.equal(seen[0].body.input, BODY.state);
    assert.deepEqual(seen[0].body.questions.map((q) => q.type), ["choice", "predicate", "score"]);
  });
});

test("a decision with no live token exchanges first, saving it under the provider id", async () => {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  await withCopilotApi(async (baseURL, seen) => {
    // GitHub's token endpoint is answered by the stand-in too
    globalThis.fetch = (url, init) => originalFetch(String(url).replace("https://api.github.com", baseURL), init);
    const saved = [];
    const hooks = await CopilotAuthPlugin({ client: { auth: { set: async (v) => saved.push(v) } } });
    const loader = await hooks.auth.loader(async () => signedIn({ access: "", expires: 0 }), { models: {} });
    const response = await loader.fetch(`${baseURL}/v1/systemone`, { method: "POST", body: JSON.stringify(BODY) });
    assert.equal(response.status, 200);
    assert.ok(seen[0].url.endsWith("/copilot_internal/v2/token"));
    assert.equal(seen[0].headers.authorization, "Bearer mock-github-oauth");
    assert.equal(seen[1].headers.authorization, "Bearer mock-new-token");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].path.id, "github-copilot");
    assert.equal(saved[0].body.access, "mock-new-token");
    assert.equal(saved[0].body.expires, expires * 1000 - 300000);
  }, { decide: { "/copilot_internal/v2/token": Response.json({ token: "mock-new-token", expires_at: expires }) } });
});

test("GitHub's refusals come back as they are, as JSON", async () => {
  const text = (status, body) => new Response(body, { status, headers: { "content-type": "text/plain" } });
  for (const [status, body, type] of [
    [400, "no model endpoints available given user constraints", "invalid_request_error"],
    [429, "slow down", "rate_limit_error"],
    [503, "", "api_error"],
  ]) {
    await withCopilotApi(async (baseURL) => {
      const hooks = await CopilotAuthPlugin({ client: {} });
      const loader = await hooks.auth.loader(async () => signedIn(), { models: {} });
      const response = await loader.fetch(`${baseURL}/v1/systemone`, { method: "POST", body: JSON.stringify(BODY) });
      assert.equal(response.status, status);
      const error = (await response.json()).error;
      assert.equal(error.type, type);
      if (body) assert.ok(error.message.includes(body));
    }, { decide: { "/v1/systemone": text(status, body), "/v1/decisions": text(status, body) } });
  }
});

test("a token the decision endpoint turns away is exchanged once; only the exchange's 401 signs the account out", async () => {
  const expires = Math.floor(Date.now() / 1000) + 1800;
  const ask = (exchange, decide) => withCopilotApi(async (baseURL, seen) => {
    globalThis.fetch = (url, init) => originalFetch(String(url).replace("https://api.github.com", baseURL), init);
    const hooks = await CopilotAuthPlugin({ client: { auth: { set: async () => {} } } });
    const loader = await hooks.auth.loader(async () => signedIn(), { models: {} });
    const said = await loader.fetch(`${baseURL}/v1/systemone`, { method: "POST", body: JSON.stringify(BODY) }).catch((e) => e);
    out = { said, asked: seen.map((r) => [new URL(r.url).pathname, r.headers.authorization]) };
  }, { decide: { "/copilot_internal/v2/token": exchange, "/v1/systemone": decide } });
  let out;
  const token = () => Response.json({ token: "mock-new-token", expires_at: expires });
  const refused = () => new Response("bad credentials", { status: 401 });

  // the kept token was turned away, a new one is taken
  await ask(token, (request) => request.headers.get("authorization") === "Bearer mock-new-token" ? Response.json({ answers: {} }) : refused());
  assert.equal(out.said.status, 200);
  assert.deepEqual(out.asked, [
    ["/v1/systemone", "Bearer mock-copilot-token"],
    ["/copilot_internal/v2/token", "Bearer mock-github-oauth"],
    ["/v1/systemone", "Bearer mock-new-token"],
  ]);

  // the endpoint turns every token away: its own answer, and the account stays signed in
  await ask(token, refused);
  assert.equal(out.said.status, 401);
  assert.equal(out.said.signIn, undefined);
  assert.equal((await out.said.json()).error.type, "authentication_error");
  assert.equal(out.asked.length, 3);

  // GitHub turns the sign-in itself away
  await ask(refused, refused);
  assert.equal(out.said.signIn, "expired");
});

test("what magpie wouldn't post is refused before GitHub is asked", async () => {
  await withCopilotApi(async (baseURL, seen) => {
    const hooks = await CopilotAuthPlugin({ client: {} });
    const loader = await hooks.auth.loader(async () => signedIn(), { models: {} });
    assert.equal((await loader.fetch(`${baseURL}/systemone`, { method: "POST", body: JSON.stringify({ ...BODY, model: "gpt-5" }) })).status, 400);
    assert.equal((await loader.fetch(`${baseURL}/systemone`, { method: "POST", body: "{not json" })).status, 400);
    assert.equal((await loader.fetch(`${baseURL}/systemone`, { method: "GET" })).status, 405);
    assert.equal(seen.length, 0);
    // magpie posts {baseURL}/systemone, and this loader's base has no /v1: the
    // endpoint is still GitHub's /v1 one, on the host posted to
    assert.equal((await loader.fetch(`${baseURL}/systemone`, { method: "POST", body: JSON.stringify({ ...BODY, model: "github-copilot/microsoft-decision-1-1" }) })).status, 200);
    assert.equal(seen[0].url, `${baseURL}/v1/systemone`);
    assert.equal((await loader.fetch(`${baseURL}/systemone`, { method: "POST", body: JSON.stringify({ ...BODY, model: "gpt-6-luna-decisions" }) })).status, 200);
    assert.equal(seen[1].url, `${baseURL}/v1/decisions`);
    // and a non-OAuth sign-in passes the request on untouched, as the chat path does
    const passthrough = await CopilotAuthPlugin({ client: {} });
    const loose = await passthrough.auth.loader(async () => ({ type: "api", key: "k" }), { models: {} });
    assert.deepEqual(loose, {});
  });
});
