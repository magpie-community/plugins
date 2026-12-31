// plugins#1813: after a host swap (an update, a restart) the service has a new
// token. The page, in a frame sandboxed as Magpie's is (opaque origin, storage
// throws), loads itself again once to take it and recovers from each swap,
// and a token that stays refused doesn't send it round a reload loop.
// Playwright is optional: the repo doesn't install it, a test machine gives
// it through NODE_PATH or node_modules; without it these tests are skipped.
import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { DEFAULT_PORT } from '../src/config';

interface Locator {
  click(): Promise<void>;
  getAttribute(name: string): Promise<string | null>;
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
    `${name}: blocked scripts show manual recovery while healthy launches keep their destination`,
    async () => {
      // Use ephemeral loopback ports, never the user's installed service.
      const endpoint = () =>
        Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ready') });
      const fallback = endpoint();
      const custom = endpoint();
      const proxy = endpoint();
      const dir = join(import.meta.dir, '..', 'page');
      const html = (await readFile(join(dir, 'index.html'), 'utf8')).replaceAll(
        `127.0.0.1:${DEFAULT_PORT}`,
        `127.0.0.1:${fallback.port}`,
      );
      const js = await readFile(join(dir, 'boot.js'), 'utf8');
      const proxyOrigin = `http://127.0.0.1:${proxy.port}`;
      const proxyUrl = `${proxyOrigin}/magpie/fingerprint/`;
      const launcher = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          const path = new URL(req.url).pathname;
          if (path.endsWith('index.html'))
            return new Response(html, { headers: { 'content-type': 'text/html' } });
          if (path.startsWith('/blocked/')) return new Response('blocked', { status: 404 });
          if (path.endsWith('/boot.js'))
            return new Response(js, { headers: { 'content-type': 'text/javascript' } });
          if (path.startsWith('/slow/')) {
            await Bun.sleep(6_500);
            const bridge = `window.magpie = {
              ready: Promise.resolve({dark: true, wall: true, lang: 'en'}),
              service: '',
              context: {provider: {id: 'vendor'}},
              options: {get: () => Promise.resolve({port: ${custom.port}})}
            }`;
            return new Response(bridge, { headers: { 'content-type': 'text/javascript' } });
          }
          if (path.startsWith('/remote/')) {
            const bridge = `window.magpie = {
              ready: Promise.resolve({dark: true, wall: true, lang: 'en'}),
              service: ${JSON.stringify(proxyUrl)},
              context: {provider: {id: 'vendor'}},
              options: {get: () => Promise.resolve({port: ${custom.port}})}
            }`;
            return new Response(bridge, { headers: { 'content-type': 'text/javascript' } });
          }
          return new Response('missing', { status: 404 });
        },
      });
      const blockedHost = hostPage(`http://127.0.0.1:${launcher.port}/blocked/index.html`);
      const slowHost = hostPage(`http://wails.localhost:${launcher.port}/slow/index.html`);
      const remoteHost = hostPage(`http://127.0.0.1:${launcher.port}/remote/index.html`);
      const hosts = [blockedHost, slowHost, remoteHost];
      const browser = await engine.launch();
      try {
        const fallbackOrigin = `http://127.0.0.1:${fallback.port}`;
        const fallbackUrl = `${fallbackOrigin}/?uiOrigin=${fallbackOrigin}`;
        const fallbackLinkText = `${fallbackOrigin}/`;
        const blockedScenario = (async () => {
          const page = await browser.newPage();
          const urls = frameLoads(page);
          await page.goto(`http://127.0.0.1:${blockedHost.port}/`);
          const recovery = page
            .frameLocator('#f')
            .getByRole('link', { name: fallbackLinkText, exact: true });
          await recovery.waitFor({ timeout: 5_000 });
          const href = await recovery.getAttribute('href');
          await page.waitForTimeout(7_000);
          return { urls, href };
        })();
        const slowScenario = (async () => {
          const page = await browser.newPage();
          const urls = frameLoads(page);
          await page.goto(`http://127.0.0.1:${slowHost.port}/`);
          await until(() => urls.length >= 2, 12_000);
          return urls;
        })();
        const remoteScenario = (async () => {
          const page = await browser.newPage();
          const urls = frameLoads(page);
          await page.goto(`http://127.0.0.1:${remoteHost.port}/`);
          await until(() => urls.length >= 2, 12_000);
          return urls;
        })();
        const [blocked, slowLoads, remoteLoads] = await Promise.all([
          blockedScenario,
          slowScenario,
          remoteScenario,
        ]);

        expect(blocked.href).toBe(fallbackUrl);
        expect(blocked.urls).toHaveLength(1);
        expect(
          blocked.urls.filter((url) => new URL(url).port === String(fallback.port)),
        ).toHaveLength(0);

        const customOrigin = `http://127.0.0.1:${custom.port}`;
        const slow = new URL(slowLoads[1]!);
        expect(slow.origin).toBe(customOrigin);
        expect(slow.searchParams.get('uiOrigin')).toBe(customOrigin);
        expect(slow.searchParams.get('wall')).toBe('1');
        expect(slow.searchParams.get('lang')).toBe('en');
        expect(slow.searchParams.get('provider')).toBe('vendor');

        const remote = new URL(remoteLoads[1]!);
        expect(remote.origin).toBe(proxyOrigin);
        expect(remote.pathname).toBe('/magpie/fingerprint/');
        expect(remote.searchParams.get('uiOrigin')).toBe(proxyOrigin);
        expect(remote.searchParams.get('theme')).toBe('dark');
        expect(remote.searchParams.get('wall')).toBe('1');
        expect(remote.searchParams.get('lang')).toBe('en');
        expect(remote.searchParams.get('provider')).toBe('vendor');
        expect(remote.port).toBe(String(proxy.port));
        expect(remote.port).not.toBe(String(custom.port));
      } finally {
        await browser.close();
        for (const server of [...hosts, launcher, fallback, custom, proxy]) server.stop(true);
      }
    },
    30_000,
  );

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
          r.fulfill({
            status: 401,
            contentType: 'application/json',
            body: '{"error":"Unauthorized"}',
          }),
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
