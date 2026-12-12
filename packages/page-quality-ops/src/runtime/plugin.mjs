import { startService } from '../http/service.mjs';
import { watchRegistration } from './registration.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

async function startWhenAvailable(start, port, signal, waitMs) {
  const deadline = performance.now() + waitMs;
  let delay = 100;
  while (true) {
    signal.throwIfAborted();
    try {
      return await start({port});
    } catch (error) {
      const retryable = error.message === 'port_busy' || error.code === 'SQLITE_BUSY';
      const remaining = deadline - performance.now();
      if (!retryable || remaining <= 0) throw error;
      await sleep(Math.min(delay, remaining), undefined, {signal});
      delay = Math.min(delay * 2, 750);
    }
  }
}

export function createPlugin(start = startService, {startupWaitMs = 12_000} = {}) {
  let starting, stopping, unwatch, controller;
  async function stop() {
    if (stopping) return stopping;
    if (!starting) return;
    controller.abort();
    unwatch?.();
    const instance = starting;
    stopping = instance.then(service => service.stop(), () => {}).finally(() => {
      starting = undefined;
      stopping = undefined;
      unwatch = undefined;
    });
    return stopping;
  }
  return {
    id: 'magpie-quality-ops',
    async server(input, options = {}) {
      if (stopping) await stopping;
      if (!starting) {
        controller = new AbortController();
        const {signal} = controller;
        starting = Promise.resolve().then(() => {
          signal.throwIfAborted();
          unwatch = watchRegistration(() => { void stop().catch(() => {}); });
          return startWhenAvailable(start, options?.port, signal, startupWaitMs);
        }).catch(error => {
          unwatch?.();
          starting = undefined;
          throw error;
        });
      }
      await starting;
      return {};
    },
    stop,
  };
}
