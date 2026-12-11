import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startFeesService } from "../src/service.js";

const playwrightPath = process.env.MODEL_PRICING_PLAYWRIGHT;
const browserEngine = process.env.MODEL_PRICING_BROWSER || "chromium";
const executablePath = process.env.MODEL_PRICING_BROWSER_PATH;

async function withPage(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-change-browser-"));
  const rows = Array.from({ length: 5 }, (_, channel) => ({
    channelId: `c${channel}`,
    channelName: `Channel ${channel}`,
    models: Array.from({ length: 40 }, (_, model) => ({ id: `model-c${channel}-${String(model).padStart(2, "0")}` })),
  }));
  const catalog = rows.map((row) => ({ id: row.channelId, name: row.channelName, signedIn: true, models: [{ id: "m1", rate: 1 }] }));
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify(catalog));
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify({ providers: catalog.map((row) => ({ id: row.id, models: ["m1"] })), groups: [] }));
  const service = await startFeesService({ port: 0, magpieDir: dir, hiddenFile: path.join(dir, "hidden.json"), gateway: false, intervalMs: 10000 });
  let browser;
  try {
    const playwright = await import(playwrightPath || "playwright");
    browser = await playwright[browserEngine].launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/data", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.changes = { added: rows, addedCount: 200, addedChannels: 5, removed: [], removedCount: 0, removedChannels: 0, baselineReady: true };
      await route.fulfill({ response, body: JSON.stringify(body) });
    });
    await page.goto(`http://127.0.0.1:${service.port}/`, { waitUntil: "networkidle" });
    await run(page, errors);
  } finally {
    await browser?.close();
    await service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const visiblePills = (page, channel) => page.locator(`[data-change-channel="${channel}"] .model-pill:visible`);

test("change previews, expansion and search work in a real browser", { skip: !playwrightPath ? "set MODEL_PRICING_PLAYWRIGHT to run browser regression" : false, timeout: 30000 }, async () => {
  await withPage(async (page, errors) => {
    assert.equal(await visiblePills(page, "c0").count(), 5);
    assert.equal(await visiblePills(page, "c2").count(), 5);
    await page.locator('[data-change-channel="c2"] summary').click();
    assert.equal(await visiblePills(page, "c2").count(), 0);
    await page.locator("#addedSearch").fill("model-c2");
    assert.equal(await visiblePills(page, "c2").count(), 20, "search still opens a manually closed match");
    await page.locator("#addedSearch").fill("");
    assert.equal(await visiblePills(page, "c2").count(), 0, "manual close survives later renders");
    await page.locator('[data-action="toggle-changes"][data-kind="added"]').click();
    assert.equal(await visiblePills(page, "c2").count(), 5, "expand-all still shows a manually closed preview");
    await page.locator('[data-action="toggle-changes"][data-kind="added"]').click();
    assert.equal(await visiblePills(page, "c2").count(), 0, "expand-all does not erase manual close state");
    await page.locator('[data-action="toggle-change-models"][data-channel="c0"]').click();
    assert.equal(await visiblePills(page, "c0").count(), 40);
    assert.equal(await page.locator('[data-action="toggle-change-models"][data-channel="c0"]').isVisible(), true, "collapse button stays reachable");
    await page.locator('[data-action="toggle-change-models"][data-channel="c0"]').click();
    assert.equal(await visiblePills(page, "c0").count(), 5);
    assert.equal(await page.locator('[data-action="toggle-change-models"][data-channel="c0"]').evaluate((node) => node === document.activeElement), true, "collapse keeps focus");
    await page.locator('[data-action="toggle-change-models"][data-channel="c0"]').click();
    assert.equal(await visiblePills(page, "c0").count(), 40);
    await page.locator("#addedSearch").fill("model-c1");
    assert.equal(await visiblePills(page, "c1").count(), 20);
    assert.equal(await page.locator('[data-change-channel="c1"]').getAttribute("open"), "");
    await page.locator('[data-action="toggle-change-models"][data-channel="c1"]').click();
    assert.equal(await visiblePills(page, "c1").count(), 40);
    assert.deepEqual(errors, []);
  });
});

test("closing channels in expanded or search views survives refresh", { skip: !playwrightPath ? "set MODEL_PRICING_PLAYWRIGHT to run browser regression" : false, timeout: 30000 }, async () => {
  await withPage(async (page, errors) => {
    await page.locator('[data-action="toggle-changes"][data-kind="added"]').click();
    await page.locator('[data-change-channel="c4"] summary').click();
    await page.locator("#refreshBtn").click();
    await page.waitForFunction(() => !document.querySelector("#refreshBtn").disabled);
    assert.equal(await visiblePills(page, "c4").count(), 0, "expanded-view close survives refresh");
    await page.locator('[data-action="toggle-changes"][data-kind="added"]').click();
    await page.locator("#addedSearch").fill("model-c1");
    await page.locator('[data-change-channel="c1"] summary').click();
    await page.locator("#refreshBtn").click();
    await page.waitForFunction(() => !document.querySelector("#refreshBtn").disabled);
    assert.equal(await visiblePills(page, "c1").count(), 0, "search-view close survives refresh");
    await page.locator("#addedSearch").fill("");
    assert.equal(await visiblePills(page, "c1").count(), 5, "leaving search removes its view-local closure");
    await page.locator("#addedSearch").fill("model-c1");
    assert.equal(await visiblePills(page, "c1").count(), 20, "the same search again starts without its old closure");
    await page.locator("#addedSearch").fill("");
    await page.locator('[data-action="toggle-changes"][data-kind="added"]').click();
    assert.equal(await visiblePills(page, "c1").count(), 5, "a new expanded view starts without the old search closure");
    assert.deepEqual(errors, []);
  });
});

test("narrow layout does not cover change controls with the sidebar", { skip: !playwrightPath ? "set MODEL_PRICING_PLAYWRIGHT to run browser regression" : false, timeout: 30000 }, async () => {
  await withPage(async (page, errors) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const summary = page.locator('[data-change-channel="c0"] summary');
    await summary.scrollIntoViewIfNeeded();
    const reachable = await summary.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return node === hit || node.contains(hit);
    });
    assert.equal(reachable, true);
    await summary.click();
    assert.deepEqual(errors, []);
  });
});
