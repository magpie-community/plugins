import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { loadRuntimeEnv } from "../src/config.ts";
import { createToolsApp } from "../src/index.ts";
import { JsonRpcError, McpHttpHandler, type McpServerDef } from "../src/mcp-http.ts";
import {
  isBinaryBuffer,
  MAX_SKILL_FILES,
  MAX_SKILL_TOTAL_BYTES,
  mimeTypeForPath,
  parseSkillUri,
  SkillCatalog,
} from "../src/skills/catalog.ts";
import { createSkillsServerDef, SKILLS_SERVER_DESCRIPTION } from "../src/skills/index.ts";

let tmpDir: string;
let rootDir: string;
const originalEnv: Record<string, string | undefined> = {
  SKILLS_DIR: process.env.SKILLS_DIR,
  SKILLS_DECLARE_EXTENSION: process.env.SKILLS_DECLARE_EXTENSION,
  TOOLS_MCP_TOKEN: process.env.TOOLS_MCP_TOKEN,
};

function sha256(buf: Buffer | string): string {
  return "sha256:" + crypto.createHash("sha256").update(buf).digest("hex");
}

function writeSkill(
  server: string,
  skill: string,
  files: Record<string, string | Buffer> = {},
  frontmatter = "",
): string {
  const dir = path.join(rootDir, server, skill);
  fs.mkdirSync(dir, { recursive: true });
  const fm = frontmatter || `---\nname: ${skill}\ndescription: Usage manual for ${skill}.\n---\n\nFollow these instructions.\n`;
  fs.writeFileSync(path.join(dir, "SKILL.md"), fm);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return `skill://${server}/${skill}/SKILL.md`;
}

function catalog(): SkillCatalog {
  return new SkillCatalog(rootDir, { rescanIntervalMs: 60_000 });
}

