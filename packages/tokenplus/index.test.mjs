import assert from "node:assert/strict";
import { test } from "node:test";
import { TokenPlusPlugin } from "./index.mjs";
import { balanceSignIn } from "./balance.mjs";

const auth = { type: "api", key: " sk-example-project-key " };
const api = "https://api.tokenplus.cn/v1";

function model(id, extra = {}) {
  return { id, name: `Name of ${id}`, ...extra };
}

test("以 Magpie 的订阅插件接口注册，无密钥时不请求网络", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected fetch"));
  const plugin = await TokenPlusPlugin();
  const config = {};
  await plugin.config(config);
  assert.equal(config.provider.tokenplus.name, "TokenPlus");
  assert.equal(config.provider.tokenplus.api, api);
  assert.equal(plugin.auth.provider, "tokenplus");
  assert.equal(plugin.auth.methods.length, 1);
  assert.equal(plugin.auth.methods[0].type, "oauth");
  assert.deepEqual(plugin.auth.methods[0].prompts.map((prompt) => prompt.key), ["projectKey", "balance"]);
  assert.deepEqual(await plugin.auth.usage(async () => auth), { plan: "按量付费" });
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {});
  assert.deepEqual(await plugin.provider.models(config.provider.tokenplus), {});
  assert.equal(fetch.mock.callCount(), 0);
});

test("使用当前项目密钥分页，保留完整模型 ID 和已公布的能力", async (t) => {
  const signals = [];
  const ids = ["anthropic/claude-example", "deepseek/deepseek-example", "deepseek/deepseek-new"];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    signals.push(options.signal);
    assert.equal(url.origin + url.pathname, `${api}/models`);
    assert.equal(url.searchParams.get("output_modalities"), "text");
    assert.equal(options.headers.authorization, "Bearer sk-example-project-key");
    assert.equal(options.redirect, "error");
    if (signals.length === 1) {
      assert.equal(url.searchParams.get("offset"), "0");
      return Response.json({
        data: [model(ids[0], {
          context_length: 200_000,
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["tools", "reasoning_effort"],
        }), model(ids[1])],
        total_count: 4,
        links: { next: "https://unrelated.example/models?offset=2" },
      });
    }
    assert.equal(url.searchParams.get("offset"), "2");
    return Response.json({ data: [model(ids[1]), model(ids[2])], total_count: 4 });
  });
  const plugin = await TokenPlusPlugin();
  const models = await plugin.provider.models({}, { auth, signal: controller.signal });
  assert.deepEqual(Object.keys(models), ids);
  const first = models[ids[0]];
  assert.equal(first.api.id, ids[0]);
  assert.deepEqual(first.also, ["@ai-sdk/anthropic", "@ai-sdk/openai"]);
  assert.deepEqual(first.limit, { context: 200_000, output: 0 });
  assert.deepEqual(first.capabilities.input, { text: true, image: true });
  assert.equal(first.capabilities.toolcall, true);
  assert.equal(first.capabilities.reasoning, true);
  controller.abort();
  assert.ok(signals.every((signal) => signal.aborted));
});

