// @magpie-community/page-cloudflare-tunnel — Cloudflare Tunnel in magpie's
// window: a page that shares local ports, by default behind a random
// trycloudflare.com address, and manages named tunnels, ingress, DNS, private
// routes and run settings when a domain is connected.
//
// Two parts, as a page plugin needs: magpie's Bun host loads this module and
// calls the default export's server(), which starts a loopback service; the
// page in magpie's window is sandboxed with connect-src 'none', so it
// navigates its frame to that service, which serves the real interface.
import { serve } from "./server.mjs"

let started = null

function start(options = {}) {
  if (!started) {
    started = serve(options)
      .then((info) => {
        console.log(`[cloudflare-tunnel] listening on http://127.0.0.1:${info.port}`)
        return info
      })
      .catch((e) => {
        console.error("[cloudflare-tunnel] could not start:", e?.message || e)
        return null
      })
  }
  return started
}

export default {
  id: "cloudflare-tunnel",
  server: async (input, options) => {
    const port = Number(options?.port)
    // Do not wait for the socket here: when an older host still holds the port
    // the bind retries for a while, and magpie gives a plugin 20s to load. The
    // page shows its own retry until the service answers.
    start({
      ...(options || {}),
      directory: input?.directory,
      port: Number.isFinite(port) && port > 0 ? port : undefined
    })
    return {}
  }
}

// `node server.mjs` (or bun) runs the same service outside magpie, for tests
// and for looking at the interface without the app.
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.CLOUDFLARE_TUNNEL_PORT) || 3498
  serve({ port }).then((info) => console.log(`cloudflare-tunnel on http://127.0.0.1:${info.port}/`))
}
