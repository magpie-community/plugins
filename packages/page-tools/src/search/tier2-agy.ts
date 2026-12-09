import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { scrubSecrets } from "../config.ts";

export interface AgyTierConfig {
  enabled: boolean;
  minIntervalSec: number;
  maxPerHour: number;
  timeoutMs: number;
  cooldownMinutesOn429: number;
}

export interface AgySearchResult {
  backend: "agy";
  answer: string;
  sources: Array<{ title: string; url: string }>;
  model?: string;
  elapsedMs: number;
}

export class AgyRateLimitError extends Error {
  constructor(message: string, public retryAfterMs: number) {
    super(message);
    this.name = "AgyRateLimitError";
  }
}

export class AgyCircuitOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgyCircuitOpenError";
  }
}

export interface AgyCircuitState {
  circuitOpen: boolean;
  circuitReason: string;
  circuitSince: string | null;
  cooldownUntil: number;
  lastCallAt: number;
  callsThisHour: number[];
}

const state: AgyCircuitState = {
  circuitOpen: false,
  circuitReason: "",
  circuitSince: null,
  cooldownUntil: 0,
  lastCallAt: 0,
  callsThisHour: [],
};

export function getAgyCircuitState(): AgyCircuitState {
  return { ...state, callsThisHour: [...state.callsThisHour] };
}

export function resetAgyCircuit(): void {
  state.circuitOpen = false;
  state.circuitReason = "";
  state.circuitSince = null;
  state.cooldownUntil = 0;
}

export function resetAgyRateState(): void {
  resetAgyCircuit();
  state.lastCallAt = 0;
  state.callsThisHour = [];
}

export function tripAgyCircuit(reason: string): void {
  state.circuitOpen = true;
  state.circuitReason = scrubSecrets(reason).slice(0, 300);
  state.circuitSince = new Date().toISOString();
}

export function setAgyCooldown(untilEpochMs: number): void {
  state.cooldownUntil = untilEpochMs;
}

export function checkAgyRateLimits(cfg: AgyTierConfig, now = Date.now()): void {
  if (state.circuitOpen) {
    throw new AgyCircuitOpenError(
      `agy circuit breaker open since ${state.circuitSince}: ${state.circuitReason}. Reset it in the Control Panel.`,
    );
  }
  if (state.cooldownUntil > now) {
    throw new AgyRateLimitError(
      `agy cooling down until ${new Date(state.cooldownUntil).toISOString()} (429/quota)`,
      state.cooldownUntil - now,
    );
  }
  const minIntervalMs = cfg.minIntervalSec * 1000;
  const sinceLast = now - state.lastCallAt;
  if (state.lastCallAt > 0 && sinceLast < minIntervalMs) {
    throw new AgyRateLimitError(
      `agy minimum interval ${cfg.minIntervalSec}s not met (${Math.ceil((minIntervalMs - sinceLast) / 1000)}s remaining)`,
      minIntervalMs - sinceLast,
    );
  }
  state.callsThisHour = state.callsThisHour.filter((ts) => now - ts < 3600_000);
  if (state.callsThisHour.length >= cfg.maxPerHour) {
    const oldest = state.callsThisHour[0];
    const waitMs = oldest + 3600_000 - now;
    throw new AgyRateLimitError(
      `agy hourly cap ${cfg.maxPerHour}/h reached`,
      Math.max(1000, waitMs),
    );
  }
}

export function markAgyCall(now = Date.now()): void {
  state.lastCallAt = now;
  state.callsThisHour.push(now);
}

const TOS_PATTERNS = [
  /disabled in this account for violation of Terms of Service/i,
  /⚠[^\n]*disabled[^\n]*Terms of Service/i,
  /⚠\s*Verification Required/i,
  /PERMISSION_DENIED/i,
  /VALIDATION_REQUIRED/i,
];