async function rpc(handler: McpHttpHandler, method: string, params: unknown = {}, id: unknown = 1): Promise<any> {
  const res = await handler.handleHttp(new Request("http://127.0.0.1/mcp/skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  }));
  return res.json();
}

function skillsHandler(c: SkillCatalog): McpHttpHandler {
  return new McpHttpHandler(createSkillsServerDef(c));
}

function toolText(body: any): string {
  return body.result.content[0].text;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-skills-test-"));
  rootDir = path.join(tmpDir, "skills");
  fs.mkdirSync(rootDir, { recursive: true });
  process.env.SKILLS_DIR = rootDir;
  process.env.TOOLS_MCP_TOKEN = "test-mcp-token-0123456789abcdef";
  delete process.env.SKILLS_DECLARE_EXTENSION;
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("skill catalog entries and validation", () => {
  test("digest and size match crypto SHA-256 and byte length; entry shape is exact and sorted", () => {
    writeSkill("search", "alpha", {
      "references/z.md": "zz",
      "references/a.md": "a",
      "data.json": '{"x":1}',
    });
    const c = catalog();
    const entries = c.list();
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(Object.keys(entry)).toEqual(["uri", "frontmatter", "resources"]);
    expect(entry.uri).toBe("skill://search/alpha/SKILL.md");
    const uris = entry.resources.map((r) => r.uri);
    expect(uris).toEqual([...uris].sort());
    expect(uris).toContain("skill://search/alpha/SKILL.md");
    for (const r of entry.resources) {
      expect(Object.keys(r)).toEqual(["uri", "digest", "size"]);
      expect(r).not.toHaveProperty("server");
      expect(r).not.toHaveProperty("skill");
      expect(r).not.toHaveProperty("mimeType");
      expect(r).not.toHaveProperty("binary");
    }
    const data = entry.resources.find((r) => r.uri.endsWith("/data.json"))!;
    expect(data.digest).toBe(sha256('{"x":1}'));
    expect(data.size).toBe(Buffer.byteLength('{"x":1}'));
    const skillMd = fs.readFileSync(path.join(rootDir, "search", "alpha", "SKILL.md"));
    expect(entry.resources.find((r) => r.uri === entry.uri)!.digest).toBe(sha256(skillMd));
  });

  test("frontmatter passes through nested metadata and tolerates CRLF", () => {
    writeSkill("search", "crlf-skill", {}, "---\r\nname: crlf-skill\r\ndescription: CRLF manual\r\nmetadata:\r\n  owner: platform\r\n  priority: 7\r\n---\r\n\r\nBody\r\n");
    const entry = catalog().get("skill://search/crlf-skill/SKILL.md")!;
    expect(entry.frontmatter.name).toBe("crlf-skill");
    expect((entry.frontmatter.metadata as any).owner).toBe("platform");
    expect((entry.frontmatter.metadata as any).priority).toBe(7);
  });

  test("invalid frontmatter variants skip only the invalid skill and record errors", () => {
    writeSkill("search", "good");
    writeSkill("search", "wrong-name", {}, "---\nname: other\ndescription: valid\n---\nbody");
    writeSkill("search", "missing-description", {}, "---\nname: missing-description\n---\nbody");
    writeSkill("search", "empty-description", {}, "---\nname: empty-description\ndescription: '   '\n---\nbody");
    writeSkill("search", "bad-yaml", {}, "---\nname: bad-yaml\ndescription: [\n---\nbody");
    writeSkill("search", "no-close", {}, "---\nname: no-close\ndescription: valid\nbody");
    writeSkill("search", "no-open", {}, "name: no-open\ndescription: valid\n---\nbody");
    const c = catalog();
    expect(c.list().map((e) => e.uri)).toEqual(["skill://search/good/SKILL.md"]);
    const paths = c.errors.map((e) => e.path);
    for (const skill of ["wrong-name", "missing-description", "empty-description", "bad-yaml", "no-close", "no-open"]) {
      expect(paths).toContain(`search/${skill}/SKILL.md`);
    }
  });

  test("invalid skill directory names and malformed generation metadata are reported", () => {
    writeSkill("search", "Bad_Name");
    fs.writeFileSync(path.join(rootDir, ".generation"), "not json");
    const c = catalog();
    expect(c.list()).toEqual([]);
    expect(c.generation).toBeNull();
    expect(c.errors.map((e) => `${e.path}:${e.reason}`).join("\n")).toContain("search/Bad_Name:invalid skill directory name");
    expect(c.errors.some((e) => e.path === ".generation" && e.reason.includes("invalid generation JSON"))).toBe(true);
  });

  test("dotfiles and dotdirs are ignored silently", () => {
    writeSkill("search", "dots", {
      ".hidden": "x",
      ".git/config": "x",
      "visible.md": "ok",
    });
    const c = catalog();
    const uris = c.list()[0].resources.map((r) => r.uri);
    expect(uris.some((u) => u.includes("/."))).toBe(false);
    expect(uris).toContain("skill://search/dots/visible.md");
    expect(c.errors).toEqual([]);
  });

  test("mime types and binary detection follow the contract", () => {
    expect(mimeTypeForPath("a.md")).toBe("text/markdown");
    expect(mimeTypeForPath("a.py")).toBe("text/x-python");
    expect(mimeTypeForPath("a.sh")).toBe("text/x-shellscript");
    expect(mimeTypeForPath("a.js")).toBe("text/javascript");
    expect(mimeTypeForPath("a.mjs")).toBe("text/javascript");
    expect(mimeTypeForPath("a.ts")).toBe("text/x-typescript");
    expect(mimeTypeForPath("a.json")).toBe("application/json");
    expect(mimeTypeForPath("a.yaml")).toBe("application/yaml");
    expect(mimeTypeForPath("a.yml")).toBe("application/yaml");
    expect(mimeTypeForPath("a.csv")).toBe("text/csv");
    expect(mimeTypeForPath("a.toml")).toBe("application/toml");
    expect(mimeTypeForPath("a.txt")).toBe("text/plain");
    expect(mimeTypeForPath("extensionless")).toBe("text/plain");
    expect(mimeTypeForPath("image.png")).toBe("application/octet-stream");
    expect(isBinaryBuffer(Buffer.from([0x41, 0x00]))).toBe(true);
    expect(isBinaryBuffer(Buffer.from([0xff, 0xfe]))).toBe(true);
    expect(isBinaryBuffer(Buffer.from("utf8 ✓"))).toBe(false);
  });

  test("parseSkillUri canonicalizes and rejects traversal, slash tricks, backslashes and NUL", () => {
    expect(parseSkillUri("skill://search/alpha/SKILL.md")!.canonicalUri).toBe("skill://search/alpha/SKILL.md");
    expect(parseSkillUri("skill://search/alpha/")).toBeNull();
    expect(parseSkillUri("skill://search/alpha/", { allowTrailingSlash: true })!.canonicalUri).toBe("skill://search/alpha");
    for (const bad of [
      "skill://search/../SKILL.md",
      "skill://search/%2e%2e/SKILL.md",
      "skill://search/%2E%2E%2FSKILL.md",
      "skill://search/alpha\\x",
      "skill://search/alpha/%5c",
      "skill://search/alpha/%00",
      "skill:///etc/passwd",
      "file:///etc/passwd",
    ]) {
      expect(parseSkillUri(bad)).toBeNull();
    }
  });
});

describe("skill catalog filesystem safety and freshness", () => {
  test("symlink files and subdirs are skipped with errors while valid siblings load", () => {
    writeSkill("search", "links", { "valid.md": "valid" });
    const dir = path.join(rootDir, "search", "links");
    fs.writeFileSync(path.join(tmpDir, "outside.txt"), "outside");
    fs.symlinkSync(path.join(tmpDir, "outside.txt"), path.join(dir, "linked.md"));
    fs.mkdirSync(path.join(tmpDir, "outside-dir"));
    fs.symlinkSync(path.join(tmpDir, "outside-dir"), path.join(dir, "linked-dir"));
    const c = catalog();
    const uris = c.list()[0].resources.map((r) => r.uri);
    expect(uris).toContain("skill://search/links/valid.md");
    expect(uris.some((u) => u.includes("linked"))).toBe(false);
    expect(c.errors.some((e) => e.path === "search/links/linked.md" && e.reason === "symlink skipped")).toBe(true);
    expect(c.errors.some((e) => e.path === "search/links/linked-dir" && e.reason === "symlink skipped")).toBe(true);
  });

  test("symlink SKILL.md is skipped with an error", () => {
    writeSkill("search", "real");
    const dir = path.join(rootDir, "search", "bad-link");
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(rootDir, "search", "real", "SKILL.md"), path.join(dir, "SKILL.md"));
    const c = catalog();
    expect(c.list().map((e) => e.uri)).toEqual(["skill://search/real/SKILL.md"]);
    expect(c.errors).toContainEqual({ path: "search/bad-link/SKILL.md", reason: "SKILL.md is a symlink" });
  });

  test(".generation symlink is not followed and records an error", () => {
    writeSkill("search", "gen-symlink");
    const target = path.join(tmpDir, "real-generation.json");
    fs.writeFileSync(target, JSON.stringify({ id: "must-not-be-followed" }));
    fs.symlinkSync(target, path.join(rootDir, ".generation"));
    const c = catalog();
    expect(c.list()).toHaveLength(1);
    expect(c.generation).toBeNull();
    expect(c.errors).toContainEqual({ path: ".generation", reason: ".generation is not a regular file" });
  });

  test("skills over 16 MiB are skipped before loading oversized content", () => {
    writeSkill("search", "oversized-supporting");
    const supporting = path.join(rootDir, "search", "oversized-supporting", "big.bin");
    fs.writeFileSync(supporting, "");
    fs.truncateSync(supporting, MAX_SKILL_TOTAL_BYTES + 1);

    writeSkill("search", "oversized-skill-md");
    fs.truncateSync(path.join(rootDir, "search", "oversized-skill-md", "SKILL.md"), MAX_SKILL_TOTAL_BYTES + 1);

    const c = catalog();
    expect(c.list()).toEqual([]);
    expect(c.errors).toContainEqual({ path: "search/oversized-supporting", reason: `skill exceeds ${MAX_SKILL_TOTAL_BYTES} bytes` });
    expect(c.errors).toContainEqual({ path: "search/oversized-skill-md", reason: `skill exceeds ${MAX_SKILL_TOTAL_BYTES} bytes` });
  });

  test("more than 512 files aborts the skill; exactly 512 files is accepted", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_SKILL_FILES - 1; i++) many[`f${String(i).padStart(3, "0")}.txt`] = "x";
    writeSkill("search", "at-limit", many);
    expect(catalog().list().map((e) => e.uri)).toEqual(["skill://search/at-limit/SKILL.md"]);

    fs.rmSync(path.join(rootDir, "search", "at-limit"), { recursive: true, force: true });
    const tooMany = { ...many, "f511-extra.txt": "x", "f512-extra.txt": "x" };
    writeSkill("search", "over-limit", tooMany);
    const c = catalog();
    expect(c.list()).toEqual([]);
    expect(c.errors.some((e) => e.path === "search/over-limit" && e.reason.includes("512"))).toBe(true);
  });

  test("missing root yields an empty catalog without crashing", () => {
    const c = new SkillCatalog(path.join(tmpDir, "does-not-exist"));
    expect(c.list()).toEqual([]);
    expect(c.generation).toBeNull();
    expect(c.errors).toEqual([]);
    expect(c.readFile("skill://search/x/SKILL.md")).toBeNull();
  });

  test("atomic symlink swap plus new .generation is picked up without restart", () => {
    const gen1 = path.join(tmpDir, "skills.d", "gen1");
    const gen2 = path.join(tmpDir, "skills.d", "gen2");
    fs.mkdirSync(gen1, { recursive: true });
    fs.mkdirSync(gen2, { recursive: true });
    const link = path.join(tmpDir, "skills-link");
    rootDir = gen1;
    writeSkill("search", "one");
    fs.writeFileSync(path.join(gen1, ".generation"), JSON.stringify({ id: "gen1" }));
    rootDir = gen2;
    writeSkill("search", "two");
    fs.writeFileSync(path.join(gen2, ".generation"), JSON.stringify({ id: "gen2" }));
    fs.symlinkSync(gen1, link);
    const c = new SkillCatalog(link);
    expect(c.list()[0].uri).toBe("skill://search/one/SKILL.md");
    expect(c.generation?.id).toBe("gen1");
    const next = path.join(tmpDir, "next-link");
    fs.symlinkSync(gen2, next);
    fs.renameSync(next, link);
    expect(c.generation?.id).toBe("gen2");
    expect(c.list().map((e) => e.uri)).toEqual(["skill://search/two/SKILL.md"]);
  });

  test("60 second TTL rescan uses the injected clock", () => {
    writeSkill("search", "before");
    let now = 1_000_000;
    const c = new SkillCatalog(rootDir, { now: () => now });
    expect(c.list()[0].uri).toContain("/before/");
    writeSkill("search", "after");
    now += 59_999;
    expect(c.list().some((e) => e.uri.includes("/after/"))).toBe(false);
    now += 1;
    expect(c.list().some((e) => e.uri.includes("/after/"))).toBe(true);
  });

  test("readFile rejects unlisted paths and traversal attempts", () => {
    writeSkill("search", "safe", { "a.txt": "a" });
    const c = catalog();
    for (const bad of [
      "skill://search/missing/SKILL.md",
      "skill://search/safe/missing.txt",
      "skill://search/safe/../SKILL.md",
      "skill://search/safe/%2e%2e/SKILL.md",
      "skill://search/safe/%2E%2E%2FSKILL.md",
      "skill://search/safe/\\",
      "skill://search/safe/%5c",
      "skill://search/safe/%00",
      "/etc/passwd",
      "skill:///etc/passwd",
      "file:///etc/passwd",
    ]) {
      expect(c.readFile(bad)).toBeNull();
    }
  });

  test("content changed on disk after scan is rescanned once and served with fresh digest", () => {
    writeSkill("search", "mutable", { "a.txt": "old" });
    const c = catalog();
    const uri = "skill://search/mutable/a.txt";
    const before = c.readFile(uri)!;
    expect(before.text).toBe("old");
    expect(before.digest).toBe(sha256("old"));
    fs.writeFileSync(path.join(rootDir, "search", "mutable", "a.txt"), "new-content");
    const after = c.readFile(uri)!;
    expect(after.text).toBe("new-content");
    expect(after.digest).toBe(sha256("new-content"));
    expect(after.size).toBe(Buffer.byteLength("new-content"));
  });

  test("binary files return base64 from readFile and directory indexes contain direct children only", () => {
    const binary = Buffer.from([0xff, 0x00, 0x41]);
    writeSkill("search", "dirs", {
      "bin.dat": binary,
      "references/guide.md": "guide",
      "references/deep/nested.md": "nested",
    });
    const c = catalog();
    const file = c.readFile("skill://search/dirs/bin.dat")!;
    expect(file.text).toBeUndefined();
    expect(file.base64).toBe(binary.toString("base64"));
    const rootChildren = c.readDirectory("skill://search/dirs/")!;
    expect(rootChildren.map((x) => x.name).sort()).toEqual(["SKILL.md", "bin.dat", "references"]);
    expect(rootChildren.find((x) => x.name === "references")!.mimeType).toBe("inode/directory");
    expect(rootChildren.some((x) => x.name === "nested.md")).toBe(false);
    const sub = c.readDirectory("skill://search/dirs/references")!;
    expect(sub.map((x) => x.name).sort()).toEqual(["deep", "guide.md"]);
    expect(c.readDirectory("skill://search/dirs/references/guide.md")).toBeNull();
    expect(c.readDirectory("skill://search/unknown")).toBeNull();
  });

  test.skipIf(process.getuid?.() === 0)("skill with an unreadable subdirectory is skipped entirely while sibling loads", () => {
    writeSkill("search", "good", { "note.md": "ok" });
    writeSkill("search", "unreadable-dir", { "good.md": "readable", "secret/nested.md": "hidden" });
    const blockedDir = path.join(rootDir, "search", "unreadable-dir", "secret");
    fs.chmodSync(blockedDir, 0o000);
    try {
      const c = catalog();
      expect(c.list().map((e) => e.uri)).toEqual(["skill://search/good/SKILL.md"]);
      expect(c.get("skill://search/unreadable-dir/SKILL.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-dir/SKILL.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-dir/good.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-dir/secret/nested.md")).toBeNull();
      expect(c.readDirectory("skill://search/unreadable-dir")).toBeNull();
      expect(c.errors.filter((e) => e.path.startsWith("search/unreadable-dir"))).toHaveLength(1);
      expect(c.errors.some((e) => e.path === "search/unreadable-dir/secret" && e.reason.length > 0)).toBe(true);
      expect(c.get("skill://search/good/SKILL.md")).not.toBeNull();
      expect(c.readFile("skill://search/good/note.md")?.text).toBe("ok");
    } finally {
      fs.chmodSync(blockedDir, 0o755);
    }
  });

  test.skipIf(process.getuid?.() === 0)("skill with an unreadable file is skipped entirely while sibling loads", () => {
    writeSkill("search", "good", { "note.md": "ok" });
    writeSkill("search", "unreadable-file", { "good.md": "readable", "references/locked.md": "locked" });
    const blockedFile = path.join(rootDir, "search", "unreadable-file", "references", "locked.md");
    fs.chmodSync(blockedFile, 0o000);
    try {
      const c = catalog();
      expect(c.list().map((e) => e.uri)).toEqual(["skill://search/good/SKILL.md"]);
      expect(c.get("skill://search/unreadable-file/SKILL.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-file/SKILL.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-file/good.md")).toBeNull();
      expect(c.readFile("skill://search/unreadable-file/references/locked.md")).toBeNull();
      expect(c.readDirectory("skill://search/unreadable-file")).toBeNull();
      expect(c.errors.filter((e) => e.path.startsWith("search/unreadable-file"))).toHaveLength(1);
      expect(c.errors.some((e) => e.path === "search/unreadable-file/references/locked.md" && e.reason.length > 0)).toBe(true);
      expect(c.get("skill://search/good/SKILL.md")).not.toBeNull();
      expect(c.readFile("skill://search/good/note.md")?.text).toBe("ok");
    } finally {
      fs.chmodSync(blockedFile, 0o644);
    }
  });
});

