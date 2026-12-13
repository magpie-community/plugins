import { randomBytes } from "node:crypto";
import { constants, promises as filesystem } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { loopbackFetch } from "./loopback.mjs";
import { combineSignals } from "./signals.mjs";

const OWNER_FILE = "service-owner.json";
const REGISTRY = Symbol.for("magpie-pelican-bench.service-lifecycle.v1");
const hex = (value, length) => typeof value === "string" && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
const pid = (value) => Number.isSafeInteger(value) && value > 0;
export const stoppedError = () => Object.assign(new Error("鹈鹕服务已退役或启动已取消。"), { name: "AbortError" });

export function identityOf(runtime = process) {
  return { instanceId: randomBytes(16).toString("hex"), controlToken: randomBytes(32).toString("hex"),
    // Process launch time, not the delayed plugin activation time: an old host
    // that finishes init late must not retire a more recently started host.
    generation: { at: Math.floor(performance.timeOrigin), nonce: randomBytes(16).toString("hex") }, pid: runtime.pid, parentPid: runtime.ppid };
}

export function validCandidate(value) {
  return value && hex(value.instanceId, 32) && pid(value.pid) && pid(value.parentPid)
    && Number.isSafeInteger(value.generation?.at) && value.generation.at > 0 && hex(value.generation.nonce, 32);
}

export function newerThan(candidate, owner) {
  return candidate.generation.at > owner.generation.at || (candidate.generation.at === owner.generation.at
    && candidate.generation.nonce > owner.generation.nonce);
}

// This file is a private local capability, not a page token or an authentication
// boundary against other plugins running as the same OS user. Only a bound owner
// writes it; retirees leave it in place to avoid unlinking a newer owner's file.
export async function publishOwner(dataDir, identity, port) {
  if (!dataDir) return;
  await filesystem.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await filesystem.chmod(dataDir, 0o700);
  const temporary = join(dataDir, `${OWNER_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let file;
  try {
    file = await filesystem.open(temporary, "wx", 0o600);
    await file.writeFile(`${JSON.stringify({ ...identity, port })}\n`);
    await file.sync();
    await file.close();
    file = null;
    await filesystem.rename(temporary, join(dataDir, OWNER_FILE));
  } finally {
    await file?.close().catch(() => {});
    await filesystem.unlink(temporary).catch(() => {});
  }
}

export async function requestHandover({ dataDir, port, identity, signal }) {
  if (!dataDir || !port) return;
  let owner;
  let file;
  try {
    file = await filesystem.open(join(dataDir, OWNER_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 2048 || (stat.mode & 0o077)) return;
    owner = JSON.parse(await file.readFile("utf8"));
  } catch { return; }
  finally { await file?.close().catch(() => {}); }
  if (!validCandidate(owner) || !hex(owner.controlToken, 64) || owner.port !== port
    || owner.parentPid !== identity.parentPid || owner.instanceId === identity.instanceId) return;
  if (!newerThan(identity, owner)) {
    throw Object.assign(stoppedError(), { code: "SERVICE_SUPERSEDED" });
  }
  // Never use a URL from disk: this request can only reach the occupied loopback
  // port. A stale record or an unrelated service cannot authorize a takeover.
  const requestLifetime = combineSignals([signal, AbortSignal.timeout(1500)]);
  try {
    const response = await loopbackFetch(`http://127.0.0.1:${port}/internal/handover`, { method: "POST", redirect: "error",
      headers: { "content-type": "application/json", "x-pelican-control": owner.controlToken },
      body: JSON.stringify({ receiver: owner.instanceId, instanceId: identity.instanceId, generation: identity.generation,
        pid: identity.pid, parentPid: identity.parentPid }),
      signal: requestLifetime.signal });
    await response.body?.cancel();
    if (response.status === 409) throw Object.assign(stoppedError(), { code: "SERVICE_SUPERSEDED" });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error.code === "SERVICE_SUPERSEDED") throw error;
    // Legacy versions and foreign listeners are never killed or assumed ours.
  } finally { requestLifetime.dispose(); }
}

export function abortable(work, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function waitForRetry(signal, delay = 1000) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delay);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    // This awaited timer is startup work, not an idle background schedule. It
    // must keep Node alive even when a failed listen left no other handles.
  });
}

export function createBootstrap({ startServer, options, runtime = process, logger = console,
  timers = { setTimeout, clearTimeout }, predecessor = Promise.resolve() }) {
  const controller = new AbortController();
  const identity = identityOf(runtime);
  let stopped = false;
  let starting;
  let info;
  let retry;
  let stopping;
  const input = runtime.stdin;
  const retire = () => { void stop().catch(() => logger.error("[pelican-lab] 旧实例清理未完成，请检查插件数据目录权限。")); };
  function stop() {
    if (stopping) return stopping;
    stopped = true;
    controller.abort(stoppedError());
    if (retry) timers.clearTimeout(retry);
    retry = null;
    input?.removeListener?.("end", retire);
    input?.removeListener?.("close", retire);
    stopping = Promise.resolve(starting).then(() => info?.close());
    return stopping;
  }
  function ensure() {
    if (stopped || starting) return;
    starting = Promise.resolve(predecessor).then(() => {
      if (stopped) throw stoppedError();
      return startServer({ ...options, bindTries: 30, signal: controller.signal, identity });
    }).then(async (value) => {
      info = value;
      if (stopped) await info.close();
      else logger.log(`[pelican-lab] listening on 127.0.0.1:${info.port}`);
    }).catch((error) => {
      if (stopped) return;
      if (error.code === "SERVICE_SUPERSEDED") { void stop(); return; }
      logger.error(`[pelican-lab] ${error.message}`);
      retry = timers.setTimeout(() => { retry = null; starting = null; ensure(); }, 5000);
      retry.unref?.();
    });
  }
  // The actual Magpie host has no plugin-disposal hook. Its stdin EOF marks
  // retirement, even if unrelated pending RPCs prevent the host from exiting.
  // Observe only: never read/resume/close stdin or exit the shared process.
  input?.once?.("end", retire);
  input?.once?.("close", retire);
  if (input?.readableEnded || input?.destroyed) retire();
  else ensure();
  return { stop };
}

export function activate({ revision, startServer, options }) {
  const registry = globalThis[REGISTRY] ||= new Map();
  const previous = registry.get(options.dataDir);
  if (previous?.revision === revision && previous.port === options.port) return;
  const predecessor = previous?.bootstrap.stop();
  const bootstrap = createBootstrap({ startServer, options, predecessor });
  registry.set(options.dataDir, { revision, port: options.port, bootstrap });
}
