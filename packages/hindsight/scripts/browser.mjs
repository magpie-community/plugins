import { createServer } from "node:http";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { createService } from "../page/service.mjs";
import { configuration } from "../lib/config.mjs";
import { hash } from "../lib/turns.mjs";

// Optional browser integration test. Playwright is a development tool only.
const { chromium } = createRequire(import.meta.url)("playwright");
const output = process.env.UI_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
const calls = [], errors = [];
let releaseDetail;
const agents = ["Claude Code", "Codex", "Cursor", "Gemini CLI", "Hermes", "OpenCode", "Antigravity CLI", "WorkBuddy", "DeepSeek Harness"];
const now = Date.now();
process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-private";
process.env.MAGPIE_HINDSIGHT_API_URL = "http://127.0.0.1:8888";
const initial = { agent_mode: "auto", capture: false, bank: "hermes", api_key_env: "MAGPIE_HINDSIGHT_API_KEY", gatewayTimeoutMs: 8000 };
const rows = [
  ["request", "seen", 17], ["recall", "hit", 9], ["recall", "empty", 3],
  ["recall", "reused", 5], ["injection", "applied", 14], ["recall", "budget", 1], ["recall", "cooldown", 1]
].map(([action, code, n]) => ({
  action, code, n, agent: "claude", bank: "hermes", last: now,
  ms: ["hit", "empty"].includes(code) ? n * 384 : 0, bytes: action === "injection" ? n * 418 : 0
}));
const series = rows.flatMap(row => Array.from({ length: row.n }, (_, i) => ({
  ...row, n: 1, hour: now - (i % 7) * 3600000
})));
let localChecks = 0, latestChecks = 0, lightChecks = 0;
const webIdle = { available: 9999, instance: "free-9999", online: false };
const webOwned = { port: 9999, managed: true, online: true, connected: true, instance: "12345678-1234-1234-1234-123456789abc.json" };
let webStatus = webIdle;
const commands = [];
const service = createService({
  manage: async ({ action, instance }) => {
    if (action === "web") { lightChecks++; return webStatus; }
    if (["start", "open", "stop"].includes(action)) {
      commands.push([action, instance]);
      if (instance !== webStatus.instance) return { error: "instance-changed" };
      webStatus = action === "stop" ? webIdle : webOwned;
      return { job: { action, running: true, startedAt: Date.now() } };
    }
    localChecks++;
    if (action === "latest") latestChecks++;
    return { ...webStatus, installed: "1.4.1", available: 9999, localApi: true, apiVersion: "1.3.3", apiRunning: "1.4.1",
      apiLocked: true, maintenanceCommand: "& 'node.exe' 'C:\\Example\\page\\local.mjs' maintain",
      ...(latestChecks ? { latest: { api: "1.4.1", web: "1.4.1" }, latestCheckedAt: Date.now() } : {}) };
  },
  readInventory: async () => ({
    agents: agents.map((name, i) => ({
      id: ["claude", "codex", "cursor", "gemini", "hermes", "opencode", "agy", "workbuddy", "dsh"][i],
      name, installed: true, connected: i !== 4, mcp: i === 1 || i === 6,
      native: { recall: i === 1 || i === 4 ? "active" : i === 7 ? "unknown" : "inactive", capture: "inactive", evidence: i === 7 ? "unknown" : "wired" }
    })), native: {}, checkedAt: now
  }),
  stats: { summary: async () => ({ rows, series, source: "local", runtime: { revision: hash(configuration(initial)).slice(0, 12), last: now }, recent: [] }), poll: async () => {} },
  fetcher: async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/health")) return Response.json({ status: "healthy", database: "connected" });
    if (url.endsWith("/health/llm")) return Response.json({ bank_id: "hermes", operations: [{ operation: "retain", status: "auth_failed" }] });
    if (url.endsWith("/version")) return Response.json({ api_version: "1.4.1" });
    if (url.includes("/banks?")) return Response.json({ banks: [{ bank_id: "hermes" }, { bank_id: "demo" }], total: 2 });
    if (url.endsWith("/stats")) return Response.json({ bank_id: "hermes", total_documents: 572, total_nodes: 12107, pending_operations: 0, failed_operations: 3 });
    if (url.includes("/sessions?")) return Response.json({ items: [{session_id: "sample", turn_count: 3, message_count: 6}], total: 1 });
    if (url.includes("/sessions/activity?")) return Response.json({ turns: [{at:new Date().toISOString(), count:4}], thoughts:[], bucket_minutes:60 });
    if (url.includes("/memories/list?")) return Response.json({
      items: [{ id: "slow", text: "稍后返回的记忆" }, { id: "fast", text: "当前选择的记忆" }], total: 2
    });
    if (url.endsWith("/memories/slow")) return new Promise(resolve => {
      releaseDetail = () => resolve(Response.json({ id: "slow", text: "older detail" }));
    });
    if (url.endsWith("/memories/fast")) return Response.json({ id: "fast", text: "current detail" });
    if (url.includes("/reflect")) return Response.json({text:"sample answer"});
    return Response.json({});
  }
});
service.options(initial);
let base, port, writes = 0;
const server = createServer(async (req, res) => {
  if (req.url.startsWith("/fixture")) {
    res.setHeader("content-type","text/html");
    res.end(`<style>body{margin:0}iframe{width:100%;height:100vh;border:none}</style>
      <script>
      let settings = ${JSON.stringify(initial)};
      window.onmessage=async ({source,data})=>{
        if(data.magpie!==1)return;
        let result={};
        if(data.method==="options.set"){
          settings=data.params.options;
          await fetch("/save-fixture",{method:"POST",body:JSON.stringify(settings)});
        }
        if(data.method.startsWith("options."))result=settings;
        if(data.method==="hello")result={dark:location.search.includes("dark"),visible:true};
        source.postMessage({magpie:1,id:data.id,result},"*");
      }</script><iframe sandbox="allow-scripts" src="/workbench"></iframe>`);
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.url === "/save-fixture") {
    const options = JSON.parse(Buffer.concat(chunks));
    assert.equal(Object.hasOwn(options, "api_key"), false);
    assert.equal(options.api_key_env, initial.api_key_env);
    assert.equal(options.max_replay_blocks, 4);
    assert.doesNotMatch(JSON.stringify(options), /fixture-private/);
    assert.equal(options.capture, true);
    writes++;
    service.options(options);
    res.end("ok");
    return;
  }
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const response = await service.handle(new Request(base + req.url, { method: req.method, headers: req.headers, body }), { port });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
port = server.address().port;
base = "http://127.0.0.1:" + port;
let browser, occupied;
try {
  browser = await chromium.launch({headless:true});
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error" && !msg.text().includes("404")) errors.push(msg.text()); });
  page.on("request", req => {
    if (req.url().includes("/api/") && req.postData()?.includes("fixture-private")) errors.push("saved key returned by draft");
  });
  const frame = page.frameLocator("iframe");
  const field = id => frame.locator("#" + id);
  const panel = id => frame.locator('[data-panel="' + id + '"]').click();
  for (const [width, height, theme] of [[1152,900,"dark"], [1000,900,"light"], [700,920,"dark"], [360,780,"light"]]) {
    await page.setViewportSize({width,height});
    const before = localChecks, previous = lightChecks;
    webStatus = width === 1152 || width === 700 ? webOwned : webIdle;
    await page.goto(base + "/fixture?" + theme);
    await field("api-state").getByText("API 已连接", {exact: true}).waitFor();
    await field("web-toggle").waitFor();
    assert.equal(lightChecks - previous, 1);
    assert.equal(await field("web-toggle").textContent(), webStatus.managed ? "停止 Web" : "启动 Web");
    await frame.locator(".agent").first().waitFor();
    assert.equal(await frame.locator('.agent[data-conflict="false"] .owner').first().textContent(), "网关召回 · 写入已关闭");
    for (const name of ["agents","connection","service","memories","activity"]) {
      if (name === "service") assert.equal(localChecks, before, "local inspection outside Service panel");
      await panel(name);
      if (name === "service") {
        await field("versions").getByText(/已安装 API 1\.3\.3/).waitFor();
        assert.match(await field("versions").textContent(), /运行中 API 1\.4\.1/);
        assert.ok(await field("copy-maint").isHidden());
      }
      await frame.locator('[data-panel="' + name + '"][aria-current="page"]').waitFor();
      assert.ok(await field("web-panel").isVisible());
      if (name === "activity") {
        await frame.locator(".trend-bar-hit").first().waitFor();
        const metric = regexp => field("activity-totals").locator("article").filter({ hasText: regexp }).locator("p").textContent();
        assert.equal(await metric(/写入失败/), "0");
        assert.equal(await metric(/召回受限或取消/), "2");
      }
      const excess = await frame.locator("body").evaluate(el => el.scrollWidth - el.clientWidth);
      assert.ok(excess <= 1, name + " overflowing by " + excess + " at " + width);
      if (output) await page.screenshot({path: output + "/" + name + "-" + width + ".png"});
    }
    await panel("agents");
    const first = frame.locator(".agent summary").first();
    await first.focus();
    await first.press("Enter");
    assert.equal(await first.evaluate(el => el.matches(":focus-visible")), true);
    await frame.locator(".agent select").first().selectOption("off");
    await frame.locator(".agent[open] .owner").filter({hasText:"关闭网关"}).waitFor();
    assert.equal(await frame.locator(".agent").first().evaluate(el => el.open), true);
    assert.equal(await field("recall-state").textContent(), "9 / 12（75%）");
    if (output) await page.screenshot({path:output + "/expanded-" + width + ".png"});
    await field("discard").click();
    await frame.getByText("草稿已放弃。").waitFor();
  }
  const seeWeb = async (status, title) => {
    webStatus = status;
    await field("web-refresh").click();
    await field("web-state").getByText(title, { exact: true }).waitFor();
  };
  await field("manage-banks").click();
  assert.ok(await field("bank").evaluate(el => el.matches(":focus")));
  await panel("agents");
  await field("web-toggle").click();
  await field("web-state").getByText("运行中").waitFor();
  await field("web-open").click();
  await field("local-progress").waitFor({ state: "hidden" });
  await field("web-toggle").click();
  await field("web-state").getByText("未运行").waitFor();
  assert.deepEqual(commands, [["start", webIdle.instance], ["open", webOwned.instance], ["stop", webOwned.instance]]);
  await seeWeb({ ...webOwned, managed: false, instance: "external-9999" }, "由其他程序管理");
  assert.ok(await field("web-toggle").isHidden());
  assert.ok(await field("web-open").isVisible());
  await seeWeb({ ...webOwned, online: false }, "网页暂未就绪");
  assert.ok(await field("web-open").isHidden());
  assert.equal(await field("web-toggle").textContent(), "停止 Web");
  await seeWeb({ ...webIdle, uncertain: true }, "端口待确认");
  assert.equal(await field("web-toggle").textContent(), "在 9999 启动");
  await seeWeb({ ...webOwned, connected: false, job: { action: "start", error: "web-pending", finishedAt: Date.now() } }, "运行中");
  assert.ok(await field("local-result").isHidden());
  assert.match(await field("web-detail").textContent(), /未连上 API/);
  await seeWeb({ error: "not-local" }, "请在部署端管理");
  assert.ok(await field("web-toggle").isHidden() && await field("web-open").isHidden());
  await seeWeb({ ...webIdle, interrupted: true, job: { action: "resume", running: true, startedAt: Date.now() } },
    "正在检查上次运行");
  assert.ok(await field("web-toggle").isDisabled());
  await seeWeb({ ...webIdle, interrupted: true }, "上次运行已中断");
  await seeWeb(webIdle, "未运行");
  await panel("memories");
  // A late response from a closed dialog must not change what the next one copies.
  await field("memory-dialog").evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.copiedDetail = text; } }
  }));
  const details = frame.getByText("展开全文", { exact: true });
  const slowRequest = page.waitForRequest(req => req.postData()?.includes('"id":"slow"'));
  await details.first().click();
  const slow = await slowRequest;
  await field("memory-dialog-close").click();
  await details.nth(1).click();
  await field("memory-dialog-text").getByText("current detail").waitFor();
  releaseDetail();
  await (await slow.response()).finished();
  await field("memory-dialog-copy").click();
  assert.equal(await field("memory-dialog").evaluate(() => window.copiedDetail), "current detail");
  assert.equal(await field("memory-dialog-text").textContent(), "current detail");
  await field("memory-dialog-close").click();
  await field("mem-mode").selectOption("sessions");
  await frame.getByText("查看近 7 天活动").click();
  await frame.getByText(/4 个用户轮次/).waitFor();
  await field("mem-mode").selectOption("reflect");
  await field("mem-query").fill("sample");
  await field("mem-budget").selectOption("mid");
  await field("mem-refresh").click();
  assert.equal(calls.filter(c=>c.url.includes("/reflect") || c.url.endsWith("/health/llm")).length,0);
  await panel("service");
  assert.equal(latestChecks, 0);
  await field("check-updates").click();
  await field("local-hint").waitFor();
  assert.equal(latestChecks, 1);
  await field("update").click();
  assert.ok(await field("confirm-update").isDisabled());
  await field("cancel-update").click();
  await field("test-models").click();
  await field("confirm-models").click();
  await frame.getByText(/模型授权失败/).waitFor();
  await panel("connection");
  assert.equal(await field("api_key").count(), 0);
  assert.equal(await field("auth-mode").inputValue(), "env");
  await field("hindsight_api").fill("http://127.0.0.1:9000");
  await field("read-banks").click();
  await frame.getByText(/配置无效/).first().waitFor();
  assert.equal(calls.filter(c=>c.url.includes(":9000")).length,0);
  await field("auth-mode").selectOption("none");
  await field("read-banks").click();
  await frame.getByText(/可选择 2/).waitFor();
  assert.equal(calls.find(c=>c.url.includes(":9000"))?.init.headers.Authorization, undefined);
  await field("discard").click();
  await frame.getByText("草稿已放弃。").waitFor();
  assert.equal(await field("auth-mode").inputValue(), "env");
  assert.equal(await field("bank-options").locator("option").count(), 2);
  await field("max_replay_blocks").fill("4");
  await panel("agents");
  await field("capture").check();
  await field("save").click();
  await frame.getByText("已保存。等待网关确认新配置。").waitFor();
  assert.equal(writes, 1);
  // A different process owns the requested port. Even a generic 204 is not
  // proof that the intended service has applied this revision.
  let probes = 0;
  occupied = createServer((req, res) => {
    probes++;
    if (req.method !== "GET" || !req.url.startsWith("/ready?revision=") || req.headers["x-hindsight-token"])
      errors.push("unexpected request to occupied port");
    res.writeHead(204, { "Access-Control-Allow-Origin": "null" });
    res.end();
  });
  await new Promise(resolve => occupied.listen(0, "127.0.0.1", resolve));
  await panel("connection");
  await field("port").fill(String(occupied.address().port));
  await field("save").click();
  await frame.getByText(/端口可能被其他服务占用/).waitFor({ timeout: 44000 });
  assert.ok(probes > 0 && probes < 50);
  assert.ok(await field("reconnect").isVisible());
  assert.ok(await field("save").isDisabled());
  assert.equal(writes, 2);
  assert.deepEqual(errors, []);
  console.log("Browser OK: 4 sizes x 5 panels, keyboard, detail race, sandbox save, occupied port, model confirmation, sessions, scoped credentials.");
} finally {
  if (errors.length) console.error(errors.slice(0,5));
  await browser?.close();
  occupied?.close();
  server.close();
}
