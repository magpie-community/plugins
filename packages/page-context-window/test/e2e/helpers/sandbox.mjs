import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../../../lib/server.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(__dirname, "../../..");

const ISOLATED_ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "MAGPIE_CONFIG_DIR",
  "MAGPIE_CONTEXT_STATE_DIR",
  "ANTIGRAVITY_APP_DATA_DIR",
  "ANTIGRAVITY_BRAIN_DIR",
  "ANTIGRAVITY_ACTIVE_STATE",
  "PLUGIN_DATA",
];

export async function findFreePort() {
  return await new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

export async function rawHttpRequest({
  port,
  method = "GET",
  path = "/api/health",
  headers = {},
  body = null,
} = {}) {
  const hasEmptyHost = Object.entries(headers).some(
    ([k, v]) => k.toLowerCase() === "host" && String(v) === "",
  );
  if (hasEmptyHost) {
    return await new Promise((resolveReq, rejectReq) => {
      const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
        const extraLines = Object.entries(headers)
          .filter(([k]) => k.toLowerCase() !== "host")
          .map(([k, v]) => `${k}: ${v}`)
          .join("\r\n");
        const rawReq =
          `${method} ${path} HTTP/1.1\r\nHost: \r\nConnection: close\r\n` +
          (extraLines ? `${extraLines}\r\n` : "") +
          `\r\n` +
          (body ?? "");
        sock.write(rawReq);
      });
      const chunks = [];
      sock.on("data", (c) => chunks.push(c));
      sock.on("error", rejectReq);
      sock.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf-8");
        const sep = raw.indexOf("\r\n\r\n");
        const head = sep === -1 ? raw : raw.slice(0, sep);
        let text = sep === -1 ? "" : raw.slice(sep + 4);
        const statusMatch = head.match(/^HTTP\/\d\.\d\s+(\d+)/);
        const status = statusMatch ? Number(statusMatch[1]) : 0;
        if (/transfer-encoding:\s*chunked/i.test(head)) {
          let decoded = "";
          let pos = 0;
          while (pos < text.length) {
            const crlf = text.indexOf("\r\n", pos);
            if (crlf === -1) break;
            const size = Number.parseInt(text.slice(pos, crlf).trim(), 16);
            if (!Number.isFinite(size) || size <= 0) break;
            decoded += text.slice(crlf + 2, crlf + 2 + size);
            pos = crlf + 2 + size + 2;
          }
          text = decoded;
        }
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // ignore
        }
        resolveReq({ status, headers: {}, text, json });
      });
    });
  }

  return await new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // not json
          }
          resolveReq({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", rejectReq);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

function makeTranscriptStep({
  stepIndex = 1,
  type = "PLANNER_RESPONSE",
  model = "claude-sonnet-4-5-1m",
  inputTokens = 1000,
  cacheReadTokens = 4000,
  outputTokens = 300,
  createdAt = new Date().toISOString(),
  extra = {},
} = {}) {
  return {
    type,
    step_index: stepIndex,
    model,
    input_tokens: inputTokens,
    cache_read_tokens: cacheReadTokens,
    output_tokens: outputTokens,
    created_at: createdAt,
    ...extra,
  };
}

function makeUserInput(content = "Help refactor context gauge", createdAt = new Date().toISOString()) {
  return {
    type: "USER_INPUT",
    content: `<USER_REQUEST>\n${content}\n</USER_REQUEST>`,
    created_at: createdAt,
  };
}

export function createSandbox() {
  const sandboxRoot = mkdtempSync(join(tmpdir(), "mcw-e2e-"));
  const homeDir = join(sandboxRoot, "home");
  const magpieDir = join(sandboxRoot, "magpie");
  const stateDir = join(magpieDir, "context-window");
  const antigravityDir = join(sandboxRoot, "antigravity");
  const brainDir = join(antigravityDir, "brain");
  const pluginDataDir = join(antigravityDir, "plugin_data", "context-window");
  const activeStatePath = join(pluginDataDir, "active_state.json");

  mkdirSync(homeDir, { recursive: true });
  mkdirSync(magpieDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(brainDir, { recursive: true });
  mkdirSync(pluginDataDir, { recursive: true });

  const prevEnv = {};
  for (const key of ISOLATED_ENV_KEYS) {
    prevEnv[key] = process.env[key];
  }

  const sandboxEnvMap = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    MAGPIE_CONFIG_DIR: magpieDir,
    MAGPIE_CONTEXT_STATE_DIR: stateDir,
    ANTIGRAVITY_APP_DATA_DIR: antigravityDir,
    ANTIGRAVITY_BRAIN_DIR: brainDir,
    ANTIGRAVITY_ACTIVE_STATE: activeStatePath,
    PLUGIN_DATA: pluginDataDir,
  };

  for (const [k, v] of Object.entries(sandboxEnvMap)) {
    process.env[k] = v;
  }

  const servers = [];
  const httpServers = [];
  const childProcesses = [];
  let touchCounter = 0;

  function bumpFileMtime(filePath, explicitMs = null) {
    touchCounter += 1;
    const ms = explicitMs ?? Date.now() + touchCounter * 2000;
    const sec = ms / 1000;
    try {
      utimesSync(filePath, sec, sec);
    } catch {
      // ignore if file missing
    }
    return ms;
  }

  function env(extra = {}) {
    return {
      ...process.env,
      ...sandboxEnvMap,
      ...extra,
    };
  }

  function createCustomPluginRoot(configContent) {
    const customRoot = join(sandboxRoot, `plugin-root-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    mkdirSync(customRoot, { recursive: true });
    cpSync(join(PLUGIN_ROOT, "web"), join(customRoot, "web"), { recursive: true });
    cpSync(join(PLUGIN_ROOT, "page"), join(customRoot, "page"), { recursive: true });
    cpSync(join(PLUGIN_ROOT, "hud"), join(customRoot, "hud"), { recursive: true });
    const raw = typeof configContent === "string" ? configContent : JSON.stringify(configContent, null, 2);
    writeFileSync(join(customRoot, "config.json"), raw, "utf-8");
    return customRoot;
  }

  function writeUsageRows(rows, { append = false, rawLines = null, mtimeMs = null } = {}) {
    const usagePath = join(magpieDir, "usage.jsonl");
    const lines = rawLines
      ? rawLines
      : rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r)));
    const payload = lines.length ? `${lines.join("\n")}\n` : "";
    if (append && existsSync(usagePath)) {
      const prev = readFileSync(usagePath, "utf-8");
      writeFileSync(usagePath, prev + payload, "utf-8");
    } else {
      writeFileSync(usagePath, payload, "utf-8");
    }
    bumpFileMtime(usagePath, mtimeMs);
    return usagePath;
  }

  function writeLargeUsageFile(targetBytes = 700 * 1024, tailRows = [], { splitLineAtBoundary = true } = {}) {
    const usagePath = join(magpieDir, "usage.jsonl");
    const TAIL_BYTES = 512 * 1024;
    const tailText = tailRows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + (tailRows.length ? "\n" : "");
    const tailLen = Buffer.byteLength(tailText, "utf-8");

    const fillerObj = {
      t: "2026-11-29T10:00:00.000Z",
      agent: "filler-agent",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      served: "claude-sonnet-4-5",
      in: 100,
      cache_read: 900,
      cache_write: 0,
      out: 50,
      ms: 120,
      status: 200,
      ep: "/v1/messages",
      note: "x".repeat(120),
    };
    const fillerLine = `${JSON.stringify(fillerObj)}\n`;
    const fillerLineBytes = Buffer.byteLength(fillerLine, "utf-8");

    const headBudget = Math.max(targetBytes - tailLen, TAIL_BYTES + fillerLineBytes * 4);
    const repeatCount = Math.ceil(headBudget / fillerLineBytes);
    let headBuf = Buffer.from(fillerLine.repeat(repeatCount), "utf-8");

    if (splitLineAtBoundary) {
      // 确保 (totalBytes - TAIL_BYTES) 精确落在一行 JSON 的中间（非换行符处）
      const totalApprox = headBuf.length + tailLen;
      const boundaryOffset = totalApprox - TAIL_BYTES;
      if (headBuf[boundaryOffset] === 0x0a || headBuf[boundaryOffset - 1] === 0x0a) {
        const padLine = `${JSON.stringify({ ...fillerObj, note: "y".repeat(137) })}\n`;
        headBuf = Buffer.concat([Buffer.from(padLine, "utf-8"), headBuf]);
      }
    }

    const fullBuf = Buffer.concat([headBuf, Buffer.from(tailText, "utf-8")]);
    writeFileSync(usagePath, fullBuf);
    bumpFileMtime(usagePath);
    return {
      path: usagePath,
      size: statSync(usagePath).size,
      boundaryOffset: fullBuf.length - TAIL_BYTES,
    };
  }

  function deleteUsageFile() {
    rmSync(join(magpieDir, "usage.jsonl"), { force: true });
  }

  function getTranscriptPath(convId, { filename = "transcript.jsonl", useSystemLogsDir = true } = {}) {
    return useSystemLogsDir
      ? join(brainDir, convId, ".system_generated", "logs", filename)
      : join(brainDir, convId, "logs", filename);
  }

  function writeTranscript(
    convId,
    lines,
    { filename = "transcript.jsonl", useSystemLogsDir = true, mtimeMs = null } = {},
  ) {
    const tp = getTranscriptPath(convId, { filename, useSystemLogsDir });
    mkdirSync(dirname(tp), { recursive: true });
    const serialized = lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
    const payload = serialized.length ? `${serialized.join("\n")}\n` : "";
    writeFileSync(tp, payload, "utf-8");
    bumpFileMtime(tp, mtimeMs);
    return tp;
  }

  function writeLargeTranscript(
    convId,
    {
      targetBytes = 1600 * 1024,
      firstUserContent = "Large multi-turn refactoring session",
      tailSteps = [],
      filename = "transcript.jsonl",
      useSystemLogsDir = true,
      mtimeMs = null,
    } = {},
  ) {
    const tp = getTranscriptPath(convId, { filename, useSystemLogsDir });
    mkdirSync(dirname(tp), { recursive: true });

    const headLine = `${JSON.stringify(makeUserInput(firstUserContent))}\n`;
    const tailText = tailSteps.map((s) => (typeof s === "string" ? s : JSON.stringify(s))).join("\n") + (tailSteps.length ? "\n" : "");
    const fillerLine = `${JSON.stringify({
      type: "TOOL_OUTPUT",
      tool: "read_file",
      output: "A".repeat(1024),
    })}\n`;

    const neededMiddle = Math.max(0, targetBytes - Buffer.byteLength(headLine, "utf-8") - Buffer.byteLength(tailText, "utf-8"));
    const count = Math.ceil(neededMiddle / Buffer.byteLength(fillerLine, "utf-8"));
    const content = headLine + fillerLine.repeat(count) + tailText;
    writeFileSync(tp, content, "utf-8");
    bumpFileMtime(tp, mtimeMs);
    return { path: tp, size: statSync(tp).size };
  }

  function deleteTranscript(convId, { filename = "transcript.jsonl", useSystemLogsDir = true } = {}) {
    const tp = getTranscriptPath(convId, { filename, useSystemLogsDir });
    rmSync(tp, { force: true });
  }

  function writeActiveState(stateOrRaw) {
    mkdirSync(dirname(activeStatePath), { recursive: true });
    const content = typeof stateOrRaw === "string" ? stateOrRaw : JSON.stringify(stateOrRaw, null, 2);
    writeFileSync(activeStatePath, content, "utf-8");
    bumpFileMtime(activeStatePath);
    return activeStatePath;
  }

  function deleteActiveState() {
    rmSync(activeStatePath, { force: true });
  }

  function writeHudPid(content) {
    mkdirSync(stateDir, { recursive: true });
    const p = join(stateDir, "hud.pid");
    writeFileSync(p, String(content), "utf-8");
    return p;
  }

  function readHudPid() {
    const p = join(stateDir, "hud.pid");
    if (!existsSync(p)) return null;
    return readFileSync(p, "utf-8").trim();
  }

  function hudPosPath() {
    return join(stateDir, "hud_pos.json");
  }

  async function startPluginServer(opts = {}) {
    const srv = await startServer({
      port: 0,
      configDir: magpieDir,
      pluginRoot: opts.pluginRoot || PLUGIN_ROOT,
      options: opts.options || {},
      ...(opts.sessionToken ? { sessionToken: opts.sessionToken } : {}),
    });
    if (!srv.listening) {
      await srv.ready;
    }
    const baseUrl = `http://127.0.0.1:${srv.port}`;
    const handle = {
      ...srv,
      baseUrl,
      async fetchHtml(path = "/", headers = {}) {
        return fetch(`${baseUrl}${path}`, { headers });
      },
      async fetchApi(path, { method = "GET", token = srv.sessionToken, headers = {}, body = undefined } = {}) {
        const reqHeaders = { ...headers };
        if (token !== null && token !== undefined) {
          reqHeaders["X-CW-Token"] = token;
        }
        return fetch(`${baseUrl}${path.startsWith("/") ? path : `/${path}`}`, {
          method,
          headers: reqHeaders,
          body,
        });
      },
    };
    servers.push(handle);
    return handle;
  }

  async function spawnPlatformServer({ platform = "linux", customPluginRoot = null } = {}) {
    const script = `
      Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)}, configurable: true });
      const { startServer } = await import(${JSON.stringify(join(PLUGIN_ROOT, "lib", "server.mjs"))});
      const srv = await startServer({
        port: 0,
        configDir: ${JSON.stringify(magpieDir)},
        pluginRoot: ${JSON.stringify(customPluginRoot || PLUGIN_ROOT)},
      });
      console.log(JSON.stringify({ port: srv.port, sessionToken: srv.sessionToken }));
      process.stdin.resume();
      const shutdown = async () => { await srv.stop(); process.exit(0); };
      process.on("SIGTERM", shutdown);
      process.on("SIGINT", shutdown);
    `;
    const child = spawn(process.execPath, ["-e", script], {
      cwd: PLUGIN_ROOT,
      env: env(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    childProcesses.push(child);

    const info = await new Promise((resolveReady, rejectReady) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      const timer = setTimeout(() => {
        rejectReady(new Error(`spawnPlatformServer timeout; stdout=${stdoutBuf}; stderr=${stderrBuf}`));
      }, 10000);

      child.stdout.on("data", (chunk) => {
        stdoutBuf += chunk.toString("utf-8");
        const line = stdoutBuf.split("\n").find((l) => l.trim().startsWith("{"));
        if (line) {
          clearTimeout(timer);
          try {
            resolveReady(JSON.parse(line.trim()));
          } catch (err) {
            rejectReady(err);
          }
        }
      });
      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString("utf-8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`spawnPlatformServer exited early (${code}): ${stderrBuf}`));
      });
    });

    const baseUrl = `http://127.0.0.1:${info.port}`;
    return {
      port: info.port,
      sessionToken: info.sessionToken,
      baseUrl,
      child,
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        await new Promise((resolveStop) => {
          let settled = false;
          let fallbackTimer = null;
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            if (fallbackTimer) clearTimeout(fallbackTimer);
            child.off("exit", done);
            child.off("close", done);
            resolveStop();
          };
          child.once("exit", done);
          child.once("close", done);
          const killTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            fallbackTimer = setTimeout(done, 250);
          }, 2000);
          try {
            child.kill("SIGTERM");
          } catch {
            done();
          }
        });
      },
    };
  }

  async function spawnStandalone(freePort, extraEnv = {}) {
    const child = spawn(process.execPath, [join(PLUGIN_ROOT, "index.mjs"), "--standalone"], {
      cwd: PLUGIN_ROOT,
      env: env({ PORT: String(freePort), ...extraEnv }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    childProcesses.push(child);

    let stdout = "";
    let stderr = "";
    await new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => {
        rejectReady(new Error(`Standalone startup timeout. stdout=${stdout} stderr=${stderr}`));
      }, 10000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf-8");
        if (stdout.includes(`http://127.0.0.1:${freePort}`)) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf-8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Standalone exited with ${code}. stdout=${stdout} stderr=${stderr}`));
      });
    });

    return {
      port: freePort,
      baseUrl: `http://127.0.0.1:${freePort}`,
      stdout: () => stdout,
      stderr: () => stderr,
      child,
    };
  }

  async function startProxyServer(
    targetPort,
    prefix = "/_magpie/plugin/testtok/_magpie/service/",
    opts = {},
  ) {
    const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
    const capturedRequests = [];
    let delayMs = opts.delayMs || 0;
    let failStatus = opts.failStatus || 0;
    let hangForever = Boolean(opts.hangForever);

    const server = http.createServer(async (req, res) => {
      const reqUrl = req.url || "/";
      const pathname = reqUrl.split("?")[0];

      if (opts.enforceNullOrigin) {
        const origin = req.headers.origin;
        if (origin && origin !== "null") {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "proxy_forbidden_origin" }));
          return;
        }
      }

      if (!pathname.startsWith(normalizedPrefix)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "proxy_prefix_mismatch", pathname }));
        return;
      }

      const stripped = `/${reqUrl.slice(normalizedPrefix.length)}`;
      capturedRequests.push({
        method: req.method,
        url: reqUrl,
        strippedPath: stripped,
        headers: { ...req.headers },
      });

      if (hangForever) {
        return; // deliberately hold open for boot.js 5s timeout test
      }
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      if (failStatus > 0) {
        res.writeHead(failStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "proxy_upstream_error" }));
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;

      const forwardHeaders = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const low = k.toLowerCase();
        if (low === "host" || low === "cookie" || low === "content-length") continue;
        if (v !== undefined) forwardHeaders[k] = v;
      }
      forwardHeaders.host = `127.0.0.1:${targetPort}`;
      if (opts.forwardOrigin !== undefined) {
        if (opts.forwardOrigin === null) delete forwardHeaders.origin;
        else forwardHeaders.origin = opts.forwardOrigin;
      }

      const upstream = await fetch(`http://127.0.0.1:${targetPort}${stripped}`, {
        method: req.method,
        headers: forwardHeaders,
        body: req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" ? undefined : bodyBuf,
      });

      const outHeaders = {};
      upstream.headers.forEach((v, k) => {
        if (k.toLowerCase() !== "transfer-encoding") outHeaders[k] = v;
      });
      const respBuf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, outHeaders);
      res.end(respBuf);
    });

    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", rejectListen);
        resolveListen();
      });
    });

    const port = server.address().port;
    const handle = {
      port,
      prefix: normalizedPrefix,
      baseUrl: `http://127.0.0.1:${port}${normalizedPrefix}`,
      capturedRequests,
      setDelay(ms) {
        delayMs = ms;
      },
      setFailStatus(code) {
        failStatus = code;
      },
      setHang(flag) {
        hangForever = Boolean(flag);
      },
      close: () => new Promise((r) => server.close(() => r())),
    };
    httpServers.push(handle);
    return handle;
  }

  async function cleanup() {
    // 1. Kill any sandbox HUD PID if alive
    try {
      const pidStr = readHudPid();
      const pid = pidStr ? Number.parseInt(pidStr, 10) : 0;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, "SIGTERM");
          await new Promise((r) => setTimeout(r, 100));
          process.kill(pid, 0);
          process.kill(pid, "SIGKILL");
        } catch {
          // already dead
        }
      }
    } catch {
      // ignore
    }

    // 2. Kill spawned child processes
    for (const child of childProcesses) {
      if (child && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    await new Promise((r) => setTimeout(r, 50));
    for (const child of childProcesses) {
      if (child && child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }

    // 3. Stop HTTP/proxy servers
    for (const hs of httpServers) {
      try {
        await hs.close();
      } catch {
        // ignore
      }
    }
    for (const srv of servers) {
      try {
        await srv.stop();
      } catch {
        // ignore
      }
    }

    // 4. Restore environment
    for (const key of ISOLATED_ENV_KEYS) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key];
    }

    // 5. Remove temp sandbox dir
    try {
      rmSync(sandboxRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows handle release race
    }
  }

  return {
    sandboxRoot,
    homeDir,
    magpieDir,
    stateDir,
    antigravityDir,
    brainDir,
    pluginDataDir,
    activeStatePath,
    env,
    makeTranscriptStep,
    makeUserInput,
    createCustomPluginRoot,
    writeUsageRows,
    writeLargeUsageFile,
    deleteUsageFile,
    getTranscriptPath,
    writeTranscript,
    writeLargeTranscript,
    deleteTranscript,
    writeActiveState,
    deleteActiveState,
    writeHudPid,
    readHudPid,
    hudPosPath,
    startPluginServer,
    spawnPlatformServer,
    spawnStandalone,
    startProxyServer,
    cleanup,
  };
}