const QUOTA_PATTERNS = [
  /429/,
  /quota/i,
  /credits? (are )?(low|exhausted)/i,
  /RESOURCE_EXHAUSTED/i,
];

export function classifyAgyNotice(text: string, cooldownMinutesOn429: number): "tos" | "quota" | null {
  if (!text) return null;
  for (const re of TOS_PATTERNS) {
    if (re.test(text)) {
      tripAgyCircuit(text.split("\n").find((l) => re.test(l)) || text.slice(0, 200));
      return "tos";
    }
  }
  for (const re of QUOTA_PATTERNS) {
    if (re.test(text)) {
      let waitMs = cooldownMinutesOn429 * 60 * 1000;
      const resetMatch = text.match(/(?:Resets in|reset after)\s*(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?/i);
      if (resetMatch && (resetMatch[1] || resetMatch[2])) {
        const hours = Number(resetMatch[1] || 0);
        const mins = Number(resetMatch[2] || 0);
        const parsedMs = (hours * 3600 + mins * 60) * 1000;
        if (parsedMs > 0) waitMs = parsedMs;
      }
      setAgyCooldown(Date.now() + waitMs);
      return "quota";
    }
  }
  return null;
}

export function defuseSlashCommand(text: string): string {
  return text.replace(/^(\s*)\//, "$1/⁠");
}

export interface AgyParsedSearch {
  summary: string;
  sources: Array<{ title: string; url: string }>;
}

export function pagesOfSearchWeb(output: string): AgyParsedSearch | null {
  if (!output) return null;
  if (!/The search for [\s\S]*? returned/.test(output)) return null;
  const sourcesIdx = output.indexOf("\nSources:");
  let summary: string;
  let sourcesBlock = "";
  if (sourcesIdx >= 0) {
    summary = output.slice(0, sourcesIdx).trim();
    sourcesBlock = output.slice(sourcesIdx + "\nSources:".length);
  } else {
    summary = output.trim();
  }
  const sources: Array<{ title: string; url: string }> = [];
  for (const line of sourcesBlock.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:\[\d+\]|\d+[.)])?\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
    if (m) {
      sources.push({ title: m[1].trim(), url: m[2] });
    } else {
      const bare = line.match(/^\s*(?:\[\d+\]|\d+[.)])\s*(https?:\/\/\S+)/);
      if (bare) {
        sources.push({ title: bare[1], url: bare[1] });
      }
    }
  }
  return { summary, sources };
}

function agyHome(dataDir: string): string {
  return path.join(dataDir, "home");
}

function agyTokenPath(dataDir: string): string {
  return path.join(agyHome(dataDir), ".gemini", "antigravity-cli", "antigravity-oauth-token");
}

export function agyBinaryPath(dataDir: string): string | null {
  const local = path.join(dataDir, "bin", "agy");
  if (fs.existsSync(local)) return local;
  if (process.env.AGY_PATH && fs.existsSync(process.env.AGY_PATH)) return process.env.AGY_PATH;
  const which = spawnSync("which", ["agy"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split("\n")[0];
  return null;
}

export interface AgyStatus {
  binaryInstalled: boolean;
  binaryPath: string | null;
  version: string | null;
  loggedIn: boolean;
  email: string | null;
  circuit: AgyCircuitState;
  loginPending: boolean;
}

function decodeJwtEmail(token: string): string | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

export function extractEmailFromTokenJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.id_token_email === "string" && parsed.id_token_email) {
      return parsed.id_token_email;
    }
    if (typeof parsed?.email === "string" && parsed.email) return parsed.email;
    const idToken = parsed?.id_token || parsed?.token?.id_token;
    if (typeof idToken === "string") {
      return decodeJwtEmail(idToken);
    }
  } catch {}
  return null;
}

