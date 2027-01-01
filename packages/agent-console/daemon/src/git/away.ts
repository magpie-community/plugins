// Windows signs in to the computer that a \\host\share path names, just to look whether the file is there. A project
// folder that someone else made can hold such a path where git looks on its own: in a .git file, commondir, the config,
// the list of borrowed object folders. git isn't started in such a folder. The rules of magpie's internal/uncpath.
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { isIPv4 } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { tr } from "../util/i18n.js";
import { settingsIn, split, type GitOut, type Setting } from "./safe.js";

/** How many files a config may be spread over, and how many object folders borrowed from, to be followed. */
const MOST_FILES = 50;

type Host = { host: string; network: boolean; ok: boolean };

/** Whether part is . or .., as Windows reads it: it drops the spaces and dots a name ends in. */
const dots = (part: string) => part.replace(/[. ]+$/, "") === "";

/** The computer p names, if it names one; ok is false for a device path that isn't a drive's or a share's. */
function hostOf(p: string): Host {
  const s = p.replaceAll("/", "\\");
  const rest = s.replace(/^\\+/, "");
  const slashes = s.length - rest.length;
  let parts = rest.split("\\").filter(Boolean);
  let first = parts[0] ?? "";
  if ((slashes === 2 && (first === "." || first === "?")) || (slashes === 1 && first === "??")) {
    parts = parts.slice(1);
    // \\.\C:\..\UNC\host is \\.\UNC\host to Windows
    if (!parts.length || parts.some(dots)) return { host: "", network: false, ok: false };
    first = parts[0];
    if (/^[a-z]:$/i.test(first) || /^volume\{./i.test(first)) return { host: "", network: false, ok: true };
    if (first.toUpperCase() !== "UNC" || parts.length < 2) return { host: "", network: false, ok: false };
    return { host: parts[1], network: true, ok: true };
  }
  if (slashes < 2) return { host: "", network: false, ok: true };
  if (parts.length > 1 && dots(parts[1])) return { host: "", network: false, ok: false };
  return { host: first, network: true, ok: true };
}

const LAN = [".local", ".lan", ".home", ".corp", ".internal", ".intranet", ".localdomain", ".home.arpa"];

/** Whether the user's sign-in may go to host: this computer, the local network's, their domain's, their home folder's. */
function near(host: string, domain: string, home: string): boolean {
  const h = host.toLowerCase();
  if (!h) return false;
  if (h === "wsl$" || h === "wsl.localhost" || (home && h === home.toLowerCase())) return true;
  if (isIPv4(h)) return /^(10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(h);
  // a name and nothing else: evil.com@SSL@443 is a web folder's
  if (!/^[0-9.\-_\p{L}\p{M}]+$/u.test(h)) return false;
  // an address as one number (\\3232235777, \\0xc0a80101) is no name
  if (!h.includes(".")) return !/^(0x[0-9a-f_]*|[0-9_]+|0[bo][0-9_]*)$/.test(h);
  const d = domain.toLowerCase().replace(/^\.+|\.+$/g, "");
  if (d.includes(".") && (h === d || h.endsWith(`.${d}`))) return true;
  return LAN.some((end) => h.endsWith(end) && h.length > end.length);
}

/** Why p, written in a file of the project dir, isn't opened on Windows; "" when it may be. Given as the file has it. */
export function leadsAway(p: string, dir: string, o: { domain?: string; home?: string } = {}): string {
  const to = hostOf(p);
  const home = hostOf(o.home ?? homedir()).host;
  if (to.ok && (!to.network || near(to.host, o.domain ?? process.env.USERDNSDOMAIN ?? "", home))) return "";
  const own = hostOf(dir);
  const named = (h: string) => (h.toLowerCase() === "wsl$" ? "wsl.localhost" : h.toLowerCase());
  if (to.ok && own.ok && own.network && named(own.host) === named(to.host)) return "";
  return tr("git.away", { where: to.host || p });
}

/** What the file holds less the line ends it ends in, as git reads a .git file; "" when unreadable or too long for a path. */
function line(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const b = Buffer.alloc(1 << 16);
    const n = readSync(fd, b, 0, b.length, 0);
    return n === b.length ? "" : b.toString("utf8", 0, n).replace(/[\r\n]+$/, "");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const is = (look: () => unknown) => {
  try {
    look();
    return true;
  } catch {
    return false;
  }
};

/** The folder git, started in dir, keeps its repository in and the one that shares with other worktrees; null: none. */
export function gitFolders(dir: string): { own: string; common: string } | { why: string } | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    let own = path.join(d, ".git");
    const st = statSync(own, { throwIfNoEntry: false });
    if (st) {
      if (!st.isDirectory()) {
        const said = line(own);
        if (!said.startsWith("gitdir: ")) return null;
        const to = said.slice("gitdir: ".length);
        const why = leadsAway(to, d);
        if (why) return { why };
        own = path.resolve(d, to);
      }
      const shared = line(path.join(own, "commondir"));
      const why = leadsAway(shared, d);
      if (why) return { why };
      // a .git folder that is no repository: git looks further up
      if (!st.isDirectory() || is(() => lstatSync(path.join(own, "HEAD")))) {
        return { own, common: shared ? path.resolve(own, shared) : own };
      }
    }
    if (path.dirname(d) === d) return null;
  }
}

/** The path git takes a setting's value for, and whether it is one in the folder git is installed in. */
function pathIn(value: string): { p: string; gits: boolean } {
  const p = value.replace(/^:\(optional\)/, "");
  if (!p.startsWith("%(prefix)/")) return { p, gits: false };
  const rest = p.slice("%(prefix)/".length);
  return { p: rest, gits: !/^[\\/]|^.:/.test(rest) }; // a whole path behind that mark is taken as it is
}

/** The path p as a file in the folder dir names it. */
const from = (p: string, dir: string) => (p.startsWith("~/") ? path.join(homedir(), p.slice(2)) : path.resolve(dir, p));

/** Whether a setting is where a remote is, rather than a file's path: only fetching opens it. */
function address(key: string): boolean {
  const [section, sub, name] = split(key);
  if (section === "url") return true;
  if (section === "remote" || section === "submodule") return !!sub && (name === "url" || name === "pushurl");
  return section === "branch" && (name === "remote" || name === "pushremote");
}

/** The folders that objects borrows from, and those that they do. */
function objectsLedAway(objects: string, dir: string): string {
  const seen = new Set<string>();
  for (const todo = [objects]; todo.length; ) {
    const o = todo.shift()!;
    if (seen.has(o)) continue;
    if (seen.add(o).size > MOST_FILES) return tr("git.spread");
    let said = "";
    try {
      said = readFileSync(path.join(o, "info", "alternates"), "utf8");
    } catch {
      continue;
    }
    for (let l of said.split("\n")) {
      if (!l || l[0] === "#") continue;
      const quoted = /^"(.*)"\r?$/.exec(l);
      if (quoted) l = quoted[1].replace(/\\([0-7]{3}|.)/g, (_, c: string) => (c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : c));
      const why = leadsAway(l, dir);
      if (why) return why;
      todo.push(from(l, o));
    }
  }
  return "";
}

/**
 * Why git isn't started in dir on Windows: something in its repository leads to another computer. "" where nothing does.
 * run starts git with arguments that open no repository.
 */
export async function ledAway(
  dir: string,
  run: (args: string[], cwd: string) => Promise<GitOut>,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (platform !== "win32") return "";
  const at = gitFolders(dir);
  if (!at) return "";
  if ("why" in at) return at.why;
  const all: Setting[] = [];
  const seen = new Set<string>();
  for (const todo = [path.join(at.common, "config"), path.join(at.own, "config.worktree")]; todo.length; ) {
    const f = todo.shift()!;
    if (seen.has(f) || !existsSync(f)) continue;
    if (seen.add(f).size > MOST_FILES) return tr("git.spread");
    // git reads the file as text here: not as this folder's config, and without what it includes
    const r = await run(["config", "--file", f, "--no-includes", "--list", "-z"], tmpdir());
    if (r.code !== 0) return tr("git.badConfig", { why: r.err.trim() });
    for (const s of settingsIn(r.out, false)) {
      const [section, , name] = split(s.key);
      if ((section === "include" || section === "includeif") && name === "path") {
        const { p, gits } = pathIn(s.value);
        const why = leadsAway(p, dir);
        if (why) return why;
        if (gits) return tr("git.spread"); // git says where that is, and it may lead back here
        todo.push(from(p, path.dirname(f)));
      }
      all.push(s);
    }
  }
  const partial = all.some((s) => ["promisor", "partialclone"].includes(split(s.key)[2]));
  for (const s of all) {
    if (!partial && address(s.key)) continue;
    const { p } = pathIn(s.value);
    const why = p && leadsAway(p, dir);
    if (why) return why;
  }
  return objectsLedAway(path.join(at.common, "objects"), dir);
}
