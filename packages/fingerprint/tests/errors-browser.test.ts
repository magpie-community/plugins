// A finished target whose second sample ran out of time, as the page shows it
// in each language (#3040): its red box and samples in that language, and the
// row saying "2/3 complete, 1 out of time", at a wide and a narrow width.
// Playwright is optional, as in menu-browser.test.ts.
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoHistory } from '../src/demo';
import { startServer } from '../src/server';

const pw = await (async () => {
  try {
    const name = 'playwright';
    return (await import(name)) as any;
  } catch {
    return null;
  }
})();
const engines: Array<[string, any]> = pw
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

const uiDir = join(import.meta.dir, '..', 'dist', 'ui');
const deadline = 'Deadline exceeded after 300 s for this target.';

function shortJob() {
  const job = demoHistory();
  const result = job.results[0]!;
  const sample = result.samples[1]!;
  result.state = 'failed';
  result.analysis = null;
  result.error = `Strict mode requires three complete, untruncated samples. Sample 2: ${deadline}`;
  Object.assign(sample, { state: 'failed', failure: 'deadline', count: 0, error: deadline });
  return { ...job, id: 'short', demo: false, state: 'failed', results: [result] };
}

const said = {
  'zh-Hans': [
    '2/3 完成，1 条已超时',
    '严格模式要求 3 条样本均完整且未截断。样本 2：该模型在 300 秒内未完成，已超时。',
    '该模型在 300 秒内未完成，已超时。',
  ],
  'zh-Hant': [
    '2/3 完成，1 條已逾時',
    '嚴格模式要求 3 條樣本均完整且未截斷。樣本 2：該模型在 300 秒內未完成，已逾時。',
    '該模型在 300 秒內未完成，已逾時。',
  ],
  en: ['2/3 complete, 1 out of time', shortJob().results[0]!.error!, deadline],
};

for (const [name, engine] of engines) {
  browserTest(
    `${name}: a target that ran out of time says so in the page's language`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'fingerprint-errors-'));
      const service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
      const browser = await engine.launch();
      try {
        for (const [lang, [summary, box, small]] of Object.entries(said))
          for (const width of [1200, 420]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            page.setDefaultTimeout(15_000);
            page.setDefaultNavigationTimeout(60_000);
            await page.route('**/api/bootstrap', async (route: any) => {
              const response = await route.fetch();
              await route.fulfill({
                response,
                json: { ...(await response.json()), jobs: [shortJob()] },
              });
            });
            await page.goto(`http://127.0.0.1:${service.port}/?lang=${lang}`);
            await page.locator('#tab-history').click();
            await page.locator('[aria-controls="history-short"]').first().click();
            const row = page.locator('.result-summary');
            await row.waitFor();
            expect(await row.locator('.result-model small').innerText()).toContain(summary);
            if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
            expect(await page.locator('.result-body .notice.error').innerText()).toBe(box);
            expect(await page.locator('.result-body small', { hasText: small }).count()).toBe(1);
            // nothing pushes the page sideways
            expect(
              await page.evaluate(
                () => document.scrollingElement!.scrollWidth - document.documentElement.clientWidth,
              ),
            ).toBeLessThanOrEqual(0);
            if (process.env.SHOTS)
              await page.screenshot({ path: `${process.env.SHOTS}/${name}-${lang}-${width}.png` });
            await page.close();
          }
      } finally {
        await browser.close();
        await service.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
}