describe("skill reference normalization", () => {
  test("accepts all four forms and rejects unknown or traversal references", () => {
    writeSkill("search", "manual");
    const c = catalog();
    const uri = "skill://search/manual/SKILL.md";
    for (const input of [uri, "skill://search/manual", "skill://search/manual/", "search/manual", "search/manual/", "manual", "  manual\n"]) {
      expect(c.normalizeSkillRef(input)).toEqual({ ok: true, uri });
    }
    expect(c.normalizeSkillRef("search/../manual").ok).toBe(false);
    expect(c.normalizeSkillRef("skill://search/manual/SKILL.md/").error).toBe("invalid");
    expect(c.normalizeSkillRef("file:///etc/passwd").error).toBe("invalid");
    const missing = c.normalizeSkillRef("search/absent");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toBe("not_found");
      expect(missing.candidates).toContain(uri);
    }
  });

  test("bare names ambiguous across servers list both candidates", () => {
    writeSkill("search", "shared");
    writeSkill("image", "shared");
    const c = catalog();
    const r = c.normalizeSkillRef("shared");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("ambiguous");
      expect(r.candidates).toEqual(expect.arrayContaining([
        "skill://search/shared/SKILL.md",
        "skill://image/shared/SKILL.md",
      ]));
    }
  });
});

