import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as sources from "../lib/sources.mjs";

// plugins#2601: Amp installed from npm (@sourcegraph/amp) ships an amp.cmd
// shim on Windows, not an amp.exe. The plugin has to find that shim, and has
// to run it: Node and Bun refuse to spawn a .cmd directly (EINVAL, since the
// CVE-2024-27980 fix), and a spawn that never started is not a login problem.

const { ampCandidates, ampFailureReason, ampSpawnSpec, findAmp, runAmp } =
  sources;
const WINDOWS = process.platform === "win32";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "amp-platform-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Windows looks for amp.exe, amp.cmd and amp.bat", () => {
  const candidates = ampCandidates("", {
    env: { PATH: "C:\\npm" },
    home: "C:\\Users\\test",
    platform: "win32",
  });
  assert.deepEqual(candidates.slice(0, 3), [
    "C:\\npm\\amp.exe",
    "C:\\npm\\amp.cmd",
    "C:\\npm\\amp.bat",
  ]);
  assert.ok(candidates.includes("C:\\Users\\test\\.amp\\bin\\amp.cmd"));
  assert.ok(
    candidates.includes("C:\\Users\\test\\.local\\share\\amp\\bin\\amp.cmd"),
  );
});

test("a configured ampPath is the only candidate", () => {
  assert.deepEqual(
    ampCandidates("C:\\npm\\amp.cmd", {
      env: { PATH: "C:\\other" },
      home: "C:\\Users\\test",
      platform: "win32",
    }),
    ["C:\\npm\\amp.cmd"],
  );
});

test("POSIX looks for amp, in PATH and in Amp's own folders", () => {
  const candidates = ampCandidates("", {
    env: { PATH: "/usr/bin:/opt/bin" },
    home: "/home/test",
    platform: "linux",
  });
  assert.deepEqual(candidates.slice(0, 2), ["/usr/bin/amp", "/opt/bin/amp"]);
  assert.ok(candidates.includes("/home/test/.amp/bin/amp"));
});

test("a .cmd or .bat on Windows runs through cmd.exe, with its arguments quoted", () => {
  for (const extension of ["cmd", "bat"]) {
    const spec = ampSpawnSpec(
      `C:\\Program Files\\amp.${extension}`,
      ["threads", "list", "--json"],
      "win32",
      { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
    );
    assert.equal(spec.file, "C:\\Windows\\System32\\cmd.exe");
    assert.deepEqual(spec.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"]);
    assert.equal(spec.options.windowsVerbatimArguments, true);
    const command = spec.args.at(-1);
    assert.ok(command.includes("Program^ Files"), command);
    // cmd reads a quote as a metacharacter, so it is escaped too.
    assert.ok(command.includes('^"threads^"'), command);
    assert.ok(command.includes('^"--json^"'), command);
  }
});

test("a command argument keeps its metacharacters", () => {
  const command = ampSpawnSpec("C:\\amp.cmd", ["a & b", "100%"], "win32", {})
    .args.at(-1);
  assert.ok(command.includes("^&"), command);
  assert.ok(command.includes("^%"), command);
});

test("an executable is run directly, without a shell", () => {
  for (const [file, platform] of [
    ["C:\\amp.exe", "win32"],
    ["/usr/bin/amp", "linux"],
    ["/usr/bin/amp.cmd", "linux"],
  ])
    assert.deepEqual(ampSpawnSpec(file, ["threads"], platform, {}), {
      file,
      args: ["threads"],
      options: {},
    });
});

test("a spawn that never started is not a login problem", () => {
  assert.equal(ampFailureReason({ code: "ENOENT" }), "ampSpawnFailed");
  assert.equal(ampFailureReason({ code: "EINVAL" }), "ampSpawnFailed");
  assert.equal(ampFailureReason({}), "ampSpawnFailed");
  assert.equal(ampFailureReason({ code: 1 }), "ampFailed");
  assert.equal(ampFailureReason({ signal: "SIGSEGV" }), "ampFailed");
  assert.equal(ampFailureReason({ killed: true }), "ampTimeout");
  assert.equal(
    ampFailureReason({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }),
    "ampTooLarge",
  );
  assert.equal(ampFailureReason(new SyntaxError("bad JSON")), "ampInvalidJSON");
});

test("Windows: an amp.cmd on PATH is found", { skip: !WINDOWS }, async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, "amp.cmd"), "@echo off\r\n");
  assert.equal(
    await findAmp("", { env: { PATH: dir }, home: dir }),
    join(dir, "amp.cmd"),
  );
});

test("Windows: an amp.cmd shim is run, and its JSON read", { skip: !WINDOWS }, async (t) => {
  const dir = await tempDir(t);
  const cmd = join(dir, "amp.cmd");
  await writeFile(cmd, "@echo off\r\necho []\r\n");
  assert.deepEqual(await runAmp(cmd, ["threads", "list"]), []);
});
