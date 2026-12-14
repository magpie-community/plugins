// A copy of packages/agy-cli/agy-version.mjs: a change to one goes to the other.
// Default-agent instructions and hooks were verified on agy 1.5.19.
export const MIN_AGY_VERSION = "1.5.19"

// agy 1.5.22 added `agy usage`, which reads the account quota without print
// mode. Older agy still needs `agy -p /usage`.
export const USAGE_SUBCOMMAND_AGY_VERSION = "1.5.22"

const parseVersion = value => /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value ?? "").trim())?.slice(1).map(Number)

export function agyHasUsageSubcommand(version) {
  const have = parseVersion(version)
  if (!have) return false
  const need = parseVersion(USAGE_SUBCOMMAND_AGY_VERSION)
  for (let i = 0; i < 3; i++) {
    if (have[i] > need[i]) return true
    if (have[i] < need[i]) return false
  }
  return true
}

export function agyTooOld(version) {
  const have = parseVersion(version)
  // An ACP peer can omit its version. Keep the existing handshake behavior.
  if (!have) return null
  const need = parseVersion(MIN_AGY_VERSION)
  for (let i = 0; i < 3; i++) {
    if (have[i] > need[i]) return null
    if (have[i] < need[i]) return `agy ${version} is older than ${MIN_AGY_VERSION}, the oldest version this plugin was checked on. Update agy.`
  }
  return null
}

// agy 1.5.0 added `agy acp --login`, the Google sign-in magpie runs. An
// agy before it has no acp and takes "acp" for a prompt: `Error: unexpected
// argument "acp".` then `Prompts are read only from -p/--print,
// -i/--prompt-interactive, or stdin, so this argument would have been
// ignored.` (wangmaoning on X, Intel Mac).
export const LOGIN_AGY_VERSION = "1.5.0"

// oldAgyError is what a sign-in on an agy too old for this plugin says:
// which agy, the version it needs, and the command that updates it. why is
// what was tried already, if anything.
export function oldAgyError(version = "", file = "", why = "") {
  const which = `${version ? `agy ${version}` : "this agy"}${file ? ` (${file})` : ""}`
  return `${which} is too old to sign in from magpie: the sign-in runs "agy acp --login", which came in agy ${LOGIN_AGY_VERSION}, ` +
    `and this plugin needs agy ${MIN_AGY_VERSION} or newer.${why ? ` ${why}.` : ""} Run "agy update" in a terminal, then sign in again.`
}
