import { startServer } from "../server.mjs"

// startWithRetry waits out a port a previous host is still holding: a
// restart starts the new service before the old one has let go of 3497. It
// is only a bind problem, so anything else fails at once.
async function startWithRetry(starter, options, tries = 80, delay = 100) {
  let last
  for (let i = 0; i < tries; i++) {
    let service
    try {
      service = await Promise.resolve(starter(options))
      return await service.ready
    } catch (error) {
      last = error
      try { service?.server?.close?.() } catch {}
      if (error?.code !== "EADDRINUSE" || i === tries - 1) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  throw last
}

export function createPlugin(starter = startServer) {
  let started = null
  return {
    id: "cache-ttl",
    server: async (_input, options = {}) => {
      if (!started) {
        const port = Number(options.port) > 0 ? Number(options.port) : 3497
        const attempt = startWithRetry(starter, { port, usageFile: options.usageFile || undefined, now: options.now })
          .then((bound) => {
            console.log(`[cache-ttl] listening on http://127.0.0.1:${bound}/`)
            return { ok: true, port: bound }
          })
          .catch((error) => {
            started = null
            throw error
          })
        started = attempt
      }
      return started
    },
  }
}