test("区分密钥失效、账户限额、格式错误和合法空列表", async (t) => {
  const responses = [
    new Response(null, { status: 401 }),
    new Response(null, { status: 403 }),
    new Response("unexpected response"),
    Response.json({ data: [], total_count: 0 }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const plugin = await TokenPlusPlugin();
  const lists = () => plugin.provider.models({}, { auth });
  await assert.rejects(lists, { signIn: "expired", message: /401/ });
  await assert.rejects(lists, (error) => /403/.test(error.message) && error.signIn === undefined);
  await assert.rejects(lists, /无效 JSON/);
  assert.deepEqual(await lists(), {});
});

test("对话协议使用各自的鉴权头并透传请求体和 SSE 响应", async (t) => {
  const hooks = await TokenPlusPlugin();
  const { fetch: relay } = await hooks.auth.loader(async () => auth);
  const body = '{"model":"author/example","stream":true}';
  const event = 'data: {"sample":true}\n\n';
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    assert.equal(await new Response(options.body).text(), body);
    return new Response(event, { headers: { "content-type": "text/event-stream" } });
  });

  for (const path of ["chat/completions", "responses", "messages"]) {
    const request = new Request(`https://local-gateway.example/v1/${path}?beta=true&key=local`, {
      method: "POST",
      body,
      headers: {
        authorization: "Bearer local",
        "x-api-key": "local",
        "content-type": "application/json",
        "anthropic-beta": "test-beta",
        cookie: "local-session",
      },
    });
    const response = path === "messages" ? await relay(request) : await relay(request.url, {
      method: request.method, headers: request.headers, body,
    });
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.equal(await response.text(), event);
    const { url, options } = calls.at(-1);
    assert.equal(url.origin + url.pathname, `${api}/${path}`);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.get("cookie"), null);
    assert.equal(options.headers.get("content-type"), "application/json");
    if (path === "messages") {
      assert.equal(options.headers.get("authorization"), null);
      assert.equal(options.headers.get("x-api-key"), "sk-example-project-key");
      assert.equal(options.headers.get("anthropic-version"), "2023-06-01");
      assert.equal(options.headers.get("anthropic-beta"), "test-beta");
      assert.equal(url.search, "?beta=true");
    } else {
      assert.equal(options.headers.get("x-api-key"), null);
      assert.equal(options.headers.get("authorization"), "Bearer sk-example-project-key");
      assert.equal(url.search, "");
    }
  }
  assert.equal((await relay("https://local-gateway.example/v1/other", { method: "POST" })).status, 404);
  assert.equal(calls.length, 3);
});

test("可选网页登录只读取账户当前余额，对话继续使用项目密钥", async (t) => {
  const accountId = "f0000000-0000-4000-8000-000000000001";
  const portalCookie = "devsession=example";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(String(url));
    const headers = new Headers(options.headers);
    if (String(url).startsWith("https://www.tokenplus.cn/")) {
      assert.equal(headers.get("cookie"), portalCookie);
      assert.equal(headers.get("authorization"), null);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      if (String(url).endsWith("/fund")) {
        assert.equal(String(url), `https://www.tokenplus.cn/portal/api/v1/accounts/${accountId}/fund`);
        return Response.json({ data: { account_id: accountId, currency_code: "CNY", balance_amount: "-3.50", cash_balance_amount: "-3.50", available_fund_amount: "10.00" } });
      }
      assert.equal(String(url), `https://www.tokenplus.cn/portal/api/v1/accounts/${accountId}/vouchers?page=1&page_size=100`);
      return Response.json({ data: { total: 0, items: [] } });
    }
    assert.equal(String(url), `${api}/chat/completions`);
    assert.equal(headers.get("cookie"), null);
    assert.equal(headers.get("authorization"), `Bearer ${auth.key.trim()}`);
    return Response.json({ choices: [] });
  });

  const startup = new AbortController();
  const completion = new AbortController();
  let opened = false;
  const signIn = balanceSignIn(async ({ page, fundUrl, signal }) => {
    assert.equal(page, "https://www.tokenplus.cn/account/recharge");
    assert.equal(fundUrl("../../recharge"), null);
    assert.equal(signal, startup.signal);
    opened = true;
    return { async finish(signal) {
      assert.equal(signal, completion.signal);
      return { accountId, cookie: portalCookie };
    } };
  });
  const authorization = await signIn.authorize({ projectKey: auth.key, balance: "browser" }, { signal: startup.signal });
  assert.equal(opened, true);
  assert.equal(authorization.opened, true);
  assert.equal(authorization.method, "auto");
  assert.equal(calls.length, 0);
  startup.abort();
  const result = await authorization.callback(undefined, { signal: completion.signal });
  const saved = { ...result, type: "oauth" };
  const getAuth = async () => saved;
  const plugin = await TokenPlusPlugin();
  const quota = await plugin.auth.usage(getAuth);
  assert.deepEqual(quota, {
    plan: "按量付费",
    balance: "-¥3.50",
    windows: [{ name: "现金余额", display: "-¥3.50", aside: true }],
  });
  const { fetch: relay } = await plugin.auth.loader(getAuth);
  await relay(`${api}/chat/completions`, { method: "POST", body: "{}" });
  // 登录校验 1 次、余额与代金券 2 次、对话 1 次。
  assert.equal(calls.length, 4);
});

