import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
let starting = null

const plugin = {
  id: "quota-expiry",
  server: async (_input, options = {}) => {
    if (!starting) {
      const value = Number(options.port)
      const port = Number.isInteger(value) && value > 0 && value < 65536 ? value : undefined
      starting = import(pathToFileURL(join(here, "server.mjs")).href)
        .then((module) => module.startServer({ port }))
        .then(({ port }) => ({ ok: true, port }))
        .catch((error) => {
          starting = null
          throw error
        })
    }
    return starting
  },
}

export default plugin

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  plugin.server().catch((error) => {
    console.error(`[quota-expiry] server not started: ${error?.message || error}`)
    process.exit(1)
  })
}
