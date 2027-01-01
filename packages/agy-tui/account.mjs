import fs from "node:fs"
import path from "node:path"

// The account whose usage report is being read (usage.mjs). model-ids.mjs,
// a copy of agy-cli's, keeps the catalog it names a report's windows by
// under currentHome(), which in agy-cli is the account agy is on; here it
// is the account home being read, set only around the parse (inAccount),
// which runs to its end without waiting, so two accounts read at once never
// see each other's catalog.
let reading = null

export function currentHome() {
  return reading
}

export function inAccount(home, fn) {
  const was = reading
  reading = home
  try {
    return fn()
  } finally {
    reading = was
  }
}

// An account's agy keeps its sign-in in a file (agyEnv forces it):
// .gemini/antigravity-cli/antigravity-oauth-token in the account's home,
// and, since agy 1.5.30 signs in on its "unified" track, that name +
// "-unified", read while that name + "-unified-session", an empty flag, is
// there (agy's slottedTokenStorage; plugins#2578). Neither file there is
// signed out; one that can't be read is not.
const TOKEN = path.join(".gemini", "antigravity-cli", "antigravity-oauth-token")

// tokenFiles are the account's two sign-in files, the one agy reads first.
// It throws when the flag can't be looked at.
export function tokenFiles(home) {
  const legacy = path.join(home, TOKEN)
  const unified = legacy + "-unified"
  try {
    fs.statSync(legacy + "-unified-session")
    return [unified, legacy]
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
    return [legacy, unified]
  }
}

// readTokenText is the sign-in agy in home reads, or the other one where
// that file isn't there; it throws ENOENT when neither is, and any other
// error as it is.
export function readTokenText(home) {
  let missing
  for (const file of tokenFiles(home)) {
    try {
      return fs.readFileSync(file, "utf8")
    } catch (error) {
      if (error?.code !== "ENOENT") throw error
      missing = error
    }
  }
  throw missing
}

// signedIn is whether the account's home holds a sign-in file, on either
// track.
export function signedIn(home) {
  const legacy = path.join(home, TOKEN)
  return fs.existsSync(legacy) || fs.existsSync(legacy + "-unified")
}
