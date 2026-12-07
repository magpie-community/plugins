import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import test from "node:test";
import { ColabCli, runProcess } from "../src/colab.mjs";
import { normalizeOptions } from "../src/config.mjs";
import { AccountRouter } from "../src/router.mjs";
import { prepareWslProfile, wslCommand, wslEnvironment } from "../src/wsl.mjs";

const base = {
  wsl: { distribution: "Ubuntu", user: "tester", executable: "/home/tester/.local/bin/colab", profilesRoot: "/tmp/mock profiles" },
  accounts: [{ id: "a" }, { id: "b" }],
};
const output = "Current balance: 25.00 compute units\nUsage rate: 1.00/hr\nActive assignments: 0\n";

test("WSL launcher uses absolute wsl.exe and only system environment", () => {
  const command = wslCommand(normalizeOptions(base), ["/bin/true"], "/", {
    SystemRoot: "C:\\Windows", WSLENV: "GOOGLE_API_KEY/u", GOOGLE_API_KEY: "synthetic",
  });
  assert.equal(command.executable, win32.join("C:\\Windows", "System32", "wsl.exe"));
  assert.deepEqual(command.env, { SystemRoot: "C:\\Windows", WINDIR: "C:\\Windows" });
  assert.deepEqual(command.args, ["--distribution", "Ubuntu", "--user", "tester", "--cd", "/", "--exec", "/bin/true"]);
});

test("WSL subprocess environment uses Linux paths and no inherited credentials", () => {
  const environment = wslEnvironment({ home: "/tmp/mock profiles/a" });
  assert.equal(environment.HOME, "/tmp/mock profiles/a");
  assert.equal(environment.XDG_CONFIG_HOME, "/tmp/mock profiles/a/.config");
  assert.equal(environment.GOOGLE_APPLICATION_CREDENTIALS, "/tmp/mock profiles/a/.config/gcloud/application_default_credentials.json");
  assert.notEqual(environment.GOOGLE_APPLICATION_CREDENTIALS, posix.join(environment.CLOUDSDK_CONFIG, "application_default_credentials.json"));
  assert.equal(environment.USERPROFILE, undefined);
  assert.equal(environment.WSLENV, undefined);
});

test("WSL execution sends Linux auth/config argv and literal code only over stdin", async () => {
  const config = normalizeOptions({ ...base, colabAuth: "oauth2" });
  const calls = [];
  const cli = new ColabCli(config, {
    prepare: async () => {},
    run: async (...args) => { calls.push(args); return { stdout: output }; },
  });
  assert.equal((await cli.usage(config.accounts[0])).balance, 25);
  const code = 'print("$(touch /tmp/never-create); & %PATH%")';
  await cli.execute(config.accounts[1], { code, session: "prepared-session" });
  const [executable, args, options] = calls[1];
  assert.ok(executable.endsWith("\\wsl.exe"));
  assert.deepEqual(args.slice(-7), [
    "--auth", "oauth2", "--config", "/tmp/mock profiles/b/.config/colab-cli/sessions.json",
    "exec", "--session", "prepared-session",
  ]);
  assert.ok(args.includes("HOME=/tmp/mock profiles/b"));
  assert.ok(args.includes("-i"));
  assert.ok(args.includes("/usr/bin/timeout"));
  assert.ok(args.includes("30s"));
  assert.equal(args.includes(code), false);
  assert.equal(options.stdin, code);
  assert.equal(options.cwd, undefined);
  assert.equal(options.env.HOME, undefined);
});

test("WSL preparation uses constant shell text with path passed as a separate argument", async () => {
  const config = normalizeOptions(base);
  const calls = [];
  const account = { home: "/tmp/mock profiles/$(literal); 'quoted'" };
  await prepareWslProfile(account, config, async (...args) => { calls.push(args); }, { timeoutMs: 8000 });
  const args = calls[0][1];
  const script = args[args.indexOf("-c") + 1];
  assert.equal(script.includes(account.home), false);
  assert.deepEqual(args.slice(-3), ["magpie-colab-prepare", account.home, "adc"]);
  assert.equal(calls[0][2].timeoutMs, 8000);
});

test("WSL preparation failures are sanitized and stop dispatch", async () => {
  let calls = 0;
  const config = normalizeOptions(base);
  const cli = new ColabCli(config, { run: async () => { calls += 1; throw new Error("private path"); } });
  await assert.rejects(cli.usage(config.accounts[0]), { kind: "local" });
  assert.equal(calls, 1);
});

test("native oauth2 refuses missing credentials without launching a sign-in", async () => {
  let called = false;
  const cli = new ColabCli(normalizeOptions({ colabAuth: "oauth2" }), {
    prepare: async () => {},
    run: async () => { called = true; },
  });
  await assert.rejects(cli.usage({ home: posix.join("/mock", "missing-oauth-profile") }), { kind: "auth" });
  assert.equal(called, false);
});

