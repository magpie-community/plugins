// git in a project folder that someone else may have made and the user only unpacked. Such a folder brings its own
// .git, whose config can name programs that git runs even to tell what has changed: a file monitor, a filter, a hook,
// a differ. None of them is run from here; what the user's own config (global, system) names is.
// The same rules as magpie's internal/gitrun.
import { execFile } from "node:child_process";
import path from "node:path";
import { findOnPath } from "../../../lib/pathscan.mjs";
import { decodeOutput } from "../util/decode.js";
import { tr } from "../util/i18n.js";
import { ledAway } from "./away.js";

export type GitOut = { code: number; out: string; err: string };
/** One of the settings git reads in a folder. own: the folder's config has it, rather than the user's. */
export type Setting = { key: string; value: string; own: boolean };

/** git for the length of one operation. off: the settings left out that change what git tells or writes. */
export type SafeGit = {
  run(args: string[]): Promise<GitOut>;
  off: string[];
  /** The folder's config names a program that turns a file into text for a diff. */
  textconv: boolean;
};

const TIMEOUT = 15_000;
// A config that names more programs than this isn't worked in
const MOST_OFF = 100;

/** git's full path. Given only its name, Windows looks in cwd first: a git.exe in the project would be run. */
export function gitPath(
  o: { platform?: NodeJS.Platform; find?: (name: string) => string[] } = {},
): string | null {
  const win = (o.platform ?? process.platform) === "win32";
  const P = win ? path.win32 : path.posix;
  const hits = (o.find ?? ((n: string) => findOnPath(n)))("git");
  return hits.find((f) => P.isAbsolute(f) && (!win || /\.(exe|com)$/i.test(f))) ?? null;
}

