// 对话图片预览（1.3.17）：用户消息里的图片可点击放大，按 Esc、点遮罩或点关闭按钮退出。
// 使用真实 Chromium 与 mock 本地服务，附件目录里放一张真实 PNG。
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
// @ts-expect-error mjs helper
import { findBrowser } from "../../scripts/browser-path.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const browserPath: string | null = findBrowser();

// 1x1 透明 PNG，用于验证附件能正常加载
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe.skipIf(!browserPath)("聊天图片预览（1.3.17）", () => {
  it("点击用户消息图片打开灯箱，Esc / 遮罩 / 关闭按钮均可退出", async () => {
    const xdg = mkdtempSync(join(tmpdir(), "ac-imgprev-xdg-"));
    const projDir = mkdtempSync(join(tmpdir(), "ac-imgprev-proj-"));
    const dataDir = join(xdg, "magpie", "agent-console");
    const projectId = "p_img1";
    const threadId = "t_img1";
    const threadDir = join(dataDir, "threads", threadId);
    const attDir = join(dataDir, "attachments");
    mkdirSync(threadDir, { recursive: true });
    mkdirSync(attDir, { recursive: true });
    const attId = "a_imgtest1";
    writeFileSync(join(attDir, `${attId}.png`), PNG_1X1);

    const now = Date.now();
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({
      v1Migrated: true,
      theme: "dark",
      lastProjectId: projectId,
      lastThreadId: threadId,
    }));
    writeFileSync(join(dataDir, "projects.json"), JSON.stringify([
      { id: projectId, name: "图片预览测试", path: projDir, createdAt: now },
    ]));

    let seq = 1;
    const events = [
      {
        seq: seq++, ts: now - 2000, threadId, turnId: "turn-1", type: "user_message", text: "看看这张图",
        attachments: [{ id: attId, name: "screenshot.png", mime: "image/png" }],
      },
      { seq: seq++, ts: now - 1500, threadId, turnId: "turn-1", type: "turn_started", model: "mock", mode: "default", effort: null },
      { seq: seq++, ts: now - 1000, threadId, turnId: "turn-1", type: "assistant_message", itemId: "a-1", text: "收到" },
      { seq: seq++, ts: now - 500, threadId, turnId: "turn-1", type: "turn_ended", status: "completed", durationMs: 500 },
    ];
    writeFileSync(join(threadDir, "timeline.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(join(threadDir, "meta.json"), JSON.stringify({
      id: threadId, projectId, title: "图片预览", titleAuto: false, provider: "mock", model: null,
      mode: "default", effort: null, providerSessionId: null, status: "idle", pinned: false, archived: false,
      createdAt: now - 60000, updatedAt: now, lastTurnStatus: "completed",
      usage: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, costUsd: 0 }, seq: seq - 1,
    }));

    const port = 35800 + Math.floor(Math.random() * 400);
    const daemon = spawn(process.execPath, [join(root, "daemon/dist/main.js"), "--port", String(port), "--data", xdg], {
      env: { ...process.env, AGENT_CONSOLE_MOCK: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const launchArgs = process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : [];
    const browser = await chromium.launch({ executablePath: browserPath!, headless: true, args: launchArgs });
    try {
      let token = "";
      const readyDeadline = Date.now() + 12000;
      while (Date.now() < readyDeadline) {
        try {
          const dj = JSON.parse(readFileSync(join(dataDir, "daemon.json"), "utf8"));
          if (dj.token) { token = dj.token; break; }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(token.length).toBeGreaterThan(0);

      const url = `http://127.0.0.1:${port}/?lang=zh#t=${encodeURIComponent(token)}`;
      const page = await browser.newPage({ viewport: { width: 920, height: 860 } });
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.getByText("看看这张图", { exact: false }).waitFor({ timeout: 10000 });

      // 用户气泡里的图片包在按钮内，图片正常加载
      const thumb = page.locator(".um-img-btn .um-img").first();
      await thumb.waitFor({ timeout: 5000 });
      const loaded = await thumb.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0);
      expect(loaded).toBe(true);
      expect(await page.locator(".img-view-scrim").count()).toBe(0);

      // 点击图片打开灯箱，大图使用同一附件地址
      await page.locator(".um-img-btn").first().click();
      const scrim = page.locator(".img-view-scrim");
      await scrim.waitFor({ timeout: 5000 });
      const bigSrc = await page.locator(".img-view-img").getAttribute("src");
      expect(bigSrc).toContain(`/attachments/${attId}`);
      expect(await scrim.getAttribute("role")).toBe("dialog");
      expect(await page.locator(".img-view-close").evaluate((el) => document.activeElement === el)).toBe(true);

      // Esc 关闭
      await page.keyboard.press("Escape");
      await scrim.waitFor({ state: "detached", timeout: 5000 });

      // 再开一次，点击遮罩关闭
      await page.locator(".um-img-btn").first().click();
      await scrim.waitFor({ timeout: 5000 });
      await page.mouse.click(10, 10);
      await scrim.waitFor({ state: "detached", timeout: 5000 });

      // 再开一次，点击关闭按钮关闭
      await page.locator(".um-img-btn").first().click();
      await scrim.waitFor({ timeout: 5000 });
      await page.locator(".img-view-close").click();
      await scrim.waitFor({ state: "detached", timeout: 5000 });
    } finally {
      await browser.close();
      daemon.kill("SIGTERM");
      rmSync(xdg, { recursive: true, force: true });
      rmSync(projDir, { recursive: true, force: true });
    }
  }, 60000);
});
