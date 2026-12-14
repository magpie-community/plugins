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