export function getAgyStatus(dataDir: string): AgyStatus {
  const bin = agyBinaryPath(dataDir);
  let version: string | null = null;
  if (bin) {
    try {
      const out = spawnSync(bin, ["--version"], {
        encoding: "utf8",
        timeout: 8000,
        env: agyEnv(dataDir),
      });
      const text = `${out.stdout || ""}${out.stderr || ""}`.trim();
      const m = text.match(/(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/);
      version = m ? m[1] : text.split("\n")[0]?.slice(0, 60) || null;
    } catch {}
  }
  let email: string | null = null;
  let loggedIn = false;
  try {
    const raw = fs.readFileSync(agyTokenPath(dataDir), "utf8");
    loggedIn = raw.trim().length > 0;
    email = extractEmailFromTokenJson(raw);
  } catch {}
  return {
    binaryInstalled: Boolean(bin),
    binaryPath: bin,
    version,
    loggedIn,
    email,
    circuit: getAgyCircuitState(),
    loginPending: Boolean(pendingLogin),
  };
}

function agyEnv(dataDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: agyHome(dataDir),
    SSH_TTY: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
}

const DEFAULT_AGY_MANIFEST_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json";

export async function installAgyBinary(dataDir: string): Promise<{ version: string }> {
  const manifestUrl = (process.env.AGY_MANIFEST_URL || "").trim() || DEFAULT_AGY_MANIFEST_URL;
  const res = await fetch(manifestUrl, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`agy manifest HTTP ${res.status}`);
  const manifest = (await res.json()) as any;
  const downloadUrl = manifest?.url || manifest?.downloadUrl || manifest?.tarball;
  const expectedSha512 = manifest?.sha512 || manifest?.sha512sum || manifest?.hash;
  if (!downloadUrl || !expectedSha512) {
    throw new Error("agy manifest missing url/sha512 fields");
  }
  const tarball = await fetch(downloadUrl, { signal: AbortSignal.timeout(180000) });
  if (!tarball.ok) throw new Error(`agy tarball HTTP ${tarball.status}`);
  const buf = Buffer.from(await tarball.arrayBuffer());
  const actualSha512 = crypto.createHash("sha512").update(buf).digest("hex");
  if (actualSha512 !== String(expectedSha512).trim().toLowerCase()) {
    throw new Error("agy tarball sha512 mismatch");
  }
  const binDir = path.join(dataDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const tmpTar = path.join(binDir, `agy-${process.pid}.tar.gz`);
  fs.writeFileSync(tmpTar, buf);
  const tmpBin = path.join(binDir, `agy-${process.pid}.tmp`);
  // Extract to disk: the uncompressed binary is ~300 MiB, far beyond what a
  // piped stdout buffer can hold.
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-install-"));
  try {
    const listing = spawnSync("tar", ["-tzf", tmpTar], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (listing.status !== 0) {
      throw new Error("failed to list agy tarball contents");
    }
    const member = (listing.stdout || "").split(/\r?\n/).find((l) => /(?:^|\/)antigravity$/.test(l.trim()));
    if (!member) {
      throw new Error("antigravity binary member not found in tarball");
    }
    const untar = spawnSync("tar", ["-xzf", tmpTar, "-C", extractDir, member.trim()], { encoding: "utf8" });
    if (untar.status !== 0) {
      throw new Error(`failed to extract antigravity member: ${(untar.stderr || "").slice(0, 200)}`);
    }
    const extracted = path.join(extractDir, member.trim());
    if (!fs.existsSync(extracted) || fs.statSync(extracted).size === 0) {
      throw new Error("extracted antigravity binary missing or empty");
    }
    fs.copyFileSync(extracted, tmpBin);
    fs.chmodSync(tmpBin, 0o755);
    fs.renameSync(tmpBin, path.join(binDir, "agy"));
  } finally {
    try {
      fs.unlinkSync(tmpTar);
    } catch {}
    try {
      fs.rmSync(extractDir, { recursive: true, force: true });
    } catch {}
  }
  const ver = spawnSync(path.join(binDir, "agy"), ["--version"], {
    encoding: "utf8",
    timeout: 8000,
    env: agyEnv(dataDir),
  });
  if (ver.status !== 0) {
    throw new Error(`agy --version failed: ${(ver.stderr || "").slice(0, 200)}`);
  }
  const m = `${ver.stdout}${ver.stderr}`.match(/(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/);
  return { version: m ? m[1] : "unknown" };
}

interface PendingLogin {
  proc: ChildProcess;
  url: string;
  startedAt: number;
  stderrTail: string;
}

let pendingLogin: PendingLogin | null = null;

export function startAgyLogin(dataDir: string): Promise<{ url: string }> {
  if (pendingLogin) {
    cancelAgyLogin();
  }
  const bin = agyBinaryPath(dataDir);
  if (!bin) return Promise.reject(new Error("agy binary not installed"));
  fs.mkdirSync(agyHome(dataDir), { recursive: true });
  const proc = spawn(bin, ["acp", "--login"], {
    env: agyEnv(dataDir),
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const tail = { value: "" };
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      tail.value = (tail.value + text).slice(-4000);
      const m = tail.value.match(/https:\/\/accounts\.google\.com\/\S+/);
      if (m && !settled) {
        settled = true;
        pendingLogin = { proc, url: m[0], startedAt: Date.now(), stderrTail: tail.value };
        resolve({ url: m[0] });
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    proc.on("exit", (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`agy login exited (code ${code}) before producing a URL: ${tail.value.slice(-300)}`));
      }
      if (pendingLogin?.proc === proc) pendingLogin = null;
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill();
        } catch {}
        reject(new Error("timed out waiting for agy login URL"));
      }
    }, 20000);
    setTimeout(() => {
      if (pendingLogin?.proc === proc) {
        try {
          proc.kill();
        } catch {}
        pendingLogin = null;
      }
    }, 15 * 60 * 1000);
  });
}

