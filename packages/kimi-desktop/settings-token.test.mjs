// plugins#1813: after a host swap the settings page holds a token the service
// no longer has. With nothing unsaved it loads itself again once for the new
// one, it doesn't loop on a token that stays refused, and it never drops a
// draft to do it. The page's own script runs, in a frame whose storage throws
// as Magpie's sandboxed one does, against real settings servers on one port.
import { expect, test } from 'bun:test';
import { request } from 'node:http';
import { startSettingsServer } from './settings.mjs';
import { openPage } from '../../scripts/fake-page.mjs';
import { startOnFreePort, startOnPort } from '../../scripts/free-port.mjs';

const state = () => ({ enabled: true, primaryModel: 'example/main', secondaryModel: '', status: 'connected',
  appliedPrimaryModel: 'example/main', models: [{ id: 'example/main', name: 'Main' }] });
const callbacks = { readSettings: state, saveSettings: state };

function httpFetch(answers) {
  return (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const outgoing = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method || 'GET', agent: false,
      headers: { host: u.host, ...(u.pathname === '/' ? {} : { origin: 'null' }), ...(init.headers || {}) } }, response => {
      let data = '';
      response.on('data', chunk => { data += chunk; });
      response.on('end', () => {
        if (u.pathname === '/api/settings') answers.push(response.statusCode);
        resolve(new Response(data, { status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] || '') } }));
      });
    });
    outgoing.on('error', reject);
    outgoing.end(init.body);
  });
}

test('a settings page served by a copy that went away loads itself again for the new token', async () => {
  const answers = [];
  const fetchPage = httpFetch(answers);
  const open = async (url, token) => {
    const html = await (await fetchPage(url)).text();
    const script = /<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(html)[1];
    token ??= /name="magpie-kimi-settings-token" content="([0-9a-f]{64})"/.exec(html)[1];
    const page = openPage({ url, scripts: [script], meta: { 'magpie-kimi-settings-token': token }, fetch: fetchPage });
    await page.until(new Promise(resolve => setTimeout(resolve, 50)));
    expect(page.errors).toEqual([]);
    return page;
  };
  let first, second, third;
  try {
    // the port the server binds is one it was given a moment ago: another
    // :0 listener may have taken it, so the bind is tried again on another
    // one (plugins#2596)
    const started = await startOnFreePort(
      port => startSettingsServer({ port, ...callbacks }),
      { taken: (error) => error?.code === "settings_port_in_use" },
    );
    const port = started.port;
    first = started.value;
    const url = `http://127.0.0.1:${port}/?lang=en&uiOrigin=${encodeURIComponent(`http://127.0.0.1:${port}`)}`;
    const page = await open(url);
    expect(answers).toEqual([200]);

    await first.stop();
    // the port was held until a moment ago: the bind that follows waits for
    // it again, since another :0 listener may have taken it
    second = (await startOnPort(port, port => startSettingsServer({ port, ...callbacks }), { taken: (error) => error?.code === "settings_port_in_use" })).value;
    await page.fire('refresh');
    expect(answers).toEqual([200, 403]);
    expect(page.replaced).toHaveLength(1);
    const next = new URL(page.replaced[0]);
    expect(next.searchParams.get('lang')).toBe('en');
    expect(next.searchParams.get('uiOrigin')).toBe(`http://127.0.0.1:${port}`);
    expect(next.searchParams.has('reauth')).toBe(true);

    // the new document carries the new token
    const again = await open(next.href);
    expect(answers).toEqual([200, 403, 200]);
    expect(again.replaced).toEqual([]);

    // with a draft on the page it keeps the draft and says to reopen instead
    const tokens = again.element('primary-context-tokens');
    tokens.disabled = false;
    tokens.value = '64000';
    await again.fire('primary-context-tokens', 'input');
    await second.stop();
    third = (await startOnPort(port, port => startSettingsServer({ port, ...callbacks }), { taken: (error) => error?.code === "settings_port_in_use" })).value;
    await again.fire('refresh');
    expect(answers).toEqual([200, 403, 200, 403]);
    expect(again.replaced).toEqual([]);
    expect(String(again.element('notice').textContent)).toMatch(/restarted/);

    // a document from such a reload whose token is refused anyway stays put
    answers.length = 0;
    const stuck = await open(`${url}&reauth=1`, '0'.repeat(64));
    await stuck.fire('refresh');
    expect(answers).toEqual([403, 403]);
    expect(stuck.replaced).toEqual([]);
    expect(stuck.reloads).toBe(0);
  } finally {
    await first?.stop();
    await second?.stop();
    await third?.stop();
  }
});
