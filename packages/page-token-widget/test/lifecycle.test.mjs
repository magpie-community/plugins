// The life of the plugin: the host asks it to stop, and the way out of a run
// takes the forwarding of the tailnet away — but only its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import plugin from '../index.mjs';
import { cleanupForward } from '../lib/cleanup.mjs';
import { DATA_DIR } from '../lib/paths.mjs';
import { startServer } from '../lib/server.mjs';
import { tempDir, freePort, cleanup, mockTailscale } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const waitFor = async (check, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('condition did not settle in time');
};

const holdPort = (port) =>
  new Promise((resolve, reject) => {
    const sockets = new Set();
    const blocker = net.createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      // Hold the socket open without answering HTTP, like a dying process
      // whose event loop has already stopped inside process.on('exit').
    });
    blocker.once('error', reject);
    blocker.listen(port, '127.0.0.1', () => {
      resolve({
        release: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            blocker.close(() => done());
          }),
      });
    });
  });

test('the service stops when the host asks it to stop', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  try {
    await plugin.server(
      { directory: dir },
      { port, phonePort, gatewayURL: 'http://127.0.0.1:1', forward: false },
    );
    const answer = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(answer.status, 200);

    const stopped = await plugin.stop();
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);

    await assert.rejects(fetch(`http://127.0.0.1:${port}/health`));
  } finally {
    await plugin.stop();
    await cleanup(dir);
  }
});

test('a shutdown that races the making of a forwarding still takes it away', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  let enterSetup;
  let releaseSetup;
  const setupEntered = new Promise((resolve) => { enterSetup = resolve; });
  const setupGate = new Promise((resolve) => { releaseSetup = resolve; });
  let entryTimer;
  const runner = async (args) => {
    if (args.join(' ').startsWith('serve --bg')) {
      enterSetup();
      await setupGate;
    }
    return mock.runner(args);
  };

  try {
    await plugin.server(
      { directory: dir },
      { port, phonePort, gatewayURL: 'http://127.0.0.1:1', forward: true, tailscaleRunner: runner },
    );
    await Promise.race([setupEntered, new Promise((resolve, reject) => {
      entryTimer = setTimeout(() => reject(new Error('forward setup did not start')), 5000);
    })]);
    const stopping = plugin.stop();
    await new Promise(resolve => setImmediate(resolve));
    releaseSetup();
    await stopping;

    assert.ok(
      mock.calls.some((call) => call === `serve --tcp=${port} off`),
      mock.calls.join(' | '),
    );
    assert.equal(mock.serve.TCP[String(port)], undefined);
  } finally {
    clearTimeout(entryTimer);
    releaseSetup();
    await plugin.stop();
    await cleanup(dir);
  }
});

test('an immediate stop and restart waits for the old service to go', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  const options = {
    port,
    phonePort,
    gatewayURL: 'http://127.0.0.1:1',
    forward: true,
    tailscaleRunner: mock.runner,
  };

  try {
    await plugin.server({ directory: dir }, options);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);

    const stopping = plugin.stop();
    const starting = plugin.server({ directory: dir }, options);
    await Promise.all([stopping, starting]);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    assert.equal(mock.serve.TCP[String(port)].TCPForward, `127.0.0.1:${phonePort}`);
  } finally {
    await plugin.stop();
    await cleanup(dir);
  }
});

test('a host that asks twice does not complain', async () => {
  const dir = await tempDir();
  try {
    const stopped = await plugin.stop();
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, false);
  } finally {
    await cleanup(dir);
  }
});

test('the forwarding of the tailnet is taken away at the end of a run', async () => {
  const dir = await tempDir();
  try {
    mkdirSync(path.join(dir, DATA_DIR), { recursive: true });
    writeFileSync(
      path.join(dir, DATA_DIR, 'state.json'),
      JSON.stringify({
        forward: {
          publishedPort: 8790,
          phonePort: 8791,
          target: '127.0.0.1:8791',
          createdAt: '2024-01-01T00:00:00.000Z',
        },
      }),
    );
    const mock = mockTailscale();
    mock.serve.TCP['8790'] = { TCPForward: '127.0.0.1:8791' };

    const answer = cleanupForward(dir, mock.runnerSync);
    assert.equal(answer.ok, true);
    assert.ok(mock.calls.includes('serve --tcp=8790 off'), mock.calls.join(' | '));
    assert.equal(mock.serve.TCP['8790'], undefined);
  } finally {
    await cleanup(dir);
  }
});

test('a forwarding of somebody else is left alone', async () => {
  const dir = await tempDir();
  try {
    mkdirSync(path.join(dir, DATA_DIR), { recursive: true });
    writeFileSync(
      path.join(dir, DATA_DIR, 'state.json'),
      JSON.stringify({
        forward: {
          publishedPort: 8790,
          phonePort: 8791,
          target: '127.0.0.1:8791',
          createdAt: '2024-01-01T00:00:00.000Z',
        },
      }),
    );
    const mock = mockTailscale();
    // Somebody else put a forwarding on the port.
    mock.serve.TCP['8790'] = { TCPForward: '127.0.0.1:9999' };

    const answer = cleanupForward(dir, mock.runnerSync);
    assert.equal(answer.ok, false);
    assert.ok(!mock.calls.some((line) => line.includes('off')), mock.calls.join(' | '));
    assert.deepEqual(mock.serve.TCP['8790'], { TCPForward: '127.0.0.1:9999' });
  } finally {
    await cleanup(dir);
  }
});

