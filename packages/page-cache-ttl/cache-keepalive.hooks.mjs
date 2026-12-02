// Magpie gateway hook: keeps a cache-warm conversation's prompt cache alive
// by replaying its last request through the local gateway just before the
// vendor's TTL ends. The page beside this hook turns it on, shows what it is
// doing, and stores the settings and status in three prompt-free files.
//
// The bodies held for a replay are in memory only. Nothing here writes a
// prompt, an account, a key or a session to disk.

import {
  DEFAULT_SETTINGS,
  createKeeper,
  resolveGateway,
} from "./lib/keepalive.mjs"
import {
  keepalivePaths,
  observedLookup,
  readSettings,
  writeStatus,
} from "./lib/keepalive-files.mjs"

const paths = keepalivePaths(process.env)
const settingsFile = readSettings(paths.settings)
const settings = () => settingsFile() || DEFAULT_SETTINGS

const keeper = createKeeper({
  gateway: resolveGateway(process.env),
  settings,
  observed: observedLookup(paths.observed),
  status: (value) => {
    try { writeStatus(paths.status, value) } catch {}
  },
})

process.once?.("exit", () => keeper.stopAll())

export async function onRequest(body, ctx) {
  return keeper.onRequest(body, ctx)
}

export async function onResponse(reply, ctx) {
  return keeper.onResponse(reply, ctx)
}
