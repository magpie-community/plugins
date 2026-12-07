import { spawn } from "node:child_process";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { overlaps } from "./config.mjs";
import { prepareWslProfile, wslInvocation } from "./wsl.mjs";

const messages = {
  auth: "Colab account authentication is unavailable; authenticate this isolated profile again",
  quota: "Colab account is out of compute units or rate limited",
  transient: "Colab is temporarily unavailable",
  command: "Colab command failed; remote execution may have started",
  local: "Local Colab executable or isolated profile is unavailable",
  parse: "Unrecognized Colab usage output; verify the supported CLI format",
  aborted: "Colab operation was cancelled",
};

export class ColabError extends Error {
  constructor(kind, retryAfterMs = 0) {
    super(messages[kind] ?? messages.command);
    this.name = "ColabError";
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

export function classifyFailure(stderr, now = Date.now()) {
  const retry = stderr.match(/retry-after\s*:\s*([^\r\n]+)/i)?.[1]?.trim();
  const retryAfterMs = retry
    ? (/^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now)
    : 0;
  const delay = Number.isFinite(retryAfterMs) ? Math.max(0, retryAfterMs) : 0;
  if (/\b401\b|invalid_grant|unauthenticated|invalid (?:authentication|credentials|token)|no valid default credentials|defaultcredentialserror|could not automatically determine credentials|application_default_credentials\.json.*(?:not found|does not exist)/i.test(stderr)) {
    return new ColabError("auth");
  }
  if (/\b429\b|resource_exhausted|quota (?:exceeded|exhausted)|(?:insufficient|exhausted|no|out of) compute units|compute units.*(?:exhausted|insufficient)/i.test(stderr)) {
    return new ColabError("quota", delay);
  }
  if (/\b(?:403|500|502|503|504)\b|connectionerror|connection (?:reset|refused)|timed? out|timeout|service unavailable|temporarily unavailable/i.test(stderr)) {
    return new ColabError("transient", delay);
  }
  return new ColabError("command");
}

export function parseUsage(stdout) {
  const clean = stdout.replace(/\x1b\[[0-9;]*m/g, "");
  const balance = clean.match(/^Current balance:\s*(-?\d+(?:\.\d+)?) compute units\s*$/m);
  const rate = clean.match(/^Usage rate:\s*(\d+(?:\.\d+)?)\/hr\s*$/m);
  const assignments = clean.match(/^Active assignments:\s*(\d+)\s*$/m);
  if (!balance || !rate || !assignments) throw new ColabError("parse");
  const result = {
    balance: Number(balance[1]),
    consumptionRateHourly: Number(rate[1]),
    activeAssignments: Number(assignments[1]),
  };
  if (Object.values(result).some((value) => !Number.isFinite(value))) {
    throw new ColabError("parse");
  }
  return result;
}

export function accountEnvironment(account, parent = process.env) {
  return {
    PATH: parent.PATH ?? (process.platform === "win32" ? parent.Path : undefined) ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: account.home,
    ...(process.platform === "win32" ? {
      USERPROFILE: account.home,
      APPDATA: join(account.home, "AppData", "Roaming"),
      LOCALAPPDATA: join(account.home, "AppData", "Local"),
      TEMP: join(account.home, ".cache"),
      TMP: join(account.home, ".cache"),
      SystemRoot: parent.SystemRoot ?? parent.SYSTEMROOT ?? "C:\\Windows",
      WINDIR: parent.SystemRoot ?? parent.SYSTEMROOT ?? "C:\\Windows",
    } : {}),
    XDG_CONFIG_HOME: join(account.home, ".config"),
    XDG_CACHE_HOME: join(account.home, ".cache"),
    XDG_DATA_HOME: join(account.home, ".local", "share"),
    CLOUDSDK_CONFIG: join(account.home, ".config", "gcloud-runtime"),
    GOOGLE_APPLICATION_CREDENTIALS: join(account.home, ".config", "gcloud", "application_default_credentials.json"),
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    TERM: "dumb",
    PYTHONUNBUFFERED: "1",
  };
}

async function ensurePrivateDirectory(directory) {
  let ancestor = resolve(directory);
  while (true) {
    try {
      if ((await lstat(ancestor)).isSymbolicLink()) throw new ColabError("local");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const created = await mkdir(directory, { recursive: true, mode: 0o700 });
  const metadata = await lstat(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink() ||
      (process.platform !== "win32" && (metadata.mode & 0o077) !== 0) ||
      (process.getuid && metadata.uid !== process.getuid())) {
    throw new ColabError("local");
  }
  return { path: directory, created: created !== undefined };
}

export async function prepareProfile(account) {
  const directories = [await ensurePrivateDirectory(account.home)];
  if (overlaps(await realpath(account.home), await realpath(homedir()))) {
    throw new ColabError("local");
  }
  const suffixes = [".config", ".config/gcloud", ".config/gcloud-runtime", ".config/colab-cli", ".cache", ".local", ".local/share"];
  if (process.platform === "win32") suffixes.push("AppData", "AppData/Roaming", "AppData/Local");
  for (const suffix of suffixes) {
    directories.push(await ensurePrivateDirectory(join(account.home, suffix)));
  }
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
    await runProcess(join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", fileURLToPath(new URL("./windows-profile.ps1", import.meta.url)),
    ], {
      env: { SystemRoot: systemRoot, WINDIR: systemRoot },
      cwd: account.home,
      stdin: JSON.stringify(directories),
      timeoutMs: 8000,
    }).catch(() => { throw new ColabError("local"); });
  }
}

export function runProcess(executable, args, { env, cwd, stdin = "", signal, timeoutMs, maxBytes = 1_048_576 }) {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(new ColabError("aborted"));
    let child;
    let failure;
    let bytes = 0;
    const stdout = [];
    const stderr = [];
    let killTimer;
    const terminate = (error) => {
      if (failure) return;
      failure = error;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
      killTimer.unref();
    };
    try {
      if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable)) {
        return reject(new ColabError("local"));
      }
      const javascript = [".mjs", ".cjs", ".js"].includes(extname(executable).toLowerCase());
      child = spawn(javascript ? process.execPath : executable, javascript ? [executable, ...args] : args, {
        env, cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      return reject(new ColabError("local"));
    }
    const timeout = setTimeout(() => terminate(new ColabError("transient")), timeoutMs);
    const abort = () => terminate(new ColabError("aborted"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (target) => (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) terminate(new ColabError("command"));
      else target.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.stdin.on("error", () => {});
    child.on("error", () => { failure = new ColabError("local"); });
    child.on("close", (code) => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      if (failure) return reject(failure);
      const result = { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
      if (code !== 0) return reject(classifyFailure(result.stderr));
      resolveResult(result);
    });
    child.stdin.end(stdin);
  });
}

export class ColabCli {
  constructor(config, { run = runProcess, prepare } = {}) {
    this.config = config;
    this.run = run;
    this.prepare = prepare ?? (config.wsl
      ? (account, context) => prepareWslProfile(account, config, run, context)
      : prepareProfile);
  }

  async invoke(account, command, { code, signal, timeoutMs }) {
    signal?.throwIfAborted();
    try {
      await this.prepare(account, { signal, timeoutMs });
      if (!this.config.wsl && this.config.colabAuth === "oauth2") {
        const credential = await lstat(join(account.home, ".config", "colab-cli", "token.json"))
          .catch((error) => {
            if (error.code === "ENOENT") throw new ColabError("auth");
            throw error;
          });
        if (!credential.isFile() || credential.isSymbolicLink()) throw new ColabError("local");
      }
    } catch (error) {
      if (signal?.aborted || error.kind === "aborted") throw new ColabError("aborted");
      if (error.kind === "auth") throw error;
      throw new ColabError("local");
    }
    signal?.throwIfAborted();
    const paths = this.config.wsl ? posix : { join };
    const args = [
      "--auth", this.config.colabAuth,
      "--config", paths.join(account.home, ".config", "colab-cli", "sessions.json"),
      ...command,
    ];
    if (this.config.wsl) {
      const invocation = wslInvocation(account, this.config, args, timeoutMs);
      return this.run(invocation.executable, invocation.args, {
        env: invocation.env, stdin: code, signal, timeoutMs,
      });
    }
    return this.run(this.config.colabExecutable, args, {
      env: accountEnvironment(account),
      cwd: account.home,
      stdin: code,
      signal,
      timeoutMs,
    });
  }

  async usage(account, { signal } = {}) {
    const result = await this.invoke(account, ["usage"], { signal, timeoutMs: this.config.probeTimeoutMs });
    return parseUsage(result.stdout);
  }

  async execute(account, { code, session, signal }) {
    const result = await this.invoke(account, ["exec", "--session", session], {
      code, signal, timeoutMs: this.config.executionTimeoutMs,
    });
    return { output: result.stdout };
  }
}
