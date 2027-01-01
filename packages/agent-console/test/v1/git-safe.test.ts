// git in a project someone else made: its own .git/config names programs, and none of them is run (safe.ts, away.ts)
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { GitService } from "../../daemon/src/git/service.js";
import { exec, gitPath, safeGit } from "../../daemon/src/git/safe.js";
import { leadsAway, ledAway } from "../../daemon/src/git/away.js";
import { winCmd, winPowerShell, winProgram } from "../../daemon/src/util/winSystem.js";
import { resolveBinWith } from "../../daemon/src/util/bin.js";
import { findOnPath } from "../../lib/pathscan.mjs";

const git = new GitService();
const kept = { ...process.env };
let top = "";
let dir = "";
let marks = "";

const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
/** A command for git to run that leaves a mark and then does what follows. */
const leaves = (mark: string, then = "cat") => `: > '${join(marks, mark).replaceAll("\\", "/")}'; ${then}`;
const ran = () => readdirSync(marks).sort();

beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "ac-gitsafe-")));
  dir = join(top, "project");
  marks = join(top, "marks");
  mkdirSync(dir);
  mkdirSync(marks);
  // the user's own config: this test's, not the computer's
  process.env.GIT_CONFIG_GLOBAL = join(top, "user.gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@t\n[core]\n\tautocrlf = false\n");
  g("init", "-q");
  writeFileSync(join(dir, "a.txt"), "line1\nline2\n");
  g("add", "a.txt");
  g("commit", "-q", "-m", "init");
});

afterEach(() => {
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) {
    if (kept[k] === undefined) delete process.env[k];
    else process.env[k] = kept[k];
  }
  rmSync(top, { recursive: true, force: true, maxRetries: 5 });
});

describe("programs the project's git config names", () => {
  it("aren't run by status, diff and discard, which still tell and do what they should", async () => {
    g("config", "core.fsmonitor", leaves("fsmonitor", "false"));
    g("config", "diff.external", leaves("external", "true"));
    g("config", "diff.odd.command", leaves("command", "true"));
    g("config", "diff.odd.textconv", leaves("textconv", "true"));
    writeFileSync(join(dir, ".git", "info", "attributes"), "b.txt diff=odd\n");
    for (const hook of ["post-index-change", "post-checkout"]) {
      const f = join(dir, ".git", "hooks", hook);
      mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
      writeFileSync(f, `#!/bin/sh\n${leaves(hook, "true")}\n`);
      chmodSync(f, 0o755);
    }
    writeFileSync(join(dir, "a.txt"), "line1\nchanged\n");
    writeFileSync(join(dir, "b.txt"), "b\n");
    g("-c", "core.fsmonitor=false", "-c", `core.hooksPath=${marks}`, "add", "b.txt");
    expect(ran()).toEqual([]);

    const st = await git.status(dir);
    expect(st.error).toBeUndefined();
    expect(st.files?.map((f) => `${f.index}${f.worktree} ${f.path}`).sort()).toEqual([" M a.txt", "A  b.txt"]);
    expect((await git.diff(dir, "a.txt")).diff).toContain("+changed");
    expect((await git.diff(dir, "b.txt")).diff).toContain("+b");
    expect(await git.discard(dir, "a.txt", join(top, "data"))).toMatchObject({ ok: true });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("line1\nline2\n");
    expect(ran()).toEqual([]);
  });

  it("a filter isn't run, and a file it writes isn't restored without it", async () => {
    g("config", "filter.odd.clean", leaves("clean"));
    g("config", "filter.odd.smudge", leaves("smudge"));
    g("config", "filter.odd.required", "true");
    writeFileSync(join(dir, ".git", "info", "attributes"), "a.txt filter=odd\n");
    writeFileSync(join(dir, "c.txt"), "c\n");
    writeFileSync(join(dir, "a.txt"), "line1\nmine\n");
    expect((await git.status(dir)).files).toHaveLength(2);
    expect((await git.diff(dir, "a.txt")).diff).toContain("+mine");
    const r = await git.discard(dir, "a.txt", join(top, "data"));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("odd");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("line1\nmine\n");
    expect(ran()).toEqual([]);
  });

  it("the user's own filter still runs", async () => {
    appendFileSync(process.env.GIT_CONFIG_GLOBAL!, `[filter "mine"]\n\tclean = "${leaves("clean")}"\n\tsmudge = "${leaves("smudge")}"\n`);
    writeFileSync(join(dir, ".git", "info", "attributes"), "a.txt filter=mine\n");
    writeFileSync(join(dir, "a.txt"), "line1\nmine\n");
    expect((await git.discard(dir, "a.txt", join(top, "data"))).ok).toBe(true);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("line1\nline2\n");
    expect(ran()).toContain("smudge");
  });

  it("one that -c can't turn off keeps git from being run there", async () => {
    g("config", "filter.a=b.clean", leaves("clean"));
    writeFileSync(join(dir, "a.txt"), "line1\nmine\n");
    const st = await git.status(dir);
    expect(st).toMatchObject({ isRepo: true });
    expect(st.error).toContain("a=b");
    expect((await git.diff(dir, "a.txt")).error).toContain("a=b");
    expect((await git.discard(dir, "a.txt", join(top, "data"))).ok).toBe(false);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("line1\nmine\n");
    expect(ran()).toEqual([]);
  });
});

