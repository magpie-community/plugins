// Installs vibe-acp where the machine has none: Mistral's own release
// build of it (github.com/mistralai/mistral-vibe, the vibe-acp-<os>-<cpu>
// archives each release carries), at a pinned version and checked against
// its pinned SHA-256, unpacked into the plugin's own folder. magpie's
// sign-in runs it (auth.cli) when no vibe-acp is found, so a machine
// without uv gets one too. A user who has their own (uv tool install
// mistral-vibe) keeps it: findVibeAcp takes that first.
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { dataDir, exeName, ownVibeAcpPath, VIBE_VERSION } from "./platform.mjs"

export const VIBE_MANUAL = "uv tool install mistral-vibe"
const RELEASES = `https://github.com/mistralai/mistral-vibe/releases/download/v${VIBE_VERSION}/`

// The release's archives and their SHA-256, as GitHub lists them for
// v3.2.0 (checked against a download of the darwin-aarch64 one).
export const ASSETS = {
  "darwin-arm64": { name: `vibe-acp-darwin-aarch64-${VIBE_VERSION}.tar.gz`, sha256: "3427003aa8d6a06c9a65b0d4e438187f0ac7aabe0d0eb5441fe78005d928eaf2" },
  "darwin-x64": { name: `vibe-acp-darwin-x86_64-${VIBE_VERSION}.tar.gz`, sha256: "0723dcde2562131381fcc9229b47f7e51948c0b275aa348d5928dea35b5e411b" },
  "linux-arm64": { name: `vibe-acp-linux-aarch64-${VIBE_VERSION}.tar.gz`, sha256: "e3293694474efe4a69226f29c3237cd6646a50f1ee9b87a5a5989dce694d08a0" },
  "linux-x64": { name: `vibe-acp-linux-x86_64-${VIBE_VERSION}.tar.gz`, sha256: "ce794df91ba1ec189369e85405500424965c356104e0ba20e6ac865196565777" },
  "win32-x64": { name: `vibe-acp-windows-x86_64-${VIBE_VERSION}.zip`, sha256: "3debbd8bb287560f60cadef656aeab93d2b8bbfe60e1cf2f7a1569aaa04f0f00" },
}

export function assetFor(platform = process.platform, arch = process.arch) {
  return ASSETS[`${platform}-${arch}`] ?? null
}

// releaseBase is where the archives are fetched; VIBE_BRIDGE_INSTALL_BASE
// points it at a test's own server.
function releaseBase(env = process.env) {
  const base = (env.VIBE_BRIDGE_INSTALL_BASE || "").trim()
  return base ? base.replace(/\/?$/, "/") : RELEASES
}

function run(file, args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, signal })
    let err = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (c) => { err = (err + c).slice(-2000) })
    child.on("error", reject)
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} ${args[0]} failed (${code}): ${err.trim().split("\n").pop() || ""}`)))
  })
}

// installVibeAcp downloads, checks and unpacks vibe-acp; the path of the
// one it installed. The archive is unpacked beside its final folder and
// renamed over it, so a half-unpacked copy is never run.
export async function installVibeAcp({ signal, env = process.env } = {}) {
  const asset = assetFor()
  if (!asset) throw new Error(`Mistral builds no vibe-acp for ${process.platform} ${process.arch}: run \`${VIBE_MANUAL}\` instead`)
  const url = releaseBase(env) + asset.name
  let res
  try {
    res = await fetch(url, { signal, redirect: "follow" })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`couldn't download vibe-acp: ${error?.message || error}`)
  }
  if (!res.ok) throw new Error(`downloading vibe-acp answered ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const sum = createHash("sha256").update(bytes).digest("hex")
  if (sum !== asset.sha256) throw new Error("the vibe-acp download isn't the release Mistral published (its SHA-256 differs): nothing was installed")
  const root = dataDir(env)
  fs.mkdirSync(root, { recursive: true })
  const final = path.dirname(ownVibeAcpPath(env))
  const tag = randomBytes(6).toString("hex")
  const archive = path.join(root, `.download-${tag}-${asset.name}`)
  const staging = path.join(root, `.unpack-${tag}`)
  try {
    fs.writeFileSync(archive, bytes)
    fs.mkdirSync(staging)
    // tar unpacks both: bsdtar, which Windows 10 and later ship, reads zip
    await run("tar", ["-xf", archive, "-C", staging], signal)
    const exe = path.join(staging, exeName())
    if (!fs.existsSync(exe)) throw new Error("the vibe-acp archive has no vibe-acp in it")
    if (process.platform !== "win32") fs.chmodSync(exe, 0o755)
    fs.rmSync(final, { recursive: true, force: true })
    fs.renameSync(staging, final)
  } finally {
    fs.rmSync(archive, { force: true })
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return ownVibeAcpPath(env)
}
