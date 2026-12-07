import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeOptions } from "../src/config.mjs";
import {
  accountEnvironment, classifyFailure, ColabCli, ColabError,
  parseUsage, prepareProfile, runProcess,
} from "../src/colab.mjs";

const output = "Current balance: 12.50 compute units\nUsage rate: 1.20/hr\nActive assignments: 2\n";

test("parse actual official CLI usage display including negative balances", () => {
  assert.deepEqual(parseUsage(`notice\n\x1b[32m${output}\x1b[0m`), {
    balance: 12.5, consumptionRateHourly: 1.2, activeAssignments: 2,
  });
  assert.equal(parseUsage(output.replace("12.50", "-1.00")).balance, -1);
});

test("unknown or incomplete usage fails closed instead of assuming free capacity", () => {
  for (const text of ["", "Current balance: 5 compute units", '{"balance":10}', output.replace("12.50", "NaN")]) {
    assert.throws(() => parseUsage(text), { kind: "parse" });
  }
});

for (const [stderr, kind] of [
  ["HTTP 429", "quota"],
  ["RESOURCE_EXHAUSTED", "quota"],
  ["quota exceeded", "quota"],
  ["Insufficient compute units", "quota"],
  ["401 unauthorized", "auth"],
  ["invalid_grant", "auth"],
  ["No valid default credentials found", "auth"],
  ["File /mock/application_default_credentials.json was not found", "auth"],
  ["HTTP 403 Forbidden", "transient"],
  ["503 Service unavailable", "transient"],
  ["ConnectionError", "transient"],
  ["request timed out", "transient"],
  ["SyntaxError: invalid syntax", "command"],
]) {
  test(`classify ${stderr}`, () => assert.equal(classifyFailure(stderr).kind, kind));
}

test("Retry-After supports seconds and HTTP dates without exposing stderr", () => {
  assert.equal(classifyFailure("429\nRetry-After: 12").retryAfterMs, 12000);
  assert.equal(classifyFailure("503\nRetry-After: Thu, 01 Jan 1970 00:00:20 GMT", 10000).retryAfterMs, 10000);
  assert.equal(classifyFailure("429\nRetry-After: garbage").retryAfterMs, 0);
  assert.equal(classifyFailure("429 synthetic-private-string").message.includes("synthetic-private-string"), false);
});

test("environment isolates ADC, home and config and drops inherited secrets and keyring", () => {
  const env = accountEnvironment({ home: "/mock/a" }, {
    PATH: "/bin", GOOGLE_APPLICATION_CREDENTIALS: "/mock/wrong",
    GOOGLE_API_KEY: "synthetic-test-value", DBUS_SESSION_BUS_ADDRESS: "mock-bus",
    PYTHONPATH: "/mock/wrong", NODE_OPTIONS: "--mock", HTTP_PROXY: "mock-proxy",
  });
  assert.equal(env.HOME, "/mock/a");
  assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, join("/mock/a", ".config", "gcloud", "application_default_credentials.json"));
  assert.equal(env.CLOUDSDK_CONFIG, join("/mock/a", ".config", "gcloud-runtime"));
  for (const field of ["GOOGLE_API_KEY", "DBUS_SESSION_BUS_ADDRESS", "PYTHONPATH", "NODE_OPTIONS", "HTTP_PROXY"]) {
    assert.equal(env[field], undefined);
  }
});

test("explicit ADC path differs from SDK default to prevent GCE metadata fallback", () => {
  const env = accountEnvironment({ home: "/mock/a" }, {});
  assert.notEqual(
    env.GOOGLE_APPLICATION_CREDENTIALS,
    join(env.CLOUDSDK_CONFIG, "application_default_credentials.json"),
  );
});

test("CLI uses fixed argument arrays and stdin, never a shell or code file", async () => {
  const calls = [];
  const config = normalizeOptions({ colabExecutable: "/mock/colab" });
  const cli = new ColabCli(config, {
    prepare: async () => {},
    run: async (...args) => { calls.push(args); return { stdout: output }; },
  });
  const account = { id: "a", home: "/mock/a" };
  assert.equal((await cli.usage(account)).balance, 12.5);
  await cli.execute(account, { session: "shared", code: 'print("$(do-not-run)")' });
  assert.deepEqual(calls[0][1], ["--auth", "adc", "--config", join("/mock/a", ".config", "colab-cli", "sessions.json"), "usage"]);
  assert.deepEqual(calls[1][1].slice(-3), ["exec", "--session", "shared"]);
  assert.equal(calls[1][2].stdin, 'print("$(do-not-run)")');
  assert.equal(calls[1][2].cwd, "/mock/a");
});

