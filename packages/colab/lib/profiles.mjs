import { createHash } from "node:crypto"
import { mkdirSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

// One Magpie account maps to one named Colab profile. Official
// google-colab-cli is a single login (one OS keyring slot, one ADC). The
// isolation here is the colab-ext / colab-api-multi idea — named profiles,
// each with its own credential and ADC directory — implemented by pointing
// the official CLI at Magpie-owned paths instead of a second OAuth stack.
//
//   <config>/magpie-colab/profiles/<slug>/
//     gcloud/          CLOUDSDK_CONFIG (ADC; never the machine-wide gcloud dir)
//     colab-cli/       --config sessions.json
//
// Two profile names therefore cannot share ADC or session files. A machine-wide
// CLOUDSDK_CONFIG / GOOGLE_APPLICATION_CREDENTIALS is stripped so it cannot
// leak another account's token into this one.

export const ADC_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/colaboratory",
].join(",")

export function home() {
  return process.env.HOME || process.env.USERPROFILE || homedir()
}

export function configRoot() {
  if (process.env.XDG_CONFIG_HOME) return process.env.XDG_CONFIG_HOME
  if (process.platform === "win32" && process.env.APPDATA) return process.env.APPDATA
  return join(home(), ".config")
}

export function profilesRoot(root) {
  return root ? resolve(root) : join(configRoot(), "magpie-colab", "profiles")
}

export function profileSlug(name) {
  const trimmed = String(name ?? "").trim()
  if (!trimmed || trimmed.length > 64 || trimmed === "." || trimmed === "..") {
    throw Object.assign(new Error("Profile name must be 1–64 characters and not \".\" or \"..\""), { status: 400, code: "bad_profile" })
  }
  if (/[\\/\0]/.test(trimmed) || trimmed.startsWith("-")) {
    throw Object.assign(new Error("Profile name cannot be a path or start with -"), { status: 400, code: "bad_profile" })
  }
  const slug = trimmed.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "profile"
  // Emails and punctuation collapse; a short hash of the original name keeps
  // work@x.com and work-x.com from sharing a directory.
  const hash = createHash("sha256").update(trimmed.toLowerCase()).digest("hex").slice(0, 8)
  return `${slug.slice(0, 40)}-${hash}`
}

export function validateProfileName(name, fallback = "default") {
  const trimmed = String(name ?? "").trim() || fallback
  profileSlug(trimmed)
  return trimmed
}

export function createProfile({ name, root } = {}) {
  const profile = validateProfileName(name)
  const slug = profileSlug(profile)
  const dir = join(profilesRoot(root), slug)
  const cloudsdkConfig = join(dir, "gcloud")
  const colabDir = join(dir, "colab-cli")
  mkdirSync(cloudsdkConfig, { recursive: true, mode: 0o700 })
  mkdirSync(colabDir, { recursive: true, mode: 0o700 })
  return {
    name: profile,
    slug,
    dir,
    cloudsdkConfig,
    colabDir,
    adcFile: join(cloudsdkConfig, "application_default_credentials.json"),
    sessionsFile: join(colabDir, "sessions.json"),
    sessionName: `magpie-${slug}`.slice(0, 48),
  }
}

// Environment for an official `colab` / `gcloud` subprocess of this profile.
// HOME is left alone so ~/.ssh still works for `colab ssh`. Credentials go
// only through CLOUDSDK_CONFIG, --config, and (when the file exists) ADC.
export function profileEnv(profile, { base = process.env, forGcloudLogin = false } = {}) {
  const env = { ...base }
  env.CLOUDSDK_CONFIG = profile.cloudsdkConfig
  // The official CLI's oauth2 path stores one token in the OS keyring
  // (service google-colab-cli). Nulling the backend forces the file fallback
  // under this profile's colab-cli dir if anyone invokes --auth oauth2; Magpie
  // itself pins --auth adc so the keyring is not the account store.
  env.PYTHON_KEYRING_BACKEND = "keyring.backends.null.Keyring"
  if (!forGcloudLogin && existsSync(profile.adcFile)) env.GOOGLE_APPLICATION_CREDENTIALS = profile.adcFile
  else delete env.GOOGLE_APPLICATION_CREDENTIALS
  // colab-ext, if the user installed it, honours COLAB_ACCOUNT; setting it to
  // the Magpie profile name keeps that stack from mixing accounts either.
  env.COLAB_ACCOUNT = profile.name
  return env
}

export function platformSupported() {
  return process.platform === "linux" || process.platform === "darwin"
}

export function unsupportedPlatformMessage() {
  return "google-colab-cli supports Linux and macOS only. Windows is out of this plugin's v1; attach a localhost /v1 tunnel from another machine, or run Magpie on Linux/macOS."
}