export function finishAgyLogin(code: string, dataDir: string): Promise<AgyStatus> {
  const pending = pendingLogin;
  if (!pending) return Promise.reject(new Error("no pending agy login"));
  const input = code.trim();
  if (!input) return Promise.reject(new Error("empty login code"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          pending.proc.kill();
        } catch {}
        pendingLogin = null;
        reject(new Error("agy login finish timed out"));
      }
    }, 60000);
    pending.proc.on("exit", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingLogin = null;
      if (exitCode === 0 && fs.existsSync(agyTokenPath(dataDir))) {
        resolve(getAgyStatus(dataDir));
      } else {
        reject(new Error(`agy login failed (exit ${exitCode})`));
      }
    });
    try {
      pending.proc.stdin?.write(input + "\n");
      pending.proc.stdin?.end();
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}

export function cancelAgyLogin(): void {
  if (pendingLogin) {
    try {
      pendingLogin.proc.kill();
    } catch {}
    pendingLogin = null;
  }
}

export function logoutAgy(dataDir: string): void {
  cancelAgyLogin();
  try {
    fs.unlinkSync(agyTokenPath(dataDir));
  } catch {}
  resetAgyCircuit();
}

interface NdjsonWriter {
  send(msg: Record<string, unknown>): void;
}

function toolGatePath(): string {
  return path.join(path.dirname(new URL(import.meta.url).pathname), "tier2-tool-gate.mjs");
}

export function shSingleQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

export function buildToolGateCommand(gatePath: string): string {
  return `${shSingleQuote(process.execPath)} ${shSingleQuote(gatePath)} ${shSingleQuote("search_web")}`;
}

export function buildHooksJson(gatePath: string): string {
  return JSON.stringify({
    "magpie-agy-tool-gate": {
      PreToolUse: [
        {
          matcher: "*",
          hooks: [
            { type: "command", command: buildToolGateCommand(gatePath), timeout: 10 },
          ],
        },
      ],
    },
  });
}

