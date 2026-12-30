import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';

async function withApp(
  run: (page: any, frame: any, wrapperUrl: URL, requests: string[]) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-startup-'));
  let service: any;
  let wrapper: any;
  let browser: any;
  try {
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir: join(import.meta.dir, '..', 'dist', 'ui'),
      demo: true,
    });
    const base = 'http://127.0.0.1:' + service.port;
    const target = base + '/?theme=dark&uiOrigin=' + encodeURIComponent(base);
    const escapedServiceUrl = target.replaceAll('&', '&amp;');
    wrapper = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () =>
        new Response('<iframe sandbox="allow-scripts" src="' + escapedServiceUrl + '"></iframe>', {
          headers: { 'content-type': 'text/html' },
        }),
    });
    const name = 'playwright';
    const pw = (await import(name)) as any;
    browser = await pw.chromium.launch({
      executablePath: process.env.FINGERPRINT_CHROME,
      headless: true,
    });
    const page = await browser.newPage({ colorScheme: 'light' });
    const requests: string[] = [];
    page.on('request', (request: any) => requests.push(request.url()));
    await run(page, page.frameLocator('iframe'), wrapper.url, requests);
  } finally {
    await browser?.close();
    wrapper?.stop(true);
    await service?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test.skipIf(!process.env.FINGERPRINT_CHROME)(
  'keeps the dark boot shell while CSS is pending',
  async () => {
    await withApp(async (page, frame, wrapperUrl) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/*.css', async (route: any) => {
        await gate;
        await route.continue();
      });
      await page.goto(wrapperUrl.toString(), { waitUntil: 'commit' });
      const boot = frame.locator('#fingerprint-boot');
      await boot.waitFor({ state: 'visible' });
      expect(await boot.getAttribute('aria-busy')).toBe('true');
      const assertDarkBackground = async () => {
        const background: string = await boot.evaluate(
          (node: Element) => getComputedStyle(node).backgroundColor,
        );
        const channels = (background.match(/\d+/g) ?? []).slice(0, 3).map(Number);
        expect(channels).toHaveLength(3);
        expect(channels.every((channel) => channel < 40)).toBe(true);
      };
      await assertDarkBackground();
      await frame
        .locator('#fingerprint-boot[aria-busy="false"]')
        .waitFor({ state: 'visible', timeout: 12000 });
      await assertDarkBackground();
      release();
      await frame.locator('#tab-detect').waitFor({ state: 'visible', timeout: 12000 });
      await boot.waitFor({ state: 'detached' });
    });
  },
  30_000,
);

test.skipIf(!process.env.FINGERPRINT_CHROME)(
  'recovers when the first main script request is aborted',
  async () => {
    await withApp(async (page, frame, wrapperUrl, requests) => {
      let aborted = false;
      await page.route('**/assets/index-*.js', async (route: any) => {
        if (!aborted) {
          aborted = true;
          await route.abort();
          return;
        }
        await route.continue();
      });
      await page.goto(wrapperUrl.toString(), { waitUntil: 'commit' });
      await frame
        .locator('#fingerprint-boot[aria-busy="false"]')
        .waitFor({ state: 'visible', timeout: 12000 });
      await frame.locator('#fingerprint-boot-reload').click();
      await frame.locator('#tab-detect').waitFor({ state: 'visible', timeout: 12000 });
      await frame.locator('#fingerprint-boot').waitFor({ state: 'detached' });
      const mainScripts = requests.filter((url) => /\/assets\/index-[^/]+\.js(?:\?|$)/.test(url));
      expect(mainScripts).toHaveLength(2);
    });
  },
  30_000,
);