it.skipIf(process.platform === "win32")('a file named "*" is that file: discarding it leaves the others', async () => {
  writeFileSync(join(dir, "*"), "star\n");
  g("--literal-pathspecs", "add", "*");
  g("commit", "-q", "-m", "star");
  writeFileSync(join(dir, "*"), "changed\n");
  writeFileSync(join(dir, "a.txt"), "mine\n");
  expect((await git.discard(dir, "*", join(top, "data"))).ok).toBe(true);
  expect(readFileSync(join(dir, "*"), "utf8")).toBe("star\n");
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("mine\n");
});

describe("which program is started", () => {
  it("git is a whole path, on Windows an .exe", () => {
    const find = (...hits: string[]) => () => hits;
    expect(gitPath({ platform: "win32", find: find("git.exe", "C:\\x\\git.cmd", "C:\\Git\\cmd\\git.exe") })).toBe("C:\\Git\\cmd\\git.exe");
    expect(gitPath({ platform: "win32", find: find("git.exe") })).toBeNull();
    expect(gitPath({ platform: "linux", find: find("git", "/usr/bin/git") })).toBe("/usr/bin/git");
  });

  it.runIf(process.platform === "win32")("a git.exe in the project isn't taken for git", async () => {
    copyFileSync(winProgram(process.env, "System32", "hostname.exe"), join(dir, "git.exe"));
    const st = await git.status(dir);
    expect(st.isRepo).toBe(true);
    expect(st.files?.map((f) => f.path)).toEqual(["git.exe"]);
  });

  it("Windows' own programs are whole paths", async () => {
    expect(winPowerShell({ systemroot: "D:\\Win" })).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(winPowerShell({ SystemRoot: "Win" })).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(winCmd({ COMSPEC: "cmd.exe" })).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(winCmd({ ComSpec: "D:\\Win\\cmd.exe" })).toBe("D:\\Win\\cmd.exe");
    const ps = await resolveBinWith("agent", { platform: "win32", find: () => ["C:\\x\\agent.ps1"] });
    expect(ps.ok && ps.cmd).toMatch(/^[A-Z]:\\.*\\powershell\.exe$/i);
  });

  it("a relative folder of PATH isn't looked in", () => {
    const at = (platform: NodeJS.Platform, PATH: string) =>
      findOnPath("git", { platform, env: { PATH, PATHEXT: ".EXE" }, home: "/none", extra: false, exists: () => true });
    expect(at("win32", ".;bin;C:\\Git")).toEqual(["C:\\Git\\git.exe", "C:\\Git\\git.ps1"]);
    expect(at("linux", ".::bin:/usr/bin")).toEqual(["/usr/bin/git"]);
  });
});

