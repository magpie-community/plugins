import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from './package.json' with { type: 'json' };
import { startServer } from './src/server.mjs';

const defaultPort = manifest.magpie.options.port;
let serverPromise;

// 宿主加载插件时端口可能仍被上一代宿主占用：startServer 会在后台退避重试，
// 这里最多等 LISTEN_WAIT_MS；还没绑上就先返回 pending，不让宿主放弃加载。
const LISTEN_WAIT_MS = 10000;

export default {
  id: 'magpie-skill-usage',
  async server(_host, options) {
    const port = Number(options?.port ?? defaultPort);
    if (!serverPromise) {
      serverPromise = startServer({ port });
      // 后台重试期间的失败不变成 unhandled rejection
      serverPromise.catch(() => {});
    }
    let server;
    try {
      server = await Promise.race([
        serverPromise,
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), LISTEN_WAIT_MS);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      serverPromise = undefined;
      throw error;
    }
    if (!server) return { ok: true, port, pending: true };
    return { ok: true, port: server.address().port };
  },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await startServer({ port: Number(process.argv[2] ?? defaultPort) });
  console.info(`Skill Usage listening on http://127.0.0.1:${server.address().port}/`);
}
