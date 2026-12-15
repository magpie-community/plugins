import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_SKILL_FILES = 512;
export const MAX_SKILL_TOTAL_BYTES = 16 * 1024 * 1024;
export const DEFAULT_RESCAN_INTERVAL_MS = 60_000;

export interface SkillResourceEntry {
  uri: string;
  digest: string;
  size: number;
}

export interface SkillEntry {
  uri: string;
  frontmatter: Record<string, unknown>;
  resources: SkillResourceEntry[];
}

export interface GenerationInfo {
  id: string;
  commit?: string;
  publishedAt?: string;
  skills?: number;
  entries?: unknown[];
  [key: string]: unknown;
}

export interface CatalogError {
  path: string;
  reason: string;
}

export interface DirectoryChild {
  uri: string;
  name: string;
  mimeType: string;
}

export interface ReadFileResult {
  uri: string;
  mimeType: string;
  size: number;
  digest: string;
  text?: string;
  base64?: string;
}

export interface SkillMeta {
  server: string;
  skill: string;
  rootUri: string;
  entry: SkillEntry;
}

export type SkillRefResolution =
  | { ok: true; uri: string }
  | { ok: false; error: "invalid" | "not_found" | "ambiguous"; message: string; candidates: string[] };

interface IndexedFile {
  uri: string;
  absPath: string;
  server: string;
  skill: string;
  relPath: string;
  digest: string;
  size: number;
  mimeType: string;
  binary: boolean;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function mimeTypeForPath(relPath: string): string {
  switch (path.extname(relPath).toLowerCase()) {
    case ".md": return "text/markdown";
    case ".py": return "text/x-python";
    case ".sh": return "text/x-shellscript";
    case ".js":
    case ".mjs": return "text/javascript";
    case ".ts": return "text/x-typescript";
    case ".json": return "application/json";
    case ".yaml":
    case ".yml": return "application/yaml";
    case ".csv": return "text/csv";
    case ".toml": return "application/toml";
    case ".txt":
    case "": return "text/plain";
    default: return "application/octet-stream";
  }
}

export function isBinaryBuffer(buf: Buffer): boolean {
  if (buf.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

function sha256Digest(buf: Buffer): string {
  return "sha256:" + crypto.createHash("sha256").update(buf).digest("hex");
}

export function parseSkillUri(
  raw: string,
  opts?: { allowTrailingSlash?: boolean },
): { server: string; skill: string; relSegments: string[]; canonicalUri: string } | null {
  if (typeof raw !== "string" || !raw.startsWith("skill://")) return null;
  const remainder = raw.slice("skill://".length);
  if (remainder.includes("\\") || remainder.includes("\0")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(remainder);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  if (decoded.includes("\\") || decoded.includes("\0")) return null;
  if (opts?.allowTrailingSlash && decoded.endsWith("/")) {
    decoded = decoded.slice(0, -1);
  }
  const segments = decoded.split("/");
  if (segments.length < 2) return null;
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return {
    server: segments[0],
    skill: segments[1],
    relSegments: segments.slice(2),
    canonicalUri: "skill://" + segments.map(encodeURIComponent).join("/"),
  };
}

function parseFrontmatter(buf: Buffer): { frontmatter: Record<string, unknown> } | { reason: string } {
  if (isBinaryBuffer(buf)) return { reason: "SKILL.md is binary or invalid UTF-8" };
  const lines = buf.toString("utf8").split(/\r?\n/);
  if (lines[0] !== "---") return { reason: "SKILL.md missing opening frontmatter delimiter" };
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return { reason: "SKILL.md missing closing frontmatter delimiter" };
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(lines.slice(1, endIdx).join("\n"));
  } catch (err) {
    return { reason: `invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isPlainObject(parsed)) return { reason: "frontmatter is not a mapping" };
  if (typeof parsed.name !== "string" || parsed.name.length === 0) {
    return { reason: "frontmatter name is missing or empty" };
  }
  if (typeof parsed.description !== "string" || parsed.description.trim().length === 0) {
    return { reason: "frontmatter description is missing or empty" };
  }
  return { frontmatter: parsed };
}

function levenshtein(a: string, b: string): number {
  const aa = a.toLowerCase();
  const bb = b.toLowerCase();
  const prev = Array.from({ length: bb.length + 1 }, (_, i) => i);
  for (let i = 1; i <= aa.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= bb.length; j++) {
      const upper = prev[j];
      const cost = aa[i - 1] === bb[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + cost);
      diagonal = upper;
    }
  }
  return prev[bb.length];
}

export class SkillCatalog {
  private readonly rescanIntervalMs: number;
  private readonly now: () => number;
  private hasScanned = false;
  private lastKey = "";
  private lastScanAt = 0;
  private generationInfo: GenerationInfo | null = null;
  private errorList: CatalogError[] = [];
  private metas: SkillMeta[] = [];
  private skillIndex = new Map<string, SkillEntry>();
  private fileIndex = new Map<string, IndexedFile>();
  private dirIndex = new Map<string, DirectoryChild[]>();

  constructor(
    private readonly rootDir: string | (() => string),
    opts?: { rescanIntervalMs?: number; now?: () => number },
  ) {
    this.rescanIntervalMs = opts?.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
    this.now = opts?.now ?? Date.now;
  }

  get generation(): GenerationInfo | null {
    this.ensureFresh();
    return this.generationInfo;
  }

  get errors(): CatalogError[] {
    this.ensureFresh();
    return this.errorList.map((e) => ({ ...e }));
  }

  servers(): string[] {
    this.ensureFresh();
    return [...new Set(this.metas.map((m) => m.server))].sort(compareCodeUnits);
  }

  list(server?: string): SkillEntry[] {
    this.ensureFresh();
    return this.metas
      .filter((m) => server === undefined || m.server === server)
      .map((m) => m.entry);
  }

  listWithMeta(server?: string): SkillMeta[] {
    this.ensureFresh();
    return this.metas.filter((m) => server === undefined || m.server === server);
  }

  get(uri: string): SkillEntry | null {
    this.ensureFresh();
    const parsed = parseSkillUri(uri, { allowTrailingSlash: false });
    if (!parsed) return null;
    return this.skillIndex.get(parsed.canonicalUri) ?? null;
  }

  getSkillMeta(uri: string): SkillMeta | null {
    this.ensureFresh();
    const parsed = parseSkillUri(uri, { allowTrailingSlash: false });
    if (!parsed) return null;
    return this.metas.find((m) => m.entry.uri === parsed.canonicalUri) ?? null;
  }

  readFile(uri: string): ReadFileResult | null {
    this.ensureFresh();
    const parsed = parseSkillUri(uri, { allowTrailingSlash: false });
    if (!parsed) return null;
    const indexed = this.fileIndex.get(parsed.canonicalUri);
    if (!indexed) return null;

    let needsRescan = false;
    let buf: Buffer | null = null;
    try {
      const st = fs.lstatSync(indexed.absPath);
      if (!st.isFile()) {
        needsRescan = true;
      } else {
        buf = fs.readFileSync(indexed.absPath);
      }
    } catch {
      needsRescan = true;
    }

    if (!needsRescan && buf) {
      const actualDigest = sha256Digest(buf);
      if (actualDigest === indexed.digest && buf.byteLength === indexed.size) {
        const binary = isBinaryBuffer(buf);
        return {
          uri: indexed.uri,
          mimeType: indexed.mimeType,
          size: buf.byteLength,
          digest: actualDigest,
          ...(binary ? { base64: buf.toString("base64") } : { text: buf.toString("utf8") }),
        };
      }
      needsRescan = true;
    }

    if (!needsRescan) return null;
    this.ensureFresh(true);
    const fresh = this.fileIndex.get(parsed.canonicalUri);
    if (!fresh) return null;
    try {
      const st = fs.lstatSync(fresh.absPath);
      if (!st.isFile()) return null;
      const freshBuf = fs.readFileSync(fresh.absPath);
      const digest = sha256Digest(freshBuf);
      const binary = isBinaryBuffer(freshBuf);
      return {
        uri: fresh.uri,
        mimeType: fresh.mimeType,
        size: freshBuf.byteLength,
        digest,
        ...(binary ? { base64: freshBuf.toString("base64") } : { text: freshBuf.toString("utf8") }),
      };
    } catch {
      return null;
    }
  }

  readDirectory(uri: string): DirectoryChild[] | null {
    this.ensureFresh();
    const parsed = parseSkillUri(uri, { allowTrailingSlash: true });
    if (!parsed) return null;
    const children = this.dirIndex.get(parsed.canonicalUri);
    return children ? children.map((c) => ({ ...c })) : null;
  }

  normalizeSkillRef(input: string): SkillRefResolution {
    this.ensureFresh();
    const trimmed = typeof input === "string" ? input.trim() : "";
    const fail = (error: "invalid" | "not_found" | "ambiguous", message: string, candidates = this.nearestCandidates(trimmed)): SkillRefResolution => ({
      ok: false,
      error,
      message,
      candidates,
    });
    if (trimmed.length === 0) {
      return fail("invalid", "Skill reference must be a non-empty string.");
    }
    input = trimmed;

    let rootUri: string | null = null;
    let bareName: string | null = null;
    if (input.includes("://")) {
      if (!input.startsWith("skill://")) {
        return fail("invalid", `Unsupported skill reference scheme in ${input}.`);
      }
      const strictParsed = parseSkillUri(input, { allowTrailingSlash: false });
      if (strictParsed?.relSegments.length === 1 && strictParsed.relSegments[0] === "SKILL.md") {
        rootUri = `skill://${encodeURIComponent(strictParsed.server)}/${encodeURIComponent(strictParsed.skill)}`;
      } else {
        const parsed = parseSkillUri(input, { allowTrailingSlash: true });
        if (!parsed) return fail("invalid", `Invalid skill URI: ${input}.`);
        if (parsed.relSegments.length === 0) {
          rootUri = parsed.canonicalUri;
        } else if (parsed.relSegments.length === 1 && parsed.relSegments[0] === "SKILL.md") {
          return fail("invalid", `Invalid skill URI: ${input}.`);
        } else {
          return fail("not_found", `No skill is identified by ${input}.`);
        }
      }
    } else {
      let decoded: string;
      try {
        decoded = decodeURIComponent(input);
      } catch (err) {
        if (err instanceof URIError) return fail("invalid", `Invalid percent encoding in skill reference: ${input}.`);
        throw err;
      }
      if (decoded.includes("\\") || decoded.includes("\0")) {
        return fail("invalid", "Skill references must not contain backslashes or NUL bytes.");
      }
      const hadTrailingSlash = decoded.endsWith("/");
      if (hadTrailingSlash) decoded = decoded.slice(0, -1);
      const segments = decoded.split("/");
      if (segments.some((s) => s === "" || s === "." || s === "..")) {
        return fail("invalid", "Skill references must not contain empty, dot, or parent-directory segments.");
      }
      if (segments.length === 1) {
        if (hadTrailingSlash) {
          return fail("invalid", "A bare skill name must not have a trailing slash.");
        }
        bareName = segments[0];
      } else if (segments.length === 2) {
        rootUri = `skill://${segments.map(encodeURIComponent).join("/")}`;
      } else {
        return fail("invalid", "Skill references must be a skill URI, <server>/<skill>, or a unique skill name.");
      }
    }

    if (bareName !== null) {
      const matches = this.metas.filter((m) => m.skill === bareName);
      if (matches.length === 1) return { ok: true, uri: matches[0].entry.uri };
      if (matches.length > 1) {
        return {
          ok: false,
          error: "ambiguous",
          message: `Skill name ${bareName} is ambiguous across servers.`,
          candidates: matches.map((m) => m.entry.uri),
        };
      }
      return fail("not_found", `No published skill named ${bareName}.`);
    }

    const skillUri = `${rootUri}/SKILL.md`;
    if (this.skillIndex.has(skillUri)) return { ok: true, uri: skillUri };
    return fail("not_found", `No published skill found for ${input}.`);
  }

  nearestCandidates(query: string, limit = 5): string[] {
    this.ensureFresh();
    if (this.metas.length === 0 || limit <= 0) return [];
    const q = query.toLowerCase();
    const ranked = this.metas.map((m) => {
      const targets = [m.skill, `${m.server}/${m.skill}`, m.entry.uri];
      const substring = targets.some((t) => {
        const x = t.toLowerCase();
        return x.includes(q) || q.includes(x);
      });
      const distance = Math.min(...targets.map((t) => levenshtein(q, t)));
      return { uri: m.entry.uri, score: distance - (substring ? 1000 : 0) };
    });
    ranked.sort((a, b) => a.score - b.score || compareCodeUnits(a.uri, b.uri));
    return [...new Set(ranked.slice(0, limit).map((r) => r.uri))];
  }

  private ensureFresh(force = false): void {
    const root = typeof this.rootDir === "function" ? this.rootDir() : this.rootDir;
    let realRoot: string | null = null;
    let key: string;
    try {
      const resolved = fs.realpathSync(root);
      if (fs.statSync(resolved).isDirectory()) realRoot = resolved;
    } catch {
      realRoot = null;
    }

    if (!realRoot) {
      key = `missing:${root}`;
    } else {
      let genKey = "none";
      try {
        const st = fs.lstatSync(path.join(realRoot, ".generation"));
        genKey = `${st.ino}:${st.mtimeMs}:${st.size}`;
      } catch {}
      key = `${root}\0${realRoot}\0${genKey}`;
    }

    if (this.hasScanned && !force && key === this.lastKey && (this.now() - this.lastScanAt < this.rescanIntervalMs)) {
      return;
    }
    this.hasScanned = true;
    this.lastKey = key;
    this.lastScanAt = this.now();
    this.scan(realRoot);
  }

  private scan(realRoot: string | null): void {
    this.generationInfo = null;
    this.errorList = [];
    this.metas = [];
    this.skillIndex = new Map();
    this.fileIndex = new Map();
    this.dirIndex = new Map();
    if (!realRoot) return;

    const generationPath = path.join(realRoot, ".generation");
    try {
      const genStat = fs.lstatSync(generationPath);
      if (!genStat.isFile()) {
        this.errorList.push({ path: ".generation", reason: ".generation is not a regular file" });
      } else {
        try {
          const parsed = JSON.parse(fs.readFileSync(generationPath, "utf8"));
          if (isPlainObject(parsed) && typeof parsed.id === "string" && parsed.id.trim().length > 0) {
            this.generationInfo = parsed as GenerationInfo;
          } else {
            this.errorList.push({ path: ".generation", reason: "generation metadata is not an object with non-empty string id" });
          }
        } catch (err) {
          this.errorList.push({ path: ".generation", reason: `invalid generation JSON: ${err instanceof Error ? err.message : String(err)}` });
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        this.errorList.push({ path: ".generation", reason: err instanceof Error ? err.message : String(err) });
      }
    }

    let serverNames: string[] = [];
    try {
      serverNames = fs.readdirSync(realRoot).sort(compareCodeUnits);
    } catch (err) {
      this.errorList.push({ path: ".", reason: err instanceof Error ? err.message : String(err) });
      return;
    }

    for (const serverName of serverNames) {
      if (serverName.startsWith(".")) continue;
      const serverPath = path.join(realRoot, serverName);
      let serverStat: fs.Stats;
      try {
        serverStat = fs.lstatSync(serverPath);
      } catch {
        continue;
      }
      if (serverStat.isSymbolicLink()) {
        this.errorList.push({ path: serverName, reason: "symlink skipped" });
        continue;
      }
      if (!serverStat.isDirectory()) continue;
      if (!SERVER_NAME_RE.test(serverName)) continue;

      let skillDirs: string[] = [];
      try {
        skillDirs = fs.readdirSync(serverPath).sort(compareCodeUnits);
      } catch (err) {
        this.errorList.push({ path: serverName, reason: err instanceof Error ? err.message : String(err) });
        continue;
      }

      for (const skillDir of skillDirs) {
        if (skillDir.startsWith(".")) continue;
        const skillPath = path.join(serverPath, skillDir);
        const relSkill = `${serverName}/${skillDir}`;
        let skillStat: fs.Stats;
        try {
          skillStat = fs.lstatSync(skillPath);
        } catch {
          continue;
        }
        if (skillStat.isSymbolicLink()) {
          this.errorList.push({ path: relSkill, reason: "symlink skipped" });
          continue;
        }
        if (!skillStat.isDirectory()) continue;

        const skillMdPath = path.join(skillPath, "SKILL.md");
        const skillMdRel = `${relSkill}/SKILL.md`;
        let skillMdStat: fs.Stats;
        try {
          skillMdStat = fs.lstatSync(skillMdPath);
        } catch (err: any) {
          if (err?.code === "ENOENT") continue;
          this.errorList.push({ path: skillMdRel, reason: err instanceof Error ? err.message : String(err) });
          continue;
        }
        if (skillMdStat.isSymbolicLink()) {
          this.errorList.push({ path: skillMdRel, reason: "SKILL.md is a symlink" });
          continue;
        }
        if (!skillMdStat.isFile()) {
          this.errorList.push({ path: skillMdRel, reason: "SKILL.md is not a regular file" });
          continue;
        }
        if (!SKILL_NAME_RE.test(skillDir) || skillDir.length > 64) {
          this.errorList.push({ path: relSkill, reason: "invalid skill directory name" });
          continue;
        }

        if (skillMdStat.size > MAX_SKILL_TOTAL_BYTES) {
          this.errorList.push({ path: relSkill, reason: `skill exceeds ${MAX_SKILL_TOTAL_BYTES} bytes` });
          continue;
        }

        let skillMdBuf: Buffer;
        try {
          skillMdBuf = fs.readFileSync(skillMdPath);
        } catch (err) {
          this.errorList.push({ path: skillMdRel, reason: err instanceof Error ? err.message : String(err) });
          continue;
        }
        const fm = parseFrontmatter(skillMdBuf);
        if ("reason" in fm) {
          this.errorList.push({ path: skillMdRel, reason: fm.reason });
          continue;
        }
        if (fm.frontmatter.name !== skillDir) {
          this.errorList.push({ path: skillMdRel, reason: "frontmatter name does not match skill directory name" });
          continue;
        }

        const files: IndexedFile[] = [];
        let totalSize = 0;
        const walk = (dirAbs: string, relSegments: string[]): CatalogError | null => {
          let names: string[];
          try {
            names = fs.readdirSync(dirAbs).sort(compareCodeUnits);
          } catch (err) {
            const rel = [serverName, skillDir, ...relSegments].join("/");
            return { path: rel, reason: err instanceof Error ? err.message : String(err) };
          }
          for (const name of names) {
            if (name.startsWith(".")) continue;
            const fullPath = path.join(dirAbs, name);
            const segments = [...relSegments, name];
            const relPosix = segments.join("/");
            const errorPath = `${serverName}/${skillDir}/${relPosix}`;
            let st: fs.Stats;
            try {
              st = fs.lstatSync(fullPath);
            } catch (err) {
              return { path: errorPath, reason: err instanceof Error ? err.message : String(err) };
            }
            if (st.isSymbolicLink()) {
              this.errorList.push({ path: errorPath, reason: "symlink skipped" });
              continue;
            }
            if (st.isDirectory()) {
              const subErr = walk(fullPath, segments);
              if (subErr) return subErr;
              continue;
            }
            if (!st.isFile()) continue;
            if (files.length + 1 > MAX_SKILL_FILES) {
              return { path: relSkill, reason: `skill exceeds ${MAX_SKILL_FILES} files` };
            }
            if (totalSize + st.size > MAX_SKILL_TOTAL_BYTES) {
              return { path: relSkill, reason: `skill exceeds ${MAX_SKILL_TOTAL_BYTES} bytes` };
            }
            let buf: Buffer;
            try {
              buf = fs.readFileSync(fullPath);
            } catch (err) {
              return { path: errorPath, reason: err instanceof Error ? err.message : String(err) };
            }
            if (totalSize + buf.byteLength > MAX_SKILL_TOTAL_BYTES) {
              return { path: relSkill, reason: `skill exceeds ${MAX_SKILL_TOTAL_BYTES} bytes` };
            }
            totalSize += buf.byteLength;
            const uri = `skill://${serverName}/${skillDir}/${segments.map(encodeURIComponent).join("/")}`;
            files.push({
              uri,
              absPath: fullPath,
              server: serverName,
              skill: skillDir,
              relPath: relPosix,
              digest: sha256Digest(buf),
              size: buf.byteLength,
              mimeType: mimeTypeForPath(relPosix),
              binary: isBinaryBuffer(buf),
            });
          }
          return null;
        };

        const abortError = walk(skillPath, []);
        if (abortError) {
          this.errorList.push(abortError);
          continue;
        }

        const rootUri = `skill://${serverName}/${skillDir}`;
        const skillMdUri = `${rootUri}/SKILL.md`;
        const sorted = [...files].sort((a, b) => compareCodeUnits(a.uri, b.uri));
        const entry: SkillEntry = {
          uri: skillMdUri,
          frontmatter: fm.frontmatter,
          resources: sorted.map((f) => ({ uri: f.uri, digest: f.digest, size: f.size })),
        };
        this.metas.push({ server: serverName, skill: skillDir, rootUri, entry });
        this.skillIndex.set(skillMdUri, entry);
        for (const f of files) this.fileIndex.set(f.uri, f);
      }
    }

    this.metas.sort((a, b) => compareCodeUnits(a.entry.uri, b.entry.uri));
    this.buildDirectoryIndex();
  }

  private buildDirectoryIndex(): void {
    const children = new Map<string, Map<string, DirectoryChild>>();
    const ensure = (dirUri: string) => {
      if (!children.has(dirUri)) children.set(dirUri, new Map());
    };
    const addChild = (dirUri: string, child: DirectoryChild) => {
      ensure(dirUri);
      children.get(dirUri)!.set(child.uri, child);
    };

    for (const f of this.fileIndex.values()) {
      const rootUri = `skill://${f.server}/${f.skill}`;
      ensure(rootUri);
      const parts = f.relPath.split("/");
      let parent = rootUri;
      const encoded = parts.map(encodeURIComponent);
      for (let i = 0; i < parts.length - 1; i++) {
        const dirUri = `${rootUri}/${encoded.slice(0, i + 1).join("/")}`;
        ensure(dirUri);
        addChild(parent, { uri: dirUri, name: parts[i], mimeType: "inode/directory" });
        parent = dirUri;
      }
      addChild(parent, { uri: f.uri, name: parts[parts.length - 1], mimeType: f.mimeType });
    }

    this.dirIndex = new Map();
    for (const [dirUri, childMap] of children) {
      this.dirIndex.set(dirUri, [...childMap.values()].sort((a, b) => compareCodeUnits(a.uri, b.uri)));
    }
  }
}