export function exec(git: string, cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<GitOut> {
  return new Promise((res) => {
    // stdout (paths, diffs) is UTF-8; stderr may carry hook / credential-helper messages in the Windows code page (1.3)
    execFile(git, args, { cwd, env, timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: "buffer" }, (e, stdout, stderr) => {
      const code = e && typeof (e as { code?: number }).code === "number" ? (e as { code: number }).code! : e ? 1 : 0;
      const missing = (e as NodeJS.ErrnoException | null)?.code === "ENOENT";
      const errText = stderr?.length ? decodeOutput(stderr) : "";
      res({ code, out: stdout ? stdout.toString("utf8") : "", err: missing ? tr("git.missing") : errText || (e?.message ?? "") });
    });
  });
}

const DROPPED = new Set([
  "GIT_PAGER", "PAGER", "GIT_EXTERNAL_DIFF", "GIT_TERMINAL_PROMPT", "GIT_OPTIONAL_LOCKS", "GIT_EDITOR", "GIT_SSH_COMMAND",
  "GIT_CONFIG", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
]);

/** git's environment, with nothing that would run a program or have "git config" read another file than git does. */
function environ(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!DROPPED.has(k.toUpperCase())) env[k] = v;
  // GIT_LITERAL_PATHSPECS: a file called "*" is that file, not every one
  return { ...env, GIT_PAGER: "cat", PAGER: "cat", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" };
}

/** What "git config --list -z" printed, each setting behind whose it is when scoped. */
export function settingsIn(out: string, scoped: boolean): Setting[] {
  const all: Setting[] = [];
  const fields = out.replace(/\0$/, "").split("\0");
  for (let i = 0; i < fields.length; i++) {
    let own = true;
    if (scoped) {
      own = !["system", "global", "command"].includes(fields[i]);
      if (++i === fields.length) break;
    }
    const at = fields[i].indexOf("\n");
    const key = at < 0 ? fields[i] : fields[i].slice(0, at);
    // [core] fsmonitor, with no value, is true
    if (key) all.push({ key, value: at < 0 ? "true" : fields[i].slice(at + 1), own });
  }
  return all;
}

/** A setting's name in its parts: filter.x.clean is filter, x and clean. git gives the first and last in small letters. */
export function split(key: string): [section: string, sub: string, name: string] {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  if (first < 0) return [key, "", ""];
  return [key.slice(0, first), first === last ? "" : key.slice(first + 1, last), key.slice(last + 1)];
}

// What "git lfs install --local" and "git-crypt unlock" write into a repository's config: programs of the user's,
// found on their PATH. Without them every file they keep reads as changed.
const KNOWN_FILTER =
  /^(?:git-lfs (?:(?:clean|smudge)(?: --skip)?(?: --)? %f|filter-process(?: --skip)?)|"?git-crypt"? (?:clean|smudge)(?: --key-name=[A-Za-z0-9_-]+)?)$/;

/** What stands for a setting that names a program, when the user's own config has none: git's own way, or none. */
function instead(key: string): string | null {
  const [section, sub, name] = split(key);
  if (key === "core.virtualfilesystem") return ""; // Microsoft's git
  if (section === "filter" && sub && ["clean", "smudge", "process"].includes(name)) return "";
  if (section === "merge" && sub && name === "driver") return "git merge-file --marker-size=%L %A %O %B";
  if (section === "gpg" && name === "program") return sub === "x509" ? "gpgsm" : sub === "ssh" ? "ssh-keygen" : "gpg";
  return null;
}

/**
 * Whether a setting has a say in how git fetches: the program it runs, or who it hands the user's sign-in to.
 * In a partial clone git fetches a file it needs and doesn't have.
 */
function fetches(key: string): boolean {
  const [section, sub, name] = split(key);
  if (section === "core") return ["sshcommand", "gitproxy", "askpass", "alternaterefscommand"].includes(name);
  if (section === "remote") return !!sub && ["vcs", "uploadpack", "proxy", "proxyauthmethod"].includes(name);
  return section === "credential" || section === "http" || section === "https";
}

/** A path that has no hook under it. Anyone may make \dev\null on Windows, and nothing can be inside a program file. */
const noHooks = () => (process.platform === "win32" ? process.execPath : "/dev/null");

/** The settings (key=value) that keep git from running what the folder's config names, and those they stand for. */
export function without(
  named: Setting[],
  allowed: string | undefined = process.env.GIT_ALLOW_PROTOCOL,
): { set: string[]; off: string[]; env: Record<string, string>; textconv: boolean } | { error: string } {
  const users = new Map<string, string>();
  const own = new Map<string, string>();
  const hooks = new Set<string>();
  let monitor = "false";
  let submodule = "";
  let protocols = "http:https:ssh:git";
  let lfsRuns = false;
  let textconv = false;
  for (const { key, value, own: theirs } of named) {
    if (key === "core.fsmonitor") {
      // a program even in the user's own config can be a path in the folder (.git/hooks/query-watchman): only git's own
      monitor = ["true", "yes", "on", "1"].includes(value.toLowerCase()) ? "true" : "false";
      continue;
    }
    if (key === "diff.submodule") {
      submodule = value;
      continue;
    }
    if (!theirs) {
      users.set(key, value);
      own.delete(key);
      continue;
    }
    if (fetches(key)) protocols = "none";
    if (key.startsWith("lfs.extension.") || key.startsWith("lfs.customtransfer.") || key === "lfs.standalonetransferagent") lfsRuns = true;
    const [section, sub, name] = split(key);
    if (section === "hook" && sub) hooks.add(sub);
    if (section === "diff" && sub && name === "textconv") textconv = true;
    if (instead(key) !== null) own.set(key, value);
  }

  const set = [
    `core.fsmonitor=${monitor}`,
    `core.hooksPath=${noHooks()}`,
    "hook.post-index-change.enabled=false",
    // what follows a fetch: gc.recentObjectsHook
    "maintenance.auto=false",
    "gc.auto=0",
    "status.submoduleSummary=false",
    "submodule.recurse=false", // git restore, run in the submodule
  ];
  if (submodule === "diff") set.push("diff.submodule=log"); // git diff, run in the submodule
  const off: string[] = [];
  let odd = ""; // -c takes what follows a = for the value
  const put = (key: string, value: string) => {
    if (key.includes("=")) odd ||= key;
    off.push(key);
    set.push(`${key}=${value}`);
    const [section, sub] = split(key);
    // git stops where a filter it must have isn't there
    if (section === "filter" && value === "") set.push(`filter.${sub}.required=false`);
  };
  for (const hook of [...hooks].sort()) {
    // a git since 2.54 reads hooks from the config
    if (hook.includes("=")) odd ||= `hook.${hook}`;
    set.push(`hook.${hook}.enabled=false`);
  }
  for (const [key, value] of [...own].sort()) {
    if (users.get(key) === value || (key.startsWith("filter.") && KNOWN_FILTER.test(value))) continue;
    const theirs = users.get(key) ?? instead(key)!;
    if (value !== theirs) put(key, theirs);
  }
  if (lfsRuns) {
    // the user's own git-lfs would run what the folder's config names
    for (const [key, value] of [...users, ...own]) {
      if (key.startsWith("filter.") && value.includes("lfs") && !off.includes(key)) put(key, "");
    }
  }
  if (odd) return { error: tr("git.oddProgram", { name: odd }) };
  const n = off.length + hooks.size;
  if (n > MOST_OFF) return { error: tr("git.manyPrograms", { n }) };
  if (allowed !== undefined && protocols !== "none") {
    // the user allows fewer: those of them that are left
    protocols = protocols.split(":").filter((p) => allowed.split(":").includes(p)).join(":") || "none";
  }
  const env: Record<string, string> = { GIT_ALLOW_PROTOCOL: protocols };
  if (protocols === "none") env.GIT_NO_LAZY_FETCH = "1";
  return { set, off, env, textconv };
}

/** git in dir, told to run no program the folder's own config names; error: why it isn't started there at all. */
export async function safeGit(dir: string): Promise<SafeGit | { error: string; missing?: true }> {
  const git = gitPath();
  if (!git) return { error: tr("git.missing"), missing: true };
  const env = environ();
  const away = await ledAway(dir, (args, cwd) => exec(git, cwd, args, env));
  if (away) return { error: away };
  // a folder that is itself laid out as a repository (HEAD, objects, refs) isn't taken for one: a project can hold
  // such a folder among its files
  const base = ["--no-pager", "-c", "core.quotepath=false", "-c", "safe.bareRepository=explicit"];
  let scoped = true;
  let listed = await exec(git, dir, [...base, "config", "--list", "-z", "--show-scope"], env);
  if (listed.code === 129) {
    // a git before 2.26 can't tell whose a setting is: all are held to be the folder's
    scoped = false;
    listed = await exec(git, dir, [...base, "config", "--list", "-z"], env);
  }
  if (listed.code !== 0) return { error: tr("git.badConfig", { why: listed.err.trim() }) };
  const w = without(settingsIn(listed.out, scoped));
  if ("error" in w) return w;
  const all = [...base, ...w.set.flatMap((s) => ["-c", s])];
  return {
    off: w.off,
    textconv: w.textconv,
    run: (args) => exec(git, dir, [...all, ...args], { ...env, ...w.env }),
  };
}