test("有效额度计入代金券，并以总额度显示剩余百分比", async (t) => {
  const accountId = "f0000000-0000-4000-8000-000000000002";
  const getAuth = async () => ({
    type: "oauth", access: "devsession=example", apiKey: auth.key, balanceAccountId: accountId,
  });
  const fund = (balance, cash) => Response.json({ data: {
    account_id: accountId, currency_code: "CNY",
    balance_amount: balance, cash_balance_amount: cash,
    recharge_summary: { total_amount: "100.00" },
  } });
  const vouchers = () => Response.json({ data: { total: 1, items: [{
    status: "active", face_amount: "15.00", remaining_amount: "15.00", redeemed_amount: "0.00",
  }] } });
  const responses = [fund("115.00", "100.00"), vouchers(), fund("65.00", "50.00"), vouchers()];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const plugin = await TokenPlusPlugin();

  const untouched = await plugin.auth.usage(getAuth);
  assert.equal(untouched.balance, "¥115.00");
  assert.equal(untouched.windows[0].name, "额度");
  assert.equal(untouched.windows[0].remaining, 100);
  assert.equal(untouched.windows[0].limit, 115);
  assert.match(untouched.windows[0].display, /¥115\.00 \/ ¥115\.00 · 剩余 100\.0%/);
  assert.equal(untouched.windows.at(-1).display, "¥15.00 / ¥15.00");

  const used = await plugin.auth.usage(getAuth);
  assert.equal(used.balance, "¥65.00");
  assert.equal(used.windows[0].remaining, 56.5);
  assert.match(used.windows[0].display, /剩余 56\.5%/);
});

test("浏览器启动失败时在 Magpie 确认打开之前返回错误", async () => {
  const signIn = balanceSignIn(async () => { throw new Error("无法打开浏览器窗口"); });
  await assert.rejects(signIn.authorize({ projectKey: auth.key, balance: "browser" }), /无法打开浏览器窗口/);
});

test("跳过余额时只保存项目 Key，不打开浏览器", async () => {
  const signIn = balanceSignIn(async () => { throw new Error("不应启动浏览器"); });
  assert.deepEqual(await signIn.authorize({ projectKey: auth.key, balance: "skip" }), {
    type: "success", key: auth.key.trim(),
  });
  assert.deepEqual(await signIn.authorize({ projectKey: auth.key }), {
    type: "success", key: auth.key.trim(),
  });
});

test("余额会话过期不影响项目密钥，零余额仍显示", async (t) => {
  const accountId = "f0000000-0000-4000-8000-000000000001";
  const responses = [
    new Response(null, { status: 401 }),
  ];
  let step = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const target = String(url);
    if (target.includes("/fund")) {
      step += 1;
      const first = responses.shift();
      if (first) return first;
      const id = step === 2 ? accountId : "different";
      return Response.json({ data: { account_id: id, currency_code: "CNY", balance_amount: "0.00", cash_balance_amount: "0.00" } });
    }
    assert.match(target, /\/vouchers\?page=1&page_size=100$/);
    return Response.json({ data: { total: 0, items: [] } });
  });
  const getAuth = async () => ({
    type: "oauth", access: "devsession=example", apiKey: auth.key, balanceAccountId: accountId,
  });
  const plugin = await TokenPlusPlugin();
  const expired = await plugin.auth.usage(getAuth);
  assert.equal(expired.signIn, "kept");
  assert.match(expired.error, /余额登录已过期/);
  assert.equal((await plugin.auth.loader(getAuth)).apiKey, auth.key.trim());
  assert.equal((await plugin.auth.usage(getAuth)).balance, "¥0.00");
  assert.match((await plugin.auth.usage(getAuth)).error, /响应格式不匹配/);
});
