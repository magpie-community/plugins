// GitService (§5.8): runs the local git (safe.ts: no shell, and no program the project names), cwd = project path, 15 s timeout.
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join, normalize, sep } from "node:path";
import { tr } from "../util/i18n.js";
import { safeGit, type SafeGit } from "./safe.js";

export type GitFileEntry = {
  path: string;
  index: string;
  worktree: string;
  kind: "modified" | "added" | "deleted" | "untracked" | "renamed";
};
export type GitStatus = { isRepo: boolean; branch?: string; files?: GitFileEntry[]; error?: string };

const DIFF_LIMIT = 1024 * 1024;

// The path must be inside the project (no .. escape); returns the project-relative path (posix form)
function insidePath(projectPath: string, p: string): string | null {
  const rel = normalize(p).replace(/\\/g, "/");
  const abs = normalize(join(projectPath, rel));
  const proj = normalize(projectPath);
  if (abs !== proj && !abs.startsWith(proj + sep)) return null;
  return rel.replace(/\\/g, "/");
}

// rename across drives/volumes (Windows project on D:, data dir on C:; different mount points on Linux) fails with EXDEV → copy then delete
export async function moveAcrossDevices(
  from: string,
  to: string,
  ops: { rename?: typeof rename; cp?: typeof cp; rm?: typeof rm } = {},
): Promise<void> {
  const ren = ops.rename ?? rename;
  try {
    await ren(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code !== "EXDEV") throw e;
    await (ops.cp ?? cp)(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await (ops.rm ?? rm)(from, { recursive: true, force: true });
  }
}

// Submodules aren't looked into: git would start another git there, which runs what that folder's config names
const SHALLOW = "--ignore-submodules=dirty";

/** The filter rel goes through when it was turned off: written without it, the file wouldn't be what it was. */
async function filterOff(git: SafeGit, rel: string): Promise<string | null> {
  if (!git.off.length) return null;
  const r = await git.run(["check-attr", "-z", "filter", "--", rel]);
  const name = r.out.split("\0")[2] ?? "";
  if (r.code !== 0) return "?";
  return git.off.some((key) => key.startsWith(`filter.${name}.`)) ? name : null;
}

export class GitService {
  // projectPath is resolved from projectId by the caller (the service doesn't know about the store)
  async status(projectPath: string): Promise<GitStatus> {
    const git = await safeGit(projectPath);
    if ("error" in git) return git.missing ? { isRepo: false } : { isRepo: true, error: git.error };
    const inside = await git.run(["rev-parse", "--is-inside-work-tree"]);
    if (inside.code !== 0 || inside.out.trim() !== "true") return { isRepo: false };
    const br = await git.run(["rev-parse", "--abbrev-ref", "HEAD"]);
    const st = await git.run(["status", "--porcelain=v1", "-z", "-uall", SHALLOW]);
    if (st.code !== 0) return { isRepo: true, branch: br.out.trim() || undefined, error: st.err.trim() || "status 失败" };
    const files: GitFileEntry[] = [];
    const parts = st.out.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const rec = parts[i];
      if (!rec || rec.length < 4) continue;
      const index = rec[0];
      const worktree = rec[1];
      let path = rec.slice(3);
      let kind: GitFileEntry["kind"] = "modified";
      if (index === "?" && worktree === "?") kind = "untracked";
      else if (index === "R" || worktree === "R") {
        kind = "renamed";
        // A renamed record looks like "R  new\0old": the next part is the old path, skip it
        i++;
      } else if (index === "A" || worktree === "A") kind = "added";
      else if (index === "D" || worktree === "D") kind = "deleted";
      files.push({ path, index, worktree, kind });
    }
    return { isRepo: true, branch: br.out.trim() || undefined, files };
  }

  // Unified diff text; {tooLarge:true} when the diff is > 1MB
  async diff(projectPath: string, p: string): Promise<{ diff?: string; tooLarge?: boolean; untracked?: boolean; error?: string }> {
    const rel = insidePath(projectPath, p);
    if (!rel) return { error: tr("fs.pathDenied") };
    const git = await safeGit(projectPath);
    if ("error" in git) return { error: git.error };
    // Check untracked first (git diff prints nothing for untracked files)
    const ls = await git.run(["ls-files", "--error-unmatch", "--", rel]);
    if (ls.code !== 0) {
      // Untracked/not in the index: treat the whole file as added
      const full = join(projectPath, rel);
      if (!existsSync(full)) return { error: tr("fs.fileMissing") };
      const s = await stat(full);
      if (!s.isFile()) return { error: tr("fs.notFile") };
      if (s.size > DIFF_LIMIT) return { tooLarge: true };
      const text = await readFile(full, "utf8").catch(() => null);
      if (text === null) return { error: tr("git.binary") };
      const lines = text.split("\n").map((l) => "+" + l).join("\n");
      return { untracked: true, diff: `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${text.split("\n").length} @@\n${lines}` };
    }
    const how = ["--no-color", "--no-ext-diff", SHALLOW, ...(git.textconv ? ["--no-textconv"] : []), "--", rel];
    let d = await git.run(["diff", ...how]);
    if (d.code !== 0) return { error: d.err.trim() || "diff 失败" };
    if (!d.out.trim()) {
      d = await git.run(["diff", "--cached", ...how]);
      if (d.code !== 0) return { error: d.err.trim() || "diff 失败" };
    }
    if (d.out.length > DIFF_LIMIT) return { tooLarge: true };
    return { diff: d.out };
  }

  // Tracked → git restore; untracked → move to trash/discarded/<ts>/<relpath>
  async discard(projectPath: string, p: string, dataDir: string): Promise<{ ok: boolean; trashedTo?: string; error?: string }> {
    const rel = insidePath(projectPath, p);
    if (!rel) return { ok: false, error: tr("fs.pathDenied") };
    // Only discard a single file: an empty path / "." would make git restore act on the whole repository
    if (rel === "." || rel === "" || rel === "./") return { ok: false, error: tr("fs.pathDenied") };
    const git = await safeGit(projectPath);
    if ("error" in git) return { ok: false, error: git.error };
    const ls = await git.run(["ls-files", "--error-unmatch", "--", rel]);
    if (ls.code === 0) {
      const filter = await filterOff(git, rel);
      if (filter !== null) return { ok: false, error: tr("git.filterOff", { name: filter }) };
      let r = await git.run(["restore", "--staged", "--worktree", "--", rel]);
      if (r.code !== 0) r = await git.run(["checkout", "--", rel]);
      if (r.code !== 0) return { ok: false, error: r.err.trim() || "放弃失败" };
      return { ok: true };
    }
    const full = join(projectPath, rel);
    if (!existsSync(full)) return { ok: false, error: tr("fs.fileMissing") };
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const dest = join(dataDir, "trash", "discarded", stamp, rel);
    await mkdir(join(dest, ".."), { recursive: true });
    try {
      await moveAcrossDevices(full, dest);
    } catch (e) {
      return { ok: false, error: "移动失败：" + String((e as Error)?.message ?? e) };
    }
    return { ok: true, trashedTo: dest };
  }
}
