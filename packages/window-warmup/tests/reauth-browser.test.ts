// plugins#1813：宿主换代（更新、重启）后服务换了口令，magpie 同款沙箱框架（sandbox="allow-scripts"，
// 不透明源）里的页面要自己重载一次拿新口令；之后再换代也要能再恢复，而口令一直被拒时不能死循环重载。
// Chromium 在不透明源里不许 replaceState 去掉地址上的重载标记，只看标记的旧逻辑第二次换代就不再恢复。
// Playwright 是可选依赖（见 browser.test.ts）：没有就整组跳过。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startService, TOKEN_FILE, type ServiceHandle } from "../src/server";
import { fakeGateway, type FakeGateway } from "./fake-gateway";
import { pinMagpieDirsForTest } from "./test-env";

const restoreMagpieDirs = pinMagpieDirsForTest();

interface Locator {
  waitFor(o?: { timeout?: number }): Promise<void>;
}
interface FrameLocator {
  getByRole(role: string, o?: { name?: string; exact?: boolean }): Locator;
}
interface Frame {
  url(): string;
  parentFrame(): Frame | null;
}
interface Request {
  url(): string;
  isNavigationRequest(): boolean;
  frame(): Frame;
}
interface Route {
  fulfill(o: { status: number; contentType: string; body: string }): Promise<void>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  on(ev: "pageerror", cb: (e: unknown) => void): void;
  on(ev: "request", cb: (r: Request) => void): void;
  frameLocator(selector: string): FrameLocator;
  route(url: string, handler: (r: Route) => void): Promise<void>;
  addInitScript(script: string): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
}
interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface Engine {
  launch(): Promise<Browser>;
}

const pw = await (async () => {
  try {
    const name = "playwright";
    return (await import(name)) as unknown as { chromium: Engine; webkit: Engine };
  } catch {
    return null;
  }
})();
const ENGINES: Array<[string, Engine]> = pw ? [["chromium", pw.chromium], ["webkit", pw.webkit]] : [];
const browsersReady = await (async () => {
  for (const [, engine] of ENGINES) {
    try {
      await (await engine.launch()).close();
    } catch {
      return false;
    }
  }
  return ENGINES.length > 0;
})();
const testBrowser = test.skipIf(!browsersReady);
if (!browsersReady) test.skip("口令换代恢复：本机没有可用的 Playwright/Chromium/WebKit，已跳过", () => {});

let gw: FakeGateway;
beforeAll(() => {
  if (browsersReady) gw = fakeGateway({ models: [{ id: "acme/acme-mini-3", owned_by: "acme" }], quotas: [] });
});
afterAll(() => {
  gw?.stop();
  restoreMagpieDirs();
});

/** 与 magpie 宿主一致的沙箱框架，指向服务页 */
function hostPage(src: string) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(`<!doctype html><iframe id="f" sandbox="allow-scripts" allow="" src="${src}"></iframe>`, {
        headers: { "content-type": "text/html" },
      }),
  });
}

/** 框架每次载入新文档时请求的地址（同文档的地址改动不算） */
function frameLoads(page: Page): string[] {
  const loads: string[] = [];
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame().parentFrame()) loads.push(r.url());
  });
  return loads;
}

async function until(check: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(50);
  }
}

// 包里的注释说 Chromium 在不透明源里不许 replaceState；Playwright 1.62 的两个引擎都许，
// 所以两种都跑：许的，和不许的（地址上的重载标记就一直留着）
const VARIANTS: Array<[string, string]> = [
  ["", ""],
  ["，replaceState 被拒", "history.replaceState = () => { throw new DOMException('refused', 'SecurityError'); };"],
];

for (const [name, engine] of ENGINES) for (const [variant, init] of VARIANTS) {
  testBrowser(
    `${name}${variant}：服务换了口令，沙箱框架里的页面每次换代都重载一次拿新口令`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "ww-reauth-"));
      // 换代：停掉旧服务、删掉口令文件（新进程生成新口令），在同一端口起新服务
      let svc: ServiceHandle = await startService({ port: 0, dir, base: gw.base });
      const port = svc.port;
      const swap = async () => {
        await svc.stop();
        await rm(join(dir, TOKEN_FILE), { force: true });
        svc = await startService({ port, dir, base: gw.base });
      };
      const host = hostPage(`http://127.0.0.1:${port}/?lang=zh`);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(String(e)));
        if (init) await page.addInitScript(init);
        const loads = frameLoads(page);
        await page.goto(`http://127.0.0.1:${host.port}/`);
        const ready = () => page.frameLocator("#f").getByRole("button", { name: "新建任务" }).waitFor({ timeout: 15_000 });
        await ready();
        expect(loads).toHaveLength(1);

        await swap();
        await until(() => loads.length >= 2, 15_000);
        expect(new URL(loads[1]!).searchParams.get("ww-reauth")).toBe("1");
        expect(new URL(loads[1]!).searchParams.get("lang")).toBe("zh");
        await ready();
        // 新口令被收下：再等过一轮轮询也不再重载
        await page.waitForTimeout(4_000);
        expect(loads).toHaveLength(2);

        // 第二次换代：这一页的口令被收下过，地址上留着的标记不拦它
        await swap();
        await until(() => loads.length >= 3, 15_000);
        await ready();
        await page.waitForTimeout(4_000);
        expect(loads).toHaveLength(3);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
        host.stop(true);
        await svc.stop();
        await rm(dir, { recursive: true, force: true });
      }
    },
    90_000,
  );
}

for (const [name, engine] of ENGINES) {
  testBrowser(
    `${name}：口令一直被拒时只重载一次，不死循环`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "ww-reauth-"));
      const svc = await startService({ port: 0, dir, base: gw.base });
      const host = hostPage(`http://127.0.0.1:${svc.port}/?lang=zh`);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const loads = frameLoads(page);
        await page.route("**/api/**", (r) =>
          r.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({ error: "口令不对：请重新打开窗口预热页", reload: true }),
          }),
        );
        await page.goto(`http://127.0.0.1:${host.port}/`);
        await until(() => loads.length >= 2, 15_000);
        expect(new URL(loads[1]!).searchParams.get("ww-reauth")).toBe("1");
        // 之后每轮轮询都被拒，也不再重载、不去带路页重连（服务活着，只是不认口令）
        await page.waitForTimeout(10_000);
        expect(loads.slice(2)).toEqual([]);
      } finally {
        await browser.close();
        host.stop(true);
        await svc.stop();
        await rm(dir, { recursive: true, force: true });
      }
    },
    90_000,
  );
}