test("real Windows to WSL bridge uses isolated fake CLI with CU routing and quota failover", {
  skip: process.platform !== "win32" || !process.env.MAGPIE_TEST_WSL,
  timeout: 120_000,
}, async (context) => {
  const config = normalizeOptions({
    wsl: { ...base.wsl, distribution: process.env.MAGPIE_TEST_WSL, user: undefined },
  });
  const linux = async (args, stdin = "") => {
    const command = wslCommand(config, ["/usr/bin/env", "-i", "PATH=/usr/bin:/bin", ...args]);
    return runProcess(command.executable, command.args, { env: command.env, stdin, timeoutMs: 15_000 });
  };
  const root = (await linux(["/usr/bin/python3", "-c",
    'import tempfile; print(tempfile.mkdtemp(prefix="magpie-colab-wsl-"))',
  ])).stdout.trim();
  assert.match(root, /^\/tmp\/magpie-colab-wsl-[a-zA-Z0-9_-]+$/);
  context.after(async () => {
    await linux(["/usr/bin/python3", "-c",
      'import shutil,sys; p=sys.argv[1]; assert p.startswith("/tmp/magpie-colab-wsl-"); shutil.rmtree(p)',
      root,
    ]);
  });
  const fixture = `#!/usr/bin/python3
import json, os, sys
home = os.environ["HOME"]
assert home.startswith("${root}/")
assert os.environ["XDG_CONFIG_HOME"] == home + "/.config"
assert os.environ["CLOUDSDK_CONFIG"] != os.path.dirname(os.environ["GOOGLE_APPLICATION_CREDENTIALS"])
assert "WSLENV" not in os.environ
assert sys.argv[1:3] == ["--auth", "adc"]
assert sys.argv[3:5] == ["--config", home + "/.config/colab-cli/sessions.json"]
name = os.path.basename(home)
if sys.argv[5:] == ["usage"]:
    balance = {"empty": 0, "quota": 90, "healthy": 50}[name]
    print(f"Current balance: {balance:.2f} compute units\\nUsage rate: 0.00/hr\\nActive assignments: 0")
elif sys.argv[5:] == ["exec", "--session", "prepared"]:
    code = sys.stdin.read()
    if name == "quota":
        print("HTTP 429\\nRetry-After: 2", file=sys.stderr)
        sys.exit(1)
    print(json.dumps({"home": home, "cwd": os.getcwd(), "code": code}))
else:
    sys.exit(1)
`;
  const executable = `${root}/fake colab`;
  await linux(["/usr/bin/python3", "-c",
    'import pathlib,sys; p=pathlib.Path(sys.argv[1]); p.write_text(sys.stdin.read()); p.chmod(0o700)',
    executable,
  ], fixture);
  const options = normalizeOptions({
    wsl: { distribution: config.wsl.distribution, executable, profilesRoot: `${root}/accounts with spaces $(literal)` },
    accounts: ["empty", "quota", "healthy"].map((id) => ({ id })),
    allowExecution: true, routing: "highest-cu", probeTimeoutMs: 15_000,
  });
  const cli = new ColabCli(options);
  const router = new AccountRouter(options, cli);
  const snapshot = await router.refresh();
  assert.equal(snapshot.totalKnownComputeUnits, 140);
  assert.equal(snapshot.availableComputeUnits, 140);
  const code = 'print("$(touch forbidden); & literal")';
  const result = await router.execute({ session: "prepared", code, replaySafe: true });
  assert.deepEqual(result.attempts, ["quota", "healthy"]);
  const response = JSON.parse(result.output);
  assert.equal(response.home, options.accounts[2].home);
  assert.equal(response.cwd, response.home);
  assert.equal(response.code, code);
  const oauth = new ColabCli(normalizeOptions({ ...options, colabExecutable: undefined, colabAuth: "oauth2" }));
  await assert.rejects(oauth.usage(options.accounts[2]), { kind: "auth" });
  const alias = `${options.wsl.profilesRoot}/alias`;
  await linux(["/usr/bin/ln", "-s", options.accounts[2].home, alias]);
  await assert.rejects(cli.usage({ id: "alias", home: alias }), { kind: "local" });
  await assert.rejects(cli.usage({ id: "alias-child", home: `${alias}/child` }), { kind: "local" });
  await linux(["/usr/bin/test", "!", "-e", `${options.accounts[2].home}/child`]);
  const actualHome = (await linux(["/usr/bin/python3", "-c",
    'import os,pwd; print(pwd.getpwuid(os.getuid()).pw_dir)',
  ])).stdout.trim();
  await assert.rejects(cli.usage({ id: "host", home: actualHome }), { kind: "local" });
  await linux(["/usr/bin/chmod", "755", options.accounts[2].home]);
  await assert.rejects(cli.usage(options.accounts[2]), { kind: "local" });
});
