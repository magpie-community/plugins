import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export function magpieConfigDir(env = process.env, cwd = process.cwd(), home = os.homedir()) {
  if (env.MAGPIE_CONFIG_DIR) return env.MAGPIE_CONFIG_DIR
  try {
    if (cwd && (existsSync(path.join(cwd, "usage.jsonl")) || existsSync(path.join(cwd, "plugins.json")) || existsSync(path.join(cwd, "providers.json")))) return cwd
  } catch {}
  if (env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)) return path.join(env.XDG_CONFIG_HOME, "magpie")
  return path.join(home, ".config", "magpie")
}

export function usageLog(options = {}, env = process.env, configDir = magpieConfigDir(env)) {
  return options.usageFile || env.USAGE_JSONL || path.join(configDir, "usage.jsonl")
}