test("local profile failures are sanitized", async () => {
  const cli = new ColabCli(normalizeOptions(), {
    prepare: async () => { throw new Error("synthetic-sensitive-path"); },
  });
  await assert.rejects(cli.usage({ home: "/mock/a" }), { kind: "local" });
});

test("private profile preparation rejects symlinked directories", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-tests-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await prepareProfile({ home: join(root, "private") });
  await symlink(join(root, "private"), join(root, "alias"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(prepareProfile({ home: join(root, "alias", "child") }), { kind: "local" });
});

test("private profile preparation rejects public directory permissions", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-tests-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "public");
  await mkdir(directory, { mode: 0o755 });
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const result = spawnSync(join(systemRoot, "System32", "icacls.exe"), [directory, "/grant", "*S-1-1-0:(OI)(CI)R"], {
      encoding: "utf8", windowsHide: true,
    });
    assert.equal(result.status, 0);
  } else {
    await chmod(directory, 0o755);
  }
  await assert.rejects(prepareProfile({ home: directory }), { kind: "local" });
});

test("Windows profile environment redirects all native home and temp paths", { skip: process.platform !== "win32" }, () => {
  const env = accountEnvironment({ home: "C:\\test\\profile" }, { SystemRoot: "C:\\Windows", Path: "C:\\bin" });
  assert.equal(env.USERPROFILE, "C:\\test\\profile");
  assert.equal(env.APPDATA, join(env.HOME, "AppData", "Roaming"));
  assert.equal(env.LOCALAPPDATA, join(env.HOME, "AppData", "Local"));
  assert.equal(env.TEMP, join(env.HOME, ".cache"));
  assert.equal(env.TMP, env.TEMP);
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.PATH, "C:\\bin");
});

test("Windows batch wrappers are rejected without invoking a shell", { skip: process.platform !== "win32" }, async () => {
  for (const extension of ["cmd", "bat"]) {
    const executable = join(tmpdir(), `mock.${extension}`);
    assert.throws(() => normalizeOptions({ colabExecutable: executable }), /\.cmd\/\.bat/);
    await assert.rejects(runProcess(executable, [], processOptions()), { kind: "local" });
  }
});

function processOptions(extra = {}) {
  return { env: { PATH: "/usr/bin:/bin" }, cwd: tmpdir(), timeoutMs: 3000, ...extra };
}

test("process runner supplies stdin and captures stdout", async () => {
  const result = await runProcess(process.execPath, ["-e", 'process.stdin.pipe(process.stdout)'], processOptions({ stdin: "mock input" }));
  assert.equal(result.stdout, "mock input");
});

test("process runner classifies stderr on nonzero exit, ignoring stdout", async () => {
  await assert.rejects(runProcess(process.execPath, ["-e", 'console.error("429 Retry-After: 2");process.exit(1)'], processOptions()), { kind: "quota" });
  await assert.rejects(runProcess(process.execPath, ["-e", 'console.log("429");process.exit(1)'], processOptions()), { kind: "command" });
});

test("missing executable returns sanitized local failure", async () => {
  await assert.rejects(runProcess("/mock/does-not-exist", [], processOptions()), { kind: "local" });
});

test("output limits terminate child without returning unbounded output", async () => {
  await assert.rejects(runProcess(process.execPath, ["-e", 'process.stdout.write("x".repeat(10000))'], processOptions({ maxBytes: 100 })), { kind: "command" });
});

test("process deadline kills a blocked child", async () => {
  await assert.rejects(runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], processOptions({ timeoutMs: 30 })), { kind: "transient" });
});

test("cancellation stops children and supports already aborted signals", async () => {
  const controller = new AbortController();
  const pending = runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], processOptions({ signal: controller.signal }));
  controller.abort();
  await assert.rejects(pending, { kind: "aborted" });
  await assert.rejects(runProcess(process.execPath, [], processOptions({ signal: controller.signal })), { kind: "aborted" });
});