describe("a project that leads to another computer, on Windows", () => {
  it("knows the paths that do", () => {
    const o = { domain: "corp.example.com", home: "C:\\Users\\me" };
    const away = (p: string, from = "C:\\proj") => leadsAway(p, from, o) !== "";
    for (const p of [
      "\\\\evil.com\\x", "//evil.com/x", "/\\evil.com/x", "\\\\evil.com@SSL@443\\x", "\\\\8.8.8.8\\x", "\\\\3232235777\\x", "\\\\0xc0a80101\\x",
      "\\\\?\\UNC\\evil.com\\x", "//./UNC/evil.com/x", "\\\\.\\C:\\..\\UNC\\evil.com\\x", "\\\\.\\pipe\\x", "\\??\\UNC\\evil.com\\x", "\\\\nas\\..\\x",
      "\\\\.local\\x", "\\\\[fe80::1]\\x",
    ]) expect(away(p), p).toBe(true);
    for (const p of [
      "", "..\\x", "/usr/bin", "C:\\x", "C:/x", "\\\\?\\C:\\x", "\\\\nas\\x", "//nas.local/x", "\\\\192.168.1.5\\x", "\\\\wsl$\\Ubuntu\\x",
      "\\\\wsl.localhost\\Ubuntu\\x", "\\\\files.corp.example.com\\x", "https://github.com/a/b",
    ]) expect(away(p), p).toBe(false);
    // the folder is on that computer itself
    expect(away("\\\\evil.com\\y", "\\\\evil.com\\x\\proj")).toBe(false);
    expect(away("\\\\other.com\\y", "\\\\evil.com\\x\\proj")).toBe(true);
  });

  const over = "//evil.example.com/share";
  const cases: [string, () => void][] = [
    ["an include", () => g("config", "include.path", `${over}/c`)],
    ["an include behind a condition", () => g("config", "includeIf.gitdir:/none/.path", `${over}/c`)],
    ["an include marked optional", () => g("config", "include.path", `:(optional)${over}/c`)],
    ["an include behind git's own folder", () => g("config", "include.path", `%(prefix)/${over}/c`)],
    ["an include by git's own folder", () => g("config", "include.path", "%(prefix)/etc/x")],
    ["an include of an include", () => {
      g("config", "include.path", "more");
      writeFileSync(join(dir, ".git", "more"), `[include]\n\tpath = ${over}/c\n`);
    }],
    ["excludes", () => g("config", "core.excludesFile", `${over}/c`)],
    ["another tree", () => g("config", "core.worktree", over)],
    ["hooks", () => g("config", "core.hooksPath", over)],
    ["borrowed objects", () => writeFileSync(join(dir, ".git", "objects", "info", "alternates"), `${over}/objects\n`)],
    ["a remote it is a part of", () => {
      g("config", "remote.origin.url", over);
      g("config", "remote.origin.promisor", "true");
    }],
    ["a .git file", () => {
      rmSync(join(dir, ".git"), { recursive: true });
      writeFileSync(join(dir, ".git"), `gitdir: ${over}/.git\n`);
    }],
    ["the folder it shares", () => writeFileSync(join(dir, ".git", "commondir"), `${over}/.git\n`)],
  ];
  const look = (from = dir) => {
    const bin = gitPath()!;
    return ledAway(from, (args, cwd) => exec(bin, cwd, args, process.env), "win32");
  };
  for (const [name, make] of cases) {
    it(`isn't worked in: ${name}`, async () => {
      expect(await look()).toBe("");
      make();
      expect(await look()).not.toBe("");
      mkdirSync(join(dir, "sub"));
      expect(await look(join(dir, "sub"))).not.toBe("");
    });
  }

  it("an ordinary project is worked in, also one whose remote is on another computer", async () => {
    g("config", "remote.origin.url", over);
    g("config", "branch.main.remote", over);
    g("config", "include.path", "~/none");
    expect(await look()).toBe("");
    expect(await look(homedir())).toBe("");
  });

  it.runIf(process.platform === "win32")("status says so and starts nothing there", async () => {
    g("config", "core.excludesFile", `${over}/c`);
    expect((await safeGit(dir)) as { error: string }).toMatchObject({ error: expect.stringContaining("evil.example.com") });
    expect(await git.status(dir)).toMatchObject({ isRepo: true, error: expect.stringContaining("evil.example.com") });
  });
});

it("a folder that is no repository is none, and a config git can't read is said", async () => {
  expect(await git.status(marks)).toEqual({ isRepo: false });
  writeFileSync(join(dir, ".git", "config"), "[core\n");
  const st = await git.status(dir);
  expect(st.error ?? "").not.toBe("");
  expect(existsSync(join(dir, "a.txt"))).toBe(true);
});