test('nothing is taken away when this plugin never made a forwarding', async () => {
  const dir = await tempDir();
  try {
    mkdirSync(path.join(dir, DATA_DIR), { recursive: true });
    writeFileSync(path.join(dir, DATA_DIR, 'state.json'), JSON.stringify({}));
    const mock = mockTailscale();
    const answer = cleanupForward(dir, mock.runnerSync);
    assert.equal(answer.ok, true);
    assert.equal(answer.skipped, true);
    assert.deepEqual(mock.calls, []);
  } finally {
    await cleanup(dir);
  }
});

test('startup waits for a dying host to release the published port', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  const blocker = await holdPort(port);
  let service;
  let timer;
  try {
    timer = setTimeout(() => { void blocker.release(); }, 250);
    service = await startServer({
      root,
      dataDir: path.join(dir, DATA_DIR),
      magpieDir: dir,
      options: {
        port,
        phonePort,
        gatewayURL: 'http://127.0.0.1:1',
        forward: true,
        listenTailnet: false,
        tailscaleRunner: mock.runner,
      },
    });
    assert.notEqual(service.shared, true);
    const answer = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(answer.status, 200);
    await waitFor(() => mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`);
  } finally {
    clearTimeout(timer);
    await blocker.release().catch(() => {});
    await service?.close();
    await cleanup(dir);
  }
});

test('startup waits for a dying host to release the phone port', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  const blocker = await holdPort(phonePort);
  let service;
  let timer;
  try {
    timer = setTimeout(() => { void blocker.release(); }, 250);
    service = await startServer({
      root,
      dataDir: path.join(dir, DATA_DIR),
      magpieDir: dir,
      options: {
        port,
        phonePort,
        gatewayURL: 'http://127.0.0.1:1',
        forward: true,
        listenTailnet: false,
        tailscaleRunner: mock.runner,
      },
    });
    await waitFor(() => mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`);
    const health = await fetch(`http://127.0.0.1:${phonePort}/health`);
    assert.equal(health.status, 200);
  } finally {
    clearTimeout(timer);
    await blocker.release().catch(() => {});
    await service?.close();
    await cleanup(dir);
  }
});

test('a shared instance takes over when the first host exits', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  const opts = {
    port,
    phonePort,
    gatewayURL: 'http://127.0.0.1:1',
    forward: true,
    listenTailnet: false,
    sharedWatchMs: 50,
    tailscaleRunner: mock.runner,
  };
  let first;
  let second;
  try {
    first = await startServer({ root, dataDir: path.join(dir, DATA_DIR), magpieDir: dir, options: opts });
    await waitFor(() => mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`);

    second = await startServer({ root, dataDir: path.join(dir, DATA_DIR), magpieDir: dir, options: opts });
    assert.equal(second.shared, true);

    await first.close();
    first = null;
    assert.equal(mock.serve.TCP[String(port)], undefined);

    await waitFor(async () => {
      if (second.shared) return false;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`);
        return res.status === 200 && mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`;
      } catch {
        return false;
      }
    });
  } finally {
    await first?.close();
    await second?.close();
    await cleanup(dir);
  }
});

test('an older host exiting does not take away the forwarding of a newer host', async () => {
  const dir = await tempDir();
  try {
    mkdirSync(path.join(dir, DATA_DIR), { recursive: true });
    writeFileSync(
      path.join(dir, DATA_DIR, 'state.json'),
      JSON.stringify({
        forward: {
          publishedPort: 8790,
          phonePort: 8791,
          target: '127.0.0.1:8791',
          owner: 'host-new',
          createdAt: '2024-01-01T00:00:00.000Z',
        },
      }),
    );
    const mock = mockTailscale();
    mock.serve.TCP['8790'] = { TCPForward: '127.0.0.1:8791' };

    const skipped = cleanupForward(dir, mock.runnerSync, 'host-old');
    assert.equal(skipped.ok, true);
    assert.equal(skipped.skipped, true);
    assert.deepEqual(mock.serve.TCP['8790'], { TCPForward: '127.0.0.1:8791' });
    assert.equal(mock.calls.length, 0);

    const removed = cleanupForward(dir, mock.runnerSync, 'host-new');
    assert.equal(removed.ok, true);
    assert.equal(mock.serve.TCP['8790'], undefined);
  } finally {
    await cleanup(dir);
  }
});

test('a host that waited out a dying host restores the forwarding if the old exit drops it', async () => {
  const dir = await tempDir();
  const port = await freePort();
  const phonePort = await freePort();
  const mock = mockTailscale();
  const blocker = await holdPort(port);
  let service;
  let timer;
  try {
    timer = setTimeout(() => { void blocker.release(); }, 200);
    service = await startServer({
      root,
      dataDir: path.join(dir, DATA_DIR),
      magpieDir: dir,
      options: {
        port,
        phonePort,
        gatewayURL: 'http://127.0.0.1:1',
        forward: true,
        listenTailnet: false,
        forwardRecheckMs: 250,
        tailscaleRunner: mock.runner,
      },
    });
    await waitFor(() => mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`);
    // Simulate an old host finishing `tailscale serve off` right after the new
    // host established its forwarding.
    delete mock.serve.TCP[String(port)];
    await waitFor(() => mock.serve.TCP[String(port)]?.TCPForward === `127.0.0.1:${phonePort}`);
  } finally {
    clearTimeout(timer);
    await blocker.release().catch(() => {});
    await service?.close();
    await cleanup(dir);
  }
});
