// fakeGrok puts a fake Grok Build in bin that runs on every OS (plugins#1773):
// bun under grok's name, a symlink to the bun running the tests (a hard
// link on Windows, else a copy), so `grok models` is `bun models`, running
// the script `models` in the folder the plugin runs it in (the one above
// the account's home). models is JavaScript, given here as the body of a
// script that has fs, path, home (GROK_HOME), fake (FAKE_GROK), count()
// (this run's number, counted in home/runs), renew(n), which writes token
// tok-n good until later in home/auth.json, due(), whether the real CLI
// would renew the token in home now, sleep(ms), and fail(said), which
// writes said to stderr and exits 1.
//
// due is what every real build does (1.0.50 to 1.0.97, plugins#1778): a
// token is renewed only within GROK_AUTH_EARLY_INVALIDATION_SECS (300
// unless set) of its expires_at, and any time when it has none.
//
// It is never a file written here and then run: on macOS the first run of
// a file just written waits for the system's scan of it, which took 4-15s
// on a busy machine (#65). bun is scanned already, and models is read,
// never run as a program. `grok --version` is bun's own version.
import { copyFileSync, linkSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export function fakeGrok(bin, dir, later, body) {
  if (process.platform === "win32") {
    const exe = join(bin, "grok.exe")
    try {
      linkSync(process.execPath, exe)
    } catch {
      copyFileSync(process.execPath, exe)
    }
  } else symlinkSync(process.execPath, join(bin, "grok"))
  writeFileSync(
    join(dir, "models"),
    `const fs = require("fs"), path = require("path")
const home = process.env.GROK_HOME, fake = process.env.FAKE_GROK
const count = () => {
  const f = path.join(home, "runs")
  let n = 0
  try { n = Number(fs.readFileSync(f, "utf8").trim() || 0) } catch {}
  fs.writeFileSync(f, String(n + 1))
  return n + 1
}
const due = () => {
  let all = {}
  try { all = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8")) } catch {}
  const c = Object.values(all)[0]
  const end = Date.parse(c?.expires_at ?? "")
  const early = Number(process.env.GROK_AUTH_EARLY_INVALIDATION_SECS ?? 300)
  return !Number.isFinite(end) || end - Date.now() <= early * 1000
}
const renew = (n) => fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ a: { key: "tok-" + n, email: "g@x.ai", expires_at: ${JSON.stringify(later)} } }))
const sleep = (ms) => Bun.sleepSync(ms)
const fail = (said) => { if (said) process.stderr.write(said + "\\n"); process.exit(1) }
${body}
`,
  )
}