const AGY_BUNDLED_SKILLS = [
  "agy-customizations",
  "antigravity-guide",
  "antigravity_guide",
  "automation",
  "conversations",
  "generative_ui",
  "mcp-app-development",
  "migrate-agent-settings",
  "migrate-workflows",
  "native_swarm",
  "permissioned-github",
  "plugin",
  "run-workflow",
  "swarm",
  "swarm_monitor",
  "swarm_narrator",
  "swarm_pane",
  "ui-plugin-navigation",
];

export function buildSkillsExcludeList(agyDir: string): string[] {
  const excluded = new Set(AGY_BUNDLED_SKILLS);
  try {
    for (const entry of fs.readdirSync(path.join(agyDir, "builtin", "skills"), { withFileTypes: true })) {
      if (entry.isDirectory()) excluded.add(entry.name);
    }
  } catch {}
  return [...excluded];
}

export async function searchAgy(query: string, count: number, cfg: AgyTierConfig, dataDir: string): Promise<AgySearchResult> {
  checkAgyRateLimits(cfg);
  const bin = agyBinaryPath(dataDir);
  if (!bin) throw new Error("agy binary not installed");
  if (!fs.existsSync(agyTokenPath(dataDir))) {
    throw new Error("agy not logged in (use Control Panel login flow)");
  }
  // No serialization: each query runs in its own isolated mkdtemp workspace and
  // child `agy acp` process, so concurrent calls are safe.
  markAgyCall();
  const started = Date.now();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-search-"));
  let sessionId: string | null = null;
  const agyDir = path.join(agyHome(dataDir), ".gemini", "antigravity-cli");
  try {
    fs.writeFileSync(
      path.join(workspace, "AGENTS.md"),
      "Call search_web once with the user's query, as it is. Then stop. Every other tool is turned off in this session.\n",
    );
    const agentsDir = path.join(workspace, ".agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "skills.json"),
      JSON.stringify({ exclude: buildSkillsExcludeList(agyDir) }),
    );
    fs.writeFileSync(path.join(agentsDir, "hooks.json"), buildHooksJson(toolGatePath()));

    const proc = spawn(bin, ["acp", "--include-default-customizations=false", "--disable-telemetry"], {
      cwd: workspace,
      env: agyEnv(dataDir),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let rpcId = 0;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    let stdoutBuf = "";
    let said = "";
    const toolOutputs: { completed: boolean; failed: boolean } = { completed: false, failed: false };

    const send: NdjsonWriter["send"] = (msg) => {
      proc.stdin?.write(JSON.stringify(msg) + "\n");
    };
    const callRpc = (method: string, params: Record<string, unknown>): Promise<any> => {
      const id = ++rpcId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ jsonrpc: "2.0", id, method, params });
      });
    };

    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || "agy rpc error"));
          else p.resolve(msg.result);
        } else if (msg.method === "session/update") {
          const update = msg.params?.update || msg.params;
          const kind = update?.sessionUpdate || update?.type;
          if (kind === "tool_call" || kind === "tool_call_update") {
            const name = update?.name || update?.toolName || update?.title || "";
            const status = update?.status || "";
            if (String(name).includes("search_web")) {
              if (status === "completed") toolOutputs.completed = true;
              if (status === "failed") toolOutputs.failed = true;
            }
          } else if (kind === "agent_message_chunk") {
            const text = update?.content?.text || update?.text || "";
            if (typeof text === "string") {
              said += text;
            }
          }
        } else if (msg.method === "session/request_permission") {
          if (msg.id !== undefined) {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "cancelled" } },
            });
          }
        }
      }
    });
    let stderrTail = "";
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-3000);
    });

    const noticeText = () => {
      const warnLines = said.split(/\r?\n/).filter((l) => l.trimStart().startsWith("⚠"));
      return warnLines.join("\n") + "\n" + stderrTail;
    };

    const killProc = () => {
      try {
        proc.kill("SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
      }, 3000);
    };

    const timeoutMs = cfg.timeoutMs;
    const deadline = started + timeoutMs;

    const result = await (async () => {
      await callRpc("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "magpie-agy-search", version: "0.1.0" },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
      });
      const session = await callRpc("session/new", { cwd: workspace, mcpServers: [] });
      sessionId = session?.sessionId || session?.session_id || null;
      if (!sessionId) throw new Error("agy session/new returned no sessionId");

      const models = session?.models?.availableModels || [];
      const modelIdOf = (m: any) => String(m?.modelId || m?.id || m?.name || "");
      let chosen: string | null = null;
      const flash = models.filter((m: any) => /flash/i.test(modelIdOf(m)));
      const rank = (m: any) => {
        const id = modelIdOf(m);
        if (/-minimal$/i.test(id)) return 0;
        if (/-low$/i.test(id)) return 1;
        return 2;
      };
      flash.sort((a: any, b: any) => rank(a) - rank(b));
      const pick = flash[0] || models[0];
      if (pick) {
        chosen = modelIdOf(pick);
        const current = session?.models?.currentModelId || session?.models?.current;
        if (current !== chosen) {
          await callRpc("session/set_model", { sessionId, modelId: chosen }).catch(() => {});
        }
      }

      const promptText = `search_web: ${defuseSlashCommand(query)}`;
      let promptEnded = false;
      const promptPromise = callRpc("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: promptText }],
      })
        .catch((err) => ({ error: err }))
        .then((r) => {
          promptEnded = true;
          return r;
        });

      let parsed: AgyParsedSearch | null = null;
      let gracePolls = 0;
      while (Date.now() < deadline) {
        const notice = classifyAgyNotice(noticeText(), cfg.cooldownMinutesOn429);
        if (notice === "tos") {
          throw new AgyCircuitOpenError(`agy disabled by Google ToS notice: ${state.circuitReason}`);
        }
        const brainDir = path.join(agyDir, "brain", sessionId, ".system_generated", "steps");
        try {
          const stepDirs = fs.readdirSync(brainDir).sort((a, b) => Number(b) - Number(a));
          for (const step of stepDirs) {
            const outFile = path.join(brainDir, step, "output.txt");
            if (fs.existsSync(outFile)) {
              const content = fs.readFileSync(outFile, "utf8");
              const p = pagesOfSearchWeb(content);
              if (p) {
                parsed = p;
                break;
              }
            }
          }
        } catch {}
        if (parsed) break;
        if (promptEnded) {
          gracePolls += 1;
          if (gracePolls > 5) break;
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        if (toolOutputs.failed && Date.now() - started > 5000) break;
        await new Promise((r) => setTimeout(r, 400));
      }

      if (sessionId) {
        send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
      }
      await Promise.race([promptPromise, new Promise((r) => setTimeout(r, 2000))]).catch(() => {});
      return parsed;
    })();

    killProc();

    const finalNotice = classifyAgyNotice(noticeText(), cfg.cooldownMinutesOn429);
    if (finalNotice === "tos" && !result) {
      throw new AgyCircuitOpenError(`agy disabled by Google ToS notice: ${state.circuitReason}`);
    }

    if (!result) {
      const errText = scrubSecrets((said + stderrTail).trim()).slice(0, 300);
      throw new Error(`agy search produced no search_web output${errText ? `: ${errText}` : ""}`);
    }

    const sources = result.sources.slice(0, Math.max(1, count));
    return {
      backend: "agy",
      answer: result.summary,
      sources,
      model: undefined,
      elapsedMs: Date.now() - started,
    };
  } finally {
    try {
      fs.rmSync(workspace, { recursive: true, force: true });
    } catch {}
    if (sessionId) {
      for (const p of [
        path.join(agyDir, "brain", sessionId),
        path.join(agyDir, "conversations", sessionId),
        path.join(agyDir, "conversations", `${sessionId}.json`),
      ]) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
        } catch {}
      }
    }
  }
}
