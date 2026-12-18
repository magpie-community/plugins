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

function expiryPageApi() {
  const html = readFileSync(path.join(root, 'static', 'index.html'), 'utf8');
  const winExp = between(html, 'function winExp(w){', 'function nextResetCN');
  const fmtDaysLeft = between(html, 'function fmtDaysLeft(ts){', 'function expColor');
  return new Function(
    `${winExp}\n${fmtDaysLeft}
    const dict = { expToday:'今天到期', expTomorrow:'明天到期', expPast:'已过期', voidInPre:'', voidInSuf:'天作废', voidDatePre:'', voidDateSuf:' 作废' };
    function t(k){ return dict[k]; }
    return { winExp, fmtDaysLeft };`,
  )();
}

test('a month-day expiry that has already passed this year is next year, and a past date is not "today" (#2665)', () => {
  const { winExp, fmtDaysLeft } = expiryPageApi();
  const jan = winExp({ display: '200 智点 · 01-01 到期' });
  const year = new Date().getFullYear();
  const thisJan = Date.parse(`${year}-01-01T23:59:59+08:00`);
  assert.ok(Number.isFinite(jan));
  if (thisJan < Date.now()) {
    assert.equal(jan, Date.parse(`${year + 1}-01-01T23:59:59+08:00`));
  } else {
    assert.equal(jan, thisJan);
  }
  const dec = winExp({ display: '799 智点 · 12-25 到期' });
  const thisDec = Date.parse(`${year}-12-25T23:59:59+08:00`);
  assert.equal(dec, thisDec < Date.now() ? Date.parse(`${year + 1}-12-25T23:59:59+08:00`) : thisDec);
  assert.equal(winExp({ display: '200 智点 · 2026-01-01 到期' }), Date.parse('2026-01-01T23:59:59+08:00'));
  // a month-day passed only days ago is this year's, and reads as expired,
  // not as a year away
  const recent = new Date(Date.now() - 3 * 864e5);
  const mmdd = (d) => String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  // (in the first days of January three days ago is last year's December,
  // which the page has no year to tell apart; the case is this year's)
  if (recent.getFullYear() === year) {
    const r = winExp({ display: `50 智点 · ${mmdd(recent)} 到期` });
    assert.ok(r < Date.now(), 'a month-day three days ago is past');
    assert.ok(r > Date.now() - 5 * 864e5, 'and not a year back');
    assert.equal(fmtDaysLeft(r), '已过期');
  }
  assert.equal(fmtDaysLeft(Date.now() - 864e5), '已过期');
  assert.notEqual(fmtDaysLeft(Date.now() - 864e5), '今天到期');
  assert.equal(fmtDaysLeft(Date.now() + 3 * 3600e3), '今天到期');
});
