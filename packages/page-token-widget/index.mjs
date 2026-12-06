import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './lib/server.mjs';
import { cleanupForward } from './lib/cleanup.mjs';
import { DATA_DIR } from './lib/paths.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));

let running;
let current;
let lifecycle;
let directory;
let activeService;

// The service is shut down and the forwarding of the tailnet is taken away.
// This is what the host asks for when the plugin is unloaded, and what the
// host asks for when the settings change.
async function shutdown() {
  const previous = running;
  running = undefined;
  current = undefined;
  activeService = undefined;
  if (!previous) {
    if (lifecycle) await lifecycle;
    return { ok: true, stopped: false };
  }
  const stopping = (async () => {
    const service = await previous.catch(() => null);
    await service?.close?.();
  })();
  lifecycle = stopping;
  await stopping;
  return { ok: true, stopped: true };
}

async function restart(previous, input) {
  const service = await previous?.catch(() => null);
  await service?.close?.();
  return startServer({ root, ...input });
}

// The last way out. When the program ends, the sockets go with it, but the
// forwarding of Tailscale is a setting of Tailscale and would stay behind.
// It is taken away here, and only when this process still owns it: a shared
// instance or an older host whose forwarding a newer host already took over
// leaves the forwarding alone.
function cleanupOnExit() {
  const owner = activeService?.owner;
  if (!owner) return;
  cleanupForward(directory, undefined, owner);
}

process.once('exit', cleanupOnExit);

// The host calls this again when the options change, and calls it once when
// the plugin is loaded. The service is restarted whenever the hand-over
// changes, so a new port or a new gateway takes effect.
export default {
  id: 'magpie-page-token-widget',
  async server(input, options) {
    if (!input?.directory) throw new Error('The Magpie plugin host is required.');
    options ||= {};
    directory = input.directory;
    const wanted = JSON.stringify([input.directory, options]);
    if (wanted !== current) {
      current = wanted;
      activeService = undefined;
      const before = running || lifecycle;
      running = restart(before, {
        dataDir: path.join(input.directory, DATA_DIR),
        magpieDir: input.directory,
        options,
      }).then((service) => {
        if (current === wanted) activeService = service;
        return service;
      });
      lifecycle = running;
      running.catch(() => {
        if (current === wanted) current = undefined;
      });
    }
    await running;
    return {};
  },
  // A host that asks the plugin to stop gets the service closed and the
  // forwarding of the tailnet taken away. A host that does not ask still
  // ends up in the same state when the program ends.
  async stop() {
    return shutdown();
  },
  async uninstall() {
    return shutdown();
  },
  async close() {
    return shutdown();
  },
};
