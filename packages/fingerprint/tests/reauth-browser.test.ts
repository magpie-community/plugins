// plugins#1813: after a host swap (an update, a restart) the service has a new
// token. The page, in a frame sandboxed as Magpie's is (opaque origin, storage
// throws), loads itself again once to take it and recovers from each swap,
// and a token that stays refused doesn't send it round a reload loop.
// Playwright is optional: the repo doesn't install it, a test machine gives
// it through NODE_PATH or node_modules; without it these tests are skipped.
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';

interface Locator {
  click(): Promise<void>;
  waitFor(o?: { timeout?: number }): Promise<void>;
}
interface FrameLocator {
  getByRole(role: string, o?: { name?: string; exact?: boolean }): Locator;
}
interface Frame {
  parentFrame(): Frame | null;
}
interface PwRequest {
  url(): string;
  isNavigationRequest(): boolean;
  frame(): Frame;
}
interface PwRoute {
  fulfill(o: { status: number; contentType: string; body: string }): Promise<void>;
}
interface PwPage {
  goto(url: string): Promise<unknown>;
  on(ev: 'request', cb: (r: PwRequest) => void): void;
  frameLocator(selector: string): FrameLocator;
  route(url: string, handler: (r: PwRoute) => void): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
}
interface Browser {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface Engine {
  launch(): Promise<Browser>;
}

const pw = await (async () => {
  try {
    const name = 'playwright';
    return (await import(name)) as unknown as { chromium: Engine; webkit: Engine };
  } catch {
    return null;
  }
})();
const engines: Array<[string, Engine]> = pw
  ? [
      ['chromium', pw.chromium],
      ['webkit', pw.webkit],
    ]
  : [];
const ready = await (async () => {
  for (const [, engine] of engines) {
    try {
      await (await engine.launch()).close();
    } catch {
      return false;
    }
  }
  return engines.length > 0;
})();
const browserTest = test.skipIf(!ready);
if (!ready) test.skip('token recovery: no Playwright with Chromium and WebKit here', () => {});

const uiDir = join(import.meta.dir, '..', 'dist', 'ui');

function hostPage(src: string) {
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      new Response(
        `<!doctype html><iframe id="f" sandbox="allow-scripts" allow="" src="${src}"></iframe>`,
        { headers: { 'content-type': 'text/html' } },
      ),
  });
}

// each new document the frame loads (a change to its address alone isn't one)
function frameLoads(page: PwPage): string[] {
  const loads: string[] = [];
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame().parentFrame()) loads.push(r.url());
  });
  return loads;
}

async function until(check: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await Bun.sleep(50);
  }
}

for (const [name, engine] of engines) {
  browserTest(
    `${name}: after each host swap the page loads itself again for the new token`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-reauth-'));
      let service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
      const port = service.port;
      const swap = async () => {
        await service.close();
        service = await startServer({ port, dataDir: dir, uiDir, demo: true });
      };
      const host = hostPage(`http://127.0.0.1:${port}/?lang=en`);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const loads = frameLoads(page);
        await page.goto(`http://127.0.0.1:${host.port}/`);
        const refresh = () =>
          page.frameLocator('#f').getByRole('button', { name: 'Refresh models and history' });
        await refresh().waitFor({ timeout: 15_000 });
        expect(loads).toHaveLength(1);

        for (const round of [2, 3]) {
          await swap();
          await refresh().click();
          await until(() => loads.length >= round, 15_000);
          const next = new URL(loads[round - 1]!);
          expect(next.searchParams.get('lang')).toBe('en');
          expect(next.searchParams.has('reauth')).toBe(true);
          // the new document's token is let in: a refresh stays on it
          await refresh().waitFor({ timeout: 15_000 });
          await refresh().click();
          await page.waitForTimeout(1_000);
          expect(loads).toHaveLength(round);
        }
      } finally {
        await browser.close();
        host.stop(true);
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    90_000,
  );

  browserTest(
    `${name}: a token that stays refused reloads once, not round a loop`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-reauth-'));
      const service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
      const host = hostPage(`http://127.0.0.1:${service.port}/?lang=en`);
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        const loads = frameLoads(page);
        await page.route('**/api/**', (r) =>
          r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Unauthorized"}' }),
        );
        await page.goto(`http://127.0.0.1:${host.port}/`);
        await until(() => loads.length >= 2, 15_000);
        await page.waitForTimeout(3_000);
        expect(loads.length).toBe(2);
        expect(new URL(loads[1]!).searchParams.has('reauth')).toBe(true);
      } finally {
        await browser.close();
        host.stop(true);
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    90_000,
  );
}
