// The Models card's Provider menu shows whole: every option inside the
// window and on top of whatever is beside it, at wide and narrow widths and
// in a short window, without the page moving. The card clips what overflows
// it (rounded corners), so a menu drawn inside it lost its right half and
// its bottom under the Run settings card (Discord, chen, magpie v0.1.6534).
// Playwright is optional, as in reauth-browser.test.ts: without it, with
// Chromium and WebKit, these tests are skipped.
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { name as packageName } from '../package.json';
import { cacheFixture } from './bank-fixture';
import { startServer } from '../src/server';
import { demoHistory, demoModels } from '../src/demo';
import type { Target } from '../src/types';

interface Locator {
  click(): Promise<void>;
  count(): Promise<number>;
  innerText(): Promise<string>;
  isDisabled(): Promise<boolean>;
  locator(selector: string): Locator;
  press(key: string): Promise<void>;
  waitFor(o?: { timeout?: number; state?: 'hidden' }): Promise<void>;
}
interface PwResponse {
  json(): Promise<any>;
}
interface PwRoute {
  fetch(): Promise<PwResponse>;
  request(): { postDataJSON(): { targets: Target[] } };
  fulfill(o: { response?: PwResponse; json?: unknown }): Promise<void>;
}
interface PwPage {
  goto(url: string): Promise<unknown>;
  route(url: string, handler: (r: PwRoute) => void): Promise<void>;
  getByRole(role: string, o?: { name?: string | RegExp; exact?: boolean }): Locator;
  locator(selector: string): Locator;
  evaluate<T>(fn: (arg: any) => T, arg?: unknown): Promise<T>;
  close(): Promise<void>;
}
interface Browser {
  newPage(o?: { viewport?: { width: number; height: number } }): Promise<PwPage>;
  close(): Promise<void>;
}
interface Engine {
  launch(): Promise<Browser>;
}

const pw = await (async () => {
  try {
    const name = 'playwright';
    return (await import(name)) as unknown as {
      chromium: Engine;
      webkit: Engine;
    };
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
if (!ready) test.skip('provider menu: no Playwright with Chromium and WebKit here', () => {});

const uiDir = join(import.meta.dir, '..', 'dist', 'ui');

// the reporter's providers: long ids, more of them than the demo's four
const providers = [
  'auto',
  'workbuddy',
  'workbuddy-ai',
  'mimo',
  'raccoon',
  'commandcode-plan',
  'opencode-zen-free',
  'zhipu-coding-plan',
];
const models = providers.map((provider, i) => ({
  id: `${provider}/model-${i}`,
  name: `Model ${i}`,
  provider,
  efforts: [],
  nativeEndpoints: ['/v1/chat/completions'],
}));

// scroll: the page scrolled down first, as a phone-sized window has it
const sizes = [
  { width: 1280, height: 800, scroll: 0 },
  { width: 760, height: 720, scroll: 0 },
  { width: 420, height: 760, scroll: 0 },
  { width: 420, height: 560, scroll: 160 },
  { width: 1280, height: 480, scroll: 0 },
];

type Problem = string;

// every option, scrolled into the list's view when the list scrolls, lies
// inside the window and is what the pointer hits at its centre, and its
// label isn't cut
function check(): { problems: Problem[]; count: number } {
  const problems: Problem[] = [];
  const list = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Provider"]');
  if (!list || list.hidden) return { problems: ['no open listbox'], count: 0 };
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  // it hangs from its trigger, below or above it
  const tr = document.querySelector('button[aria-label="Provider"]')!.getBoundingClientRect();
  const at = list.getBoundingClientRect();
  if (Math.abs(at.top - tr.bottom) > 8 && Math.abs(tr.top - at.bottom) > 8)
    problems.push(
      `not at its trigger: list ${Math.round(at.top)}–${Math.round(at.bottom)}, trigger ${Math.round(tr.top)}–${Math.round(tr.bottom)}`,
    );
  // it opens on the side with room: not squeezed into a sliver it scrolls in
  if (list.clientHeight < Math.min(list.scrollHeight, 200))
    problems.push(`squeezed to ${list.clientHeight}px of ${list.scrollHeight}px`);
  const options = Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'));
  for (const option of options) {
    const lr = list.getBoundingClientRect();
    let r = option.getBoundingClientRect();
    if (r.top < lr.top) list.scrollTop -= lr.top - r.top + 4;
    else if (r.bottom > lr.bottom) list.scrollTop += r.bottom - lr.bottom + 4;
    r = option.getBoundingClientRect();
    const name = option.textContent?.trim() || '?';
    if (r.width < 1 || r.height < 1) problems.push(`${name}: no size`);
    if (r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh)
      problems.push(
        `${name}: ${Math.round(r.left)},${Math.round(r.top)} → ${Math.round(r.right)},${Math.round(r.bottom)} outside ${vw}×${vh}`,
      );
    for (const [x, y] of [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 2, r.top + r.height / 2],
      [r.right - 2, r.top + r.height / 2],
    ] as const) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !option.contains(hit))
        problems.push(
          `${name}: at ${Math.round(x)},${Math.round(y)} the top is ${hit ? `${hit.tagName}.${hit.className}` : 'nothing'}`,
        );
    }
    const label = option.querySelector<HTMLElement>('span');
    if (label && label.scrollWidth > label.clientWidth + 1) problems.push(`${name}: label cut`);
  }
  return { problems, count: options.length };
}