describe("skills MCP server", () => {
  test("tools/list exposes list/get/read with actionable descriptions under 300 chars", async () => {
    writeSkill("search", "manual");
    const body = await rpc(skillsHandler(catalog()), "tools/list");
    const tools = body.result.tools;
    expect(tools.map((t: any) => t.name)).toEqual(["list", "get", "read"]);
    for (const t of tools) {
      expect(t.description.length).toBeLessThan(300);
      expect(t.description.length).toBeGreaterThan(80);
    }
  });

  test("list tool handles full, filtered, unknown filter and empty catalog cases", async () => {
    writeSkill("search", "manual", { "a.md": "a" });
    writeSkill("image", "paint");
    const h = skillsHandler(catalog());
    const full = await rpc(h, "tools/call", { name: "list", arguments: {} });
    expect(full.result.isError).toBeUndefined();
    expect(toolText(full)).toContain("2 skills (generation unknown). Load one with get");
    expect(toolText(full)).toContain("- manual — server: search — uri: skill://search/manual/SKILL.md — 2 files,");
    expect(toolText(full)).toContain("  Usage manual for manual.");

    const filtered = await rpc(h, "tools/call", { name: "list", arguments: { server: "image" } });
    expect(toolText(filtered)).toContain("1 skill (generation unknown).");
    expect(toolText(filtered)).not.toContain("server: search");

    const unknown = await rpc(h, "tools/call", { name: "list", arguments: { server: "unknown" } });
    expect(unknown.result.isError).toBeUndefined();
    expect(toolText(unknown)).toContain("Servers with skills: image, search");

    const empty = await rpc(skillsHandler(new SkillCatalog(path.join(tmpDir, "empty"))), "tools/call", { name: "list", arguments: {} });
    expect(empty.result.isError).toBeUndefined();
    expect(toolText(empty)).toBe("No skills published (generation unknown).");
  });

  test("generation id appears in list output", async () => {
    writeSkill("search", "manual");
    fs.writeFileSync(path.join(rootDir, ".generation"), JSON.stringify({ id: "2026-01-01+abc123" }));
    const body = await rpc(skillsHandler(catalog()), "tools/call", { name: "list", arguments: {} });
    expect(toolText(body)).toContain("generation 2026-01-01+abc123");
  });

  test("get resolves all reference forms and returns header, verbatim SKILL.md, files and note", async () => {
    writeSkill("search", "manual", { "references/guide.md": "guide" });
    const h = skillsHandler(catalog());
    const uri = "skill://search/manual/SKILL.md";
    for (const input of [uri, "skill://search/manual", "search/manual", "manual"]) {
      const body = await rpc(h, "tools/call", { name: "get", arguments: { uri: input } });
      expect(body.result.isError).toBeUndefined();
      const text = toolText(body);
      expect(text).toContain(`uri: ${uri}\nroot: skill://search/manual\ndigest: sha256:`);
      expect(text).toContain("Follow these instructions.");
      expect(text).toContain("Files in this skill:\n- skill://search/manual/references/guide.md (5 bytes)");
      expect(text).toContain("Note: Relative paths in SKILL.md resolve against skill://search/manual/; read them with the `read` tool. Files are delivered as text only and nothing is installed locally.");
    }
  });

  test("get shows (none) without supporting files and reports nearest/ambiguous candidates", async () => {
    writeSkill("search", "manual");
    writeSkill("image", "manual");
    writeSkill("search", "unique-manual");
    const h = skillsHandler(catalog());
    const bare = await rpc(h, "tools/call", { name: "get", arguments: { uri: "search/manual" } });
    expect(toolText(bare)).toContain("Files in this skill:\n- (none)");
    const missing = await rpc(h, "tools/call", { name: "get", arguments: { uri: "search/uniqe-manual" } });
    expect(missing.result.isError).toBe(true);
    expect(toolText(missing)).toContain("Nearest candidates:");
    expect(toolText(missing)).toContain("skill://search/unique-manual/SKILL.md");
    const ambiguous = await rpc(h, "tools/call", { name: "get", arguments: { uri: "manual" } });
    expect(ambiguous.result.isError).toBe(true);
    expect(toolText(ambiguous)).toContain("skill://search/manual/SKILL.md");
    expect(toolText(ambiguous)).toContain("skill://image/manual/SKILL.md");
  });

  test("read returns text files, truncates over 256 KiB, errors on binary, and lists directories", async () => {
    const large = "é".repeat(140 * 1024);
    writeSkill("search", "reader", {
      "small.txt": "hello",
      "large.txt": large,
      "bin.dat": Buffer.from([0x00, 0x41]),
      "references/guide.md": "guide",
    });
    const h = skillsHandler(catalog());
    const small = await rpc(h, "tools/call", { name: "read", arguments: { uri: "skill://search/reader/small.txt" } });
    expect(small.result.isError).toBeUndefined();
    expect(toolText(small)).toContain("uri: skill://search/reader/small.txt\nmimeType: text/plain\nsize: 5\ndigest: sha256:");
    expect(toolText(small)).toContain("\n\nhello");

    const truncated = await rpc(h, "tools/call", { name: "read", arguments: { uri: "skill://search/reader/large.txt" } });
    const tt = toolText(truncated);
    expect(tt).toContain("[truncated: output limited to 262144 bytes of UTF-8 text]");
    const content = tt.split("\n\n")[1];
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(256 * 1024);
    expect(Buffer.from(content, "utf8").toString("utf8")).toBe(content);

    const binary = await rpc(h, "tools/call", { name: "read", arguments: { uri: "skill://search/reader/bin.dat" } });
    expect(binary.result.isError).toBe(true);
    expect(toolText(binary)).toContain("Binary file:");

    for (const uri of ["skill://search/reader/references", "skill://search/reader/references/"]) {
      const dir = await rpc(h, "tools/call", { name: "read", arguments: { uri } });
      expect(dir.result.isError).toBeUndefined();
      expect(toolText(dir)).toContain("Direct children:");
      expect(toolText(dir)).toContain("guide.md — text/markdown — skill://search/reader/references/guide.md");
    }

    const unknown = await rpc(h, "tools/call", { name: "read", arguments: { uri: "skill://search/reader/absent" } });
    expect(unknown.result.isError).toBe(true);
    expect(toolText(unknown)).toContain("Call get for the skill URI");
  });

  test("native skills/list and skills/get methods return exact SEP-2640 shapes", async () => {
    writeSkill("search", "native");
    const h = skillsHandler(catalog());
    for (const params of [{}, { cursor: "opaque" }]) {
      const body = await rpc(h, "skills/list", params);
      expect(Object.keys(body.result)).toEqual(["resultType", "skills", "ttlMs", "cacheScope"]);
      expect(body.result.resultType).toBe("complete");
      expect(body.result.ttlMs).toBe(60000);
      expect(body.result.cacheScope).toBe("shared");
      expect(body.result.skills).toHaveLength(1);
      expect(Object.keys(body.result.skills[0])).toEqual(["uri", "frontmatter", "resources"]);
    }
    const got = await rpc(h, "skills/get", { uri: "skill://search/native/SKILL.md" });
    expect(Object.keys(got.result)).toEqual(["resultType", "skill"]);
    expect(got.result.skill.uri).toBe("skill://search/native/SKILL.md");
    const missing = await rpc(h, "skills/get", { uri: "skill://search/missing/SKILL.md" });
    expect(missing.error.code).toBe(-32602);
  });

  test("resources/read returns full text and binary blob; directory read returns exact shape and -32602 errors", async () => {
    const large = "x".repeat(300 * 1024);
    writeSkill("search", "resources", {
      "large.txt": large,
      "bin.dat": Buffer.from([0xff, 0x00]),
      "references/guide.md": "guide",
    });
    const h = skillsHandler(catalog());
    const text = await rpc(h, "resources/read", { uri: "skill://search/resources/large.txt" });
    expect(text.result.contents).toEqual([{
      uri: "skill://search/resources/large.txt",
      mimeType: "text/plain",
      text: large,
    }]);
    const bin = await rpc(h, "resources/read", { uri: "skill://search/resources/bin.dat" });
    expect(bin.result.contents[0].blob).toBe(Buffer.from([0xff, 0x00]).toString("base64"));
    expect(bin.result.contents[0].text).toBeUndefined();
    const dir = await rpc(h, "resources/directory/read", { uri: "skill://search/resources/references/" });
    expect(Object.keys(dir.result)).toEqual(["resultType", "resources"]);
    expect(dir.result).toEqual({
      resultType: "complete",
      resources: [{ uri: "skill://search/resources/references/guide.md", name: "guide.md", mimeType: "text/markdown" }],
    });
    const dirNoSlash = await rpc(h, "resources/directory/read", { uri: "skill://search/resources/references" });
    expect(dirNoSlash.result).toEqual(dir.result);
    const rootNoSlash = await rpc(h, "resources/directory/read", { uri: "skill://search/resources" });
    expect(rootNoSlash.error).toBeUndefined();
    expect(rootNoSlash.result.resultType).toBe("complete");
    expect(rootNoSlash.result.resources.map((r: any) => r.name)).toEqual(["SKILL.md", "bin.dat", "large.txt", "references"]);
    for (const [method, uri] of [
      ["resources/read", "skill://search/resources/absent"],
      ["resources/directory/read", "skill://search/resources/references/guide.md"],
      ["resources/directory/read", "skill://search/resources/absent"],
    ] as const) {
      const body = await rpc(h, method, { uri });
      expect(body.error.code).toBe(-32602);
    }
  });

  test("initialize capabilities are backward compatible unless SKILLS_DECLARE_EXTENSION=1", async () => {
    writeSkill("search", "manual");
    const h = skillsHandler(catalog());
    const plain = await rpc(h, "initialize", { protocolVersion: "2025-06-18" });
    expect(plain.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(plain.result.serverInfo.description).toBe(SKILLS_SERVER_DESCRIPTION);
    expect(plain.result.serverInfo.description.length).toBeLessThanOrEqual(40);
    process.env.SKILLS_DECLARE_EXTENSION = "1";
    const ext = await rpc(h, "initialize", { protocolVersion: "2025-06-18" });
    expect(ext.result.capabilities).toEqual({
      tools: { listChanged: false },
      resources: {},
      extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } },
    });
  });

  test("initialize serverInfo.description equals the exported directive constant and is at most 40 chars", async () => {
    writeSkill("search", "manual");
    const body = await rpc(skillsHandler(catalog()), "initialize", {});
    expect(body.result.serverInfo.description).toBe(SKILLS_SERVER_DESCRIPTION);
    expect(body.result.serverInfo.description.length).toBeLessThanOrEqual(40);
    expect(body.result.instructions.startsWith(SKILLS_SERVER_DESCRIPTION)).toBe(true);
  });

  test("initialize instructions starts with the required short sentence and lists servers dynamically", async () => {
    writeSkill("search", "manual");
    writeSkill("image", "paint");
    const body = await rpc(skillsHandler(catalog()), "initialize", {});
    const instructions = body.result.instructions as string;
    const first = instructions.split(/(?<=\.)\s/)[0];
    expect(first).toBe("Read a server's skill before its tools.");
    expect(first.length).toBeLessThanOrEqual(40);
    expect(instructions).toContain("image, search");
    expect(instructions).toContain("call list once per task");
  });

  test("legacy server defs produce byte-identical initialize JSON and extra method errors are scrubbed", async () => {
    const legacy: McpServerDef = {
      serverName: "legacy",
      tools: [],
      handlers: {},
      extraMethods: {
        "x/jsonerr": async () => { throw new JsonRpcError(-32042, "bad Bearer abcdef123456"); },
        "x/generic": async () => { throw new Error("failed with key sk-abc123xyz999"); },
      },
    };
    const h = new McpHttpHandler(legacy);
    const init = await rpc(h, "initialize", { protocolVersion: "2025-06-18" });
    expect(JSON.stringify(init.result)).toBe(JSON.stringify({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "legacy", version: "0.1.0" },
    }));
    const jsonErr = await rpc(h, "x/jsonerr");
    expect(jsonErr.error).toEqual({ code: -32042, message: "bad Bearer ***" });
    const generic = await rpc(h, "x/generic");
    expect(generic.error).toEqual({ code: -32603, message: "failed with key ***" });
  });
});

describe("skills endpoint wiring", () => {
  function post(token?: string): Request {
    return new Request("http://127.0.0.1:3432/mcp/skills", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
  }

  test("/mcp/skills enforces bearer token and loopback", async () => {
    const app = createToolsApp();
    expect((await app.handleRequest(post(), true)).status).toBe(401);
    expect((await app.handleRequest(post("wrong-token"), true)).status).toBe(401);
    expect((await app.handleRequest(post("test-mcp-token-0123456789abcdef"), false)).status).toBe(403);
    expect((await app.handleRequest(post("test-mcp-token-0123456789abcdef"), true)).status).toBe(200);
  });

  test("/healthz reports current skills count, generation and errors from SKILLS_DIR", async () => {
    const app = createToolsApp();
    writeSkill("search", "healthy");
    writeSkill("search", "wrong", {}, "---\nname: other\ndescription: invalid\n---\n");
    fs.writeFileSync(path.join(rootDir, ".generation"), JSON.stringify({ id: "health-gen" }));
    expect(loadRuntimeEnv().skillsDir).toBe(rootDir);
    const res = await app.handleRequest(new Request("http://127.0.0.1:3432/healthz"), true);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.skills).toEqual({ count: 1, generation: "health-gen", errors: 1 });
  });
});
