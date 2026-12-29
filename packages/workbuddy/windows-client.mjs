import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import sdk from "./shim/sdk.cjs"

export function windowsAppDirs(ai = false) {
  const custom = process.env.WORKBUDDY_APP_PATH?.trim()
  if (!ai && custom) return [custom]
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
  const name = ai ? "WorkBuddy AI" : "WorkBuddy"
  const roots = [
    join(local, "Programs", name),
    ...(!ai ? [join(local, "Programs", "WorkBuddy CN")] : []),
    join(process.env.ProgramFiles || "C:\\Program Files", name),
    join(local, name),
    join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", name),
  ]
  return roots.flatMap(root => [root, join(root, "versions", "5.13.2")])
}

export function windowsRuntime(fallbackShims) {
  const explicit = process.env.WORKBUDDY_TURING_SDK_DIR?.trim() || process.env.WORKBUDDY_SDK_PATH?.trim()
  const custom = process.env.WORKBUDDY_TURING_SHIM_DIR?.trim()
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
  const shims = custom ? [custom] : [join(local, "magpie-workbuddy-turing-shim"), ...fallbackShims]
  function candidate(dir) {
    const file = sdk.nativeFile(dir)
    return file ? { mode: "native", sdkDir: resolve(dir), nativeFile: file } : null
  }
  try {
    if (explicit) return candidate(explicit)
    let shim
    for (const dir of shims) {
      if (!existsSync(join(dir, "index.cjs"))) continue
      shim = candidate(dir)
      if (shim) break
    }
    if (custom) return shim || null
    if (shim && !process.env.WORKBUDDY_APP_PATH?.trim()) return shim
    for (const root of windowsAppDirs()) {
      const raw = candidate(join(root, "resources", "app.asar.unpacked", "native", "turing-sdk"))
      if (raw) return shim?.nativeFile === raw.nativeFile ? shim : raw
    }
  } catch {
    // 路径不可读或有多个候选二进制时，不能改选另一份安装。
    return null
  }
  return null
}

export function windowsWorkerEnv(rt) {
  const env = { TURING_NATIVE_FILE: rt.nativeFile, TURING_SDK_DIR: rt.sdkDir }
  // 不向 SDK 子进程转交宿主进程的凭据或 Node 预加载选项。
  for (const name of ["SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramData"]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}
