import { test, expect } from 'bun:test';
import { createPlugin } from '../src/runtime/plugin.mjs';
import { startService } from '../src/http/service.mjs';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('导入、构造和重复启动不额外绑定端口', async () => {
  let bindings = 0;
  const plugin = createPlugin(async () => {
    bindings++;
    return { stop() {} };
  });
  expect(bindings).toBe(0);
  await Promise.all([plugin.server({}, {}), plugin.server({}, {})]);
  expect(bindings).toBe(1);
});

test('重装时端口短暂被占用，单次启动会在释放后接管', async () => {
  const previous = Bun.serve({hostname:'127.0.0.1', port:0, fetch:()=>new Response('old')});
  const port = previous.port;
  const directory = mkdtempSync(join(tmpdir(), 'quality-reinstall-'));
  let attempts = 0;
  const plugin = createPlugin(options => {
    attempts++;
    return startService({...options, application:{directory}});
  });
  const release = setTimeout(() => previous.stop(true), 250);
  try {
    await Promise.all([plugin.server({}, {port}), plugin.server({}, {port})]);
    expect(attempts).toBeGreaterThan(1);
    const page=await fetch(`http://127.0.0.1:${port}/`);
    const html=await page.text();
    expect(html).toContain('data-pair-key');
    expect(html).not.toContain('scripts/pair.mjs');
  } finally {
    clearTimeout(release);
    await previous.stop(true);
    await plugin.stop();
  }
});

test('占用的端口不会错误复用，失败后允许再次启动', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('other') });
  const port = server.port;
  const directory=mkdtempSync(join(tmpdir(),'quality-bootstrap-'));
  const plugin = createPlugin(options=>startService({...options,application:{directory}}), {startupWaitMs:150});
  try {
    await expect(plugin.server({}, { port })).rejects.toThrow('port_busy');
    await server.stop(true);
    await plugin.server({}, { port });
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('质量运维');
  } finally {
    await server.stop(true);
    await plugin.stop();
  }
});
