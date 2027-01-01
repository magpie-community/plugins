// The service's own error sentences are said in the page's language; what a
// provider wrote, and a sentence nobody mapped, stay as they came (#3040).
import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorText, shortfallText } from '../web/errors';

const strict = 'Strict mode requires three complete, untruncated samples.';
const deadline = 'Deadline exceeded after 300 s for this target.';

test('the strict sentence and its sample read as one Chinese text', () => {
  const said = `${strict} Sample 2: ${deadline}`;
  expect(errorText('zh-Hans', said)).toBe(
    '严格模式要求 3 条样本均完整且未截断。样本 2：该模型在 300 秒内未完成，已超时。',
  );
  expect(errorText('zh-Hant', said)).toBe(
    '嚴格模式要求 3 條樣本均完整且未截斷。樣本 2：該模型在 300 秒內未完成，已逾時。',
  );
  expect(errorText('en', said)).toBe(said);
  expect(errorText('zh-Hans', strict)).toBe('严格模式要求 3 条样本均完整且未截断。');
});

test('a provider’s own words are kept beside the translated head', () => {
  expect(errorText('zh-Hans', 'HTTP 402: Insufficient Balance')).toBe(
    'HTTP 402，余额或额度不足：Insufficient Balance',
  );
  expect(errorText('zh-Hans', 'HTTP 402')).toBe('HTTP 402，余额或额度不足。');
  expect(errorText('zh-Hans', 'HTTP 503: $1 $& busy')).toBe('HTTP 503，上游出错：$1 $& busy');
  expect(errorText('zh-Hans', 'HTTP 418: teapot')).toBe('HTTP 418: teapot');
  expect(errorText('zh-Hans', 'Upstream error: model overloaded')).toBe(
    '上游报错：model overloaded',
  );
  expect(errorText('zh-Hans', `${strict} Sample 1: HTTP 429: slow down`)).toBe(
    '严格模式要求 3 条样本均完整且未截断。样本 1：HTTP 429，请求过多或额度用完：slow down',
  );
});

test('a text nobody mapped comes back as it was', () => {
  for (const text of ['', 'socket hang up', '  The sky fell.\n'])
    expect(errorText('zh-Hans', text)).toBe(text);
});

test('every fixed sentence of the service has its Chinese', async () => {
  // Sentences thrown or stored where the page shows them. A new one has to be
  // mapped in web/errors.ts or named here with why it isn't.
  const unsaid = new Set([
    // stays English in the parentheses after its source, in that line's tooltip
    'Source has an older reference snapshot',
    // no page of ours runs into these
    'Too many event subscribers.',
    'Method not allowed',
    'Invalid UI origin.',
  ]);
  const files = ['detector.ts', 'server.ts', 'sse.ts', 'store.ts', 'request-headers.ts'];
  const missing: string[] = [];
  let seen = 0;
  for (const file of files) {
    const source = await readFile(join(import.meta.dir, '..', 'src', file), 'utf8');
    for (const [, single, template] of source.matchAll(
      /(?:Error\(|error[:=] ?|error = )\s*(?:'([^'\n]+)'|`([^`]+)`)/g,
    )) {
      const text = (single ?? template!)
        .replace(/\$\{firstShortfall\([^}]*\}/, '')
        .replace(/\$\{[^}]*\}/g, '7');
      if (!/ /.test(text) || unsaid.has(text)) continue;
      seen++;
      if (errorText('zh-Hans', text) === text || errorText('zh-Hant', text) === text)
        missing.push(`${file}: ${text}`);
    }
  }
  expect(missing).toEqual([]);
  expect(seen).toBeGreaterThan(20);
});

test('no translated sentence is left half English', () => {
  const texts = [
    deadline,
    'Not started before the deadline of this target.',
    'Sample exceeded the 32 MiB response limit (maxSampleBytes), reasoning included.',
    'The model refused the request.',
    'The response did not complete (missing finish status).',
    'Too few valid numbers: 12; need at least 200.',
    'Timed out after 120s waiting for the first SSE byte.',
    'Provider/model response does not match the requested target; result was not scored.',
    'No valid samples. This round cannot be scored.',
    'The plugin service restarted before this job finished.',
  ];
  for (const locale of ['zh-Hans', 'zh-Hant'] as const)
    for (const text of texts) {
      const said = errorText(locale, text).replace(/MiB|maxSampleBytes|SSE|JSON|HTTP/g, '');
      expect(said).not.toMatch(/[A-Za-z]{2}/);
    }
});

test('a target says how its samples fell short, by cause', () => {
  const out = { state: 'failed', failure: 'deadline' };
  const done = { state: 'complete' };
  expect(shortfallText('zh-Hans', [done, out, done])).toBe('2/3 完成，1 条已超时');
  expect(shortfallText('zh-Hant', [done, out, done])).toBe('2/3 完成，1 條已逾時');
  expect(shortfallText('en', [done, out, done])).toBe('2/3 complete, 1 out of time');
  expect(
    shortfallText('zh-Hans', [
      { state: 'failed' },
      out,
      { state: 'truncated', failure: 'over_limit' },
    ]),
  ).toBe('0/3 完成，1 条已超时，1 条超出上限，1 条失败');
  expect(shortfallText('zh-Hans', [done, done, done])).toBe('');
  expect(shortfallText('zh-Hans', [])).toBe('');
});