function layout() {
  const trigger = document.querySelector('button[aria-label="Provider"]')!.getBoundingClientRect();
  const config = document.querySelector('.config-panel')!.getBoundingClientRect();
  const scroller = document.scrollingElement!;
  return {
    trigger: [trigger.left, trigger.top, trigger.width, trigger.height].map(Math.round),
    config: [config.left, config.top, config.width, config.height].map(Math.round),
    scroll: [scroller.scrollTop, document.body.scrollTop, window.scrollY],
  };
}

for (const [name, engine] of engines) {
  browserTest(
    `${name}: compare accounts in one batch and keep default routing without pins`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-accounts-ui-'));
      const service = await startServer({
        port: 0,
        dataDir: dir,
        uiDir,
        demo: true,
      });
      const browser = await engine.launch();
      try {
        const [model, other] = demoModels;
        const secondModel = {
          ...model,
          id: `${model.provider}/second`,
          name: 'Second model',
        };
        const accounts = Array.from({ length: 13 }, (_, i) => ({
          id: `Seat ${i + 1}`,
          name: `Seat ${i + 1}`,
          provider: model.provider,
        }));
        let catalogAccounts = [...accounts, { ...accounts[0], provider: other.provider }];
        const submitted: Target[][] = [];
        const page = await browser.newPage({
          viewport: { width: 420, height: 760 },
        });
        await page.route('**/api/bootstrap', async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          await route.fulfill({
            response,
            json: {
              ...body,
              models: [model, secondModel, other],
              accounts: catalogAccounts,
            },
          });
        });
        await page.route('**/api/jobs', async (route) => {
          submitted.push(route.request().postDataJSON().targets);
          await route.fulfill({ response: await route.fetch() });
        });
        await page.goto(`http://127.0.0.1:${service.port}/?lang=en`);
        const primaryModel = page.getByRole('checkbox', {
          name: `${model.name} · ${model.id}`,
        });
        const second = page.getByRole('checkbox', { name: /Second model/ });
        const otherModel = page.getByRole('checkbox', {
          name: `${other.name} · ${other.id}`,
        });
        const selectAll = page.getByRole('button', {
          name: 'Select all accounts',
        });
        const clear = page.getByRole('button', { name: 'Clear accounts' });
        const start = page.getByRole('button', { name: 'Start detection' });
        const selectedAccounts = page.locator('.account-list :checked');
        const estimate = page.locator('.run-footer strong');

        await otherModel.click();
        expect(await page.locator('.account-picker').count()).toBe(0);
        expect(await estimate.innerText()).toBe('3');
        await otherModel.click();
        await primaryModel.click();
        await second.click();
        expect(await page.locator('.account-list input').count()).toBe(13);
        await selectAll.click();
        expect(await selectedAccounts.count()).toBe(13);
        expect(await estimate.innerText()).toBe('78');
        expect(await start.isDisabled()).toBe(true);
        expect(await page.locator('.target-limit').innerText()).toContain('26 targets selected');
        await second.click();
        expect(await estimate.innerText()).toBe('39');
        expect(await start.isDisabled()).toBe(false);
        await clear.click();
        expect(await selectedAccounts.count()).toBe(0);
        expect(await estimate.innerText()).toBe('3');

        await otherModel.click();
        expect(await page.locator('.account-list input').count()).toBe(13);
        const firstSeat = page.getByRole('checkbox', {
          name: new RegExp(`^Seat 1 ${model.provider}$`),
        });
        const secondSeat = page.getByRole('checkbox', {
          name: new RegExp(`^Seat 2 ${model.provider}$`),
        });
        await firstSeat.press('Space');
        await primaryModel.click();
        expect(await selectedAccounts.count()).toBe(0);
        await primaryModel.click();
        expect(await selectedAccounts.count()).toBe(0);
        await firstSeat.click();
        await secondSeat.click();
        expect(await estimate.innerText()).toBe('9');
        await start.click();

        await page
          .getByRole('heading', { name: 'Results', exact: true })
          .waitFor({ timeout: 10_000 });
        expect(submitted).toEqual([
          [
            { model: other.id },
            { model: model.id, account: 'Seat 1' },
            { model: model.id, account: 'Seat 2' },
          ],
        ]);
        const rows = page.locator('.result-card.completed');
        expect(await rows.count()).toBe(3);
        for (const seat of ['Seat 1', 'Seat 2']) {
          const row = page.getByRole('button', {
            name: new RegExp(`${seat}.*Completed`),
          });
          expect(await row.locator('.result-label').innerText()).toBe(model.id.split('/')[1]);
        }
        expect(await page.locator('.result-account').count()).toBe(3);
        expect(
          await page.getByRole('button', { name: /Default gateway routing.*Completed/ }).count(),
        ).toBe(1);

        await otherModel.click();
        catalogAccounts = [accounts[0]];
        await page.getByRole('button', { name: 'Refresh models and history' }).click();
        await page.locator('.account-picker').waitFor({ state: 'hidden' });
        expect(await estimate.innerText()).toBe('3');
        await start.click();
        await page
          .getByRole('button', {
            name: new RegExp(`${model.id}.*Default gateway routing.*Completed`),
          })
          .waitFor({ timeout: 10_000 });
        expect(submitted[1]).toEqual([{ model: model.id }]);
      } finally {
        await browser.close();
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    45_000,
  );

  browserTest(
    `${name}: export full history, cancel clearing, then clear and resume detection`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-history-'));
      const jobs = join(dir, 'demo-jobs');
      await mkdir(jobs);
      const seed = demoHistory();
      const ids = Array.from({ length: 200 }, (_, i) => `batch-${i}`);
      await Promise.all(
        ids.map((id) => writeFile(join(jobs, id + '.json'), JSON.stringify({ ...seed, id }))),
      );
      const service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        await page.goto(`http://127.0.0.1:${service.port}/?lang=en`);
        await page.locator('.model-row:first-child').click();
        await page.locator('.run-footer button:disabled').waitFor({ timeout: 5000 });
        await button('Manage history').click();
        await button('Export all').click();
        await page.locator('.export-sheet textarea').waitFor({ timeout: 5000 });
        const saved = await page.evaluate(() => {
          const data = JSON.parse(document.querySelector('textarea')!.value);
          return { ids: data.map((j: { id: string }) => j.id), first: data[0] };
        });
        expect(saved.ids.sort()).toEqual(ids.sort());
        expect(saved.first.schema).toBe('magpie-fingerprint/v1');
        expect(saved.first.results).toEqual(seed.results);
        await button('Close export').click();
        await button('Clear history').click();
        await button('Cancel').click();
        expect(await page.evaluate(() => document.querySelectorAll('.history-row').length)).toBe(
          200,
        );
        await button('Clear history').click();
        await button('Confirm clear').click();
        await page.locator('.empty-history').waitFor({ timeout: 5000 });
        await page.locator('#tab-detect').click();
        await button('Start detection').click();
        await page.locator('.results').waitFor({ timeout: 5000 });
      } finally {
        await browser.close();
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  browserTest(
    `${name}: opening the workspace respects the package's reference check default`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-bank-ui-'));
      const cache = join(dir, 'reference.bin');
      await writeFile(cache, cacheFixture());
      await utimes(cache, new Date(0), new Date(0));
      let probes = 0;
      const fixture = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === '/bundle.json') {
            probes++;
            return new Response('offline', { status: 503 });
          }
          return Response.json({ data: [] });
        },
      });
      const origin = `http://127.0.0.1:${fixture.port}`;
      const service = await startServer({
        port: 0,
        dataDir: dir,
        uiDir,
        gateway: origin,
        bankSource: origin,
      });
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${service.port}/?lang=en`);
        await page.locator('.bank-download').waitFor({ timeout: 5000 });
        if (packageName === 'magpie-fingerprint') {
          await page.locator('.bank-error').waitFor({ timeout: 5000 });
        } else {
          expect(probes).toBe(0);
          await page.getByRole('button', { name: 'Check for updates' }).click();
          await page.locator('.bank-error').waitFor({ timeout: 5000 });
        }
        expect(probes).toBe(1);
        await page.getByRole('button', { name: 'Download reference data again' }).click();
        await page.locator('.bank-error').waitFor({ timeout: 5000 });
        expect(probes).toBe(2);
      } finally {
        await browser.close();
        await service.close();
        await fixture.stop(true);
        await rm(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
  browserTest(
    `${name}: the provider menu shows whole above the cards beside it`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-menu-'));
      const service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
      const browser = await engine.launch();
      const failures: string[] = [];
      try {
        for (const size of sizes) {
          const { scroll, ...viewport } = size;
          const page = await browser.newPage({ viewport });
          await page.route('**/api/bootstrap', async (route) => {
            const response = await route.fetch();
            const body = await response.json();
            await route.fulfill({ response, json: { ...body, models } });
          });
          await page.goto(`http://127.0.0.1:${service.port}/?lang=en`);
          await page
            .locator(`.model-list > label:nth-of-type(${models.length})`)
            .waitFor({ timeout: 15_000 });
          await page.evaluate((y: number) => document.scrollingElement!.scrollTo(0, y), scroll);
          const before = await page.evaluate(layout);
          await page.getByRole('button', { name: 'Provider', exact: true }).click();
          await page.locator('[role="listbox"][aria-label="Provider"]:not([hidden])').waitFor({
            timeout: 5_000,
          });
          const { problems, count } = await page.evaluate(check);
          expect(count).toBe(providers.length + 1);
          const list = page.locator('[role="listbox"]');
          for (const key of ['End', 'Home']) {
            await list.press(key);
            const visible = await page.evaluate(() => {
              const menu = document.querySelector('[role="listbox"]')!;
              const option = document.getElementById(menu.getAttribute('aria-activedescendant')!)!;
              const item = option.getBoundingClientRect();
              const box = menu.getBoundingClientRect();
              return item.top >= box.top && item.bottom <= box.bottom;
            });
            expect(visible).toBe(true);
          }
          await list.press('Escape');
          const after = await page.evaluate(layout);
          if (JSON.stringify(after) !== JSON.stringify(before))
            problems.push(`the page moved: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
          for (const p of problems) failures.push(`${size.width}×${size.height}+${scroll} ${p}`);
          await page.close();
        }
        for (const theme of ['light', 'dark']) {
          const page = await browser.newPage();
          const url = `http://127.0.0.1:${service.port}/?lang=en&theme=${theme}`;
          for (const wallpaper of [false, true]) {
            await page.goto(wallpaper ? `${url}&wall=1` : url);
            await page.locator('.workspace-grid').waitFor({ timeout: 5000 });
            await page.locator(`html[data-theme="${theme}"]`).waitFor({ timeout: 5000 });
            const colors = await page.evaluate(() => {
              const root = getComputedStyle(document.documentElement);
              return {
                canvas: root.backgroundColor,
                body: getComputedStyle(document.body).backgroundColor,
              };
            });
            const transparent = 'rgba(0, 0, 0, 0)';
            expect(colors.body).toBe(transparent);
            expect(colors.canvas).toBe(
              wallpaper ? transparent : theme === 'dark' ? 'rgb(26, 26, 30)' : 'rgb(244, 244, 246)',
            );
          }
          await page.close();
        }
      } finally {
        await browser.close();
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
      expect(failures).toEqual([]);
    },
    120_000,
  );
}
