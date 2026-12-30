import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function between(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0, `missing ${start}`);
  assert.ok(last > first, `missing ${end}`);
  return text.slice(first, last);
}

// The page's own clock, held at `now`: a date with no year is judged against
// today, so a test on the real clock goes red on the days it didn't think of.
function clockAt(now) {
  return class extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now);
    }
    static now() { return now; }
  };
}

function expiryPageApi(now) {
  const html = readFileSync(path.join(root, 'static', 'index.html'), 'utf8');
  const winExp = between(html, 'function winExp(w){', 'function nextResetCN');
  const fmtDaysLeft = between(html, 'function fmtDaysLeft(ts){', 'function expColor');
  return new Function(
    'Date',
    `${winExp}\n${fmtDaysLeft}
    const LANG = 'zh';
    const dict = { expToday:'今天到期', expTomorrow:'明天到期', expPast:'已过期', voidInPre:'', voidInSuf:'天作废', voidDatePre:'', voidDateSuf:' 作废' };
    function t(k){ return dict[k]; }
    return { winExp, fmtDaysLeft };`,
  )(clockAt(now));
}

test('a month-day expiry long past this year is next year, and a past date is not "today" (#2665)', () => {
  const at = (day) => Date.parse(`${day}T12:00:00+08:00`);
  const ends = (day) => Date.parse(`${day}T23:59:59+08:00`);
  const cases = [
    // now, what the card says, the day meant, what the page shows
    ['2026-12-18', '01-01', '2027-01-01', null], // the report: New Year's Day ahead
    ['2026-12-18', '12-25', '2026-12-25', null],
    ['2026-12-18', '12-15', '2026-12-15', '已过期'], // passed days ago: this year's
    ['2026-12-26', '12-25', '2026-12-25', '已过期'],
    ['2026-01-05', '01-01', '2026-01-01', '已过期'],
    ['2026-01-31', '01-01', '2026-01-01', '已过期'], // 30 days on, the last such day
    ['2026-02-01', '01-01', '2027-01-01', null],
    ['2026-06-15', '01-01', '2027-01-01', null],
    ['2026-06-15', '06-15', '2026-06-15', '今天到期'],
  ];
  for (const [now, said, meant, shown] of cases) {
    const { winExp, fmtDaysLeft } = expiryPageApi(at(now));
    const got = winExp({ display: `200 智点 · ${said} 到期` });
    assert.equal(got, ends(meant), `${said} read on ${now}`);
    if (shown) assert.equal(fmtDaysLeft(got), shown, `${said} shown on ${now}`);
    else assert.notEqual(fmtDaysLeft(got), '今天到期', `${said} shown on ${now}`);
  }
  const { winExp, fmtDaysLeft } = expiryPageApi(at('2026-12-18'));
  // a date that says its year is that year's, however long ago
  assert.equal(winExp({ display: '200 智点 · 2026-01-01 到期' }), ends('2026-01-01'));
  assert.equal(fmtDaysLeft(at('2026-12-17')), '已过期');
  assert.equal(fmtDaysLeft(at('2026-12-18') + 3 * 3600e3), '今天到期');
});
