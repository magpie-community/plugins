import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, chmod, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const box = await mkdtemp(path.join(tmpdir(), "tidy-test-"));
const cfg = path.join(box, "magpie");
await mkdir(path.join(cfg, "plugins", "node_modules", "@scope", "dep"), { recursive: true });
await mkdir(path.join(cfg, "gateway-conversations"), { recursive: true });
await mkdir(path.join(box, "skills", "orphan-skill"), { recursive: true });
process.env.XDG_CONFIG_HOME = box;
process.env.HOME = box;

await writeFile(
  path.join(cfg, "providers.json"),
  JSON.stringify({
    providers: [
      { id: "a", key: "ka", chat: "https://a", fallback: ["gone/model", "a/a"] },
      { id: "b", key: "kb", chat: "https://b" },
    ],
  }),
);
await chmod(path.join(cfg, "providers.json"), 0o644);
await writeFile(path.join(cfg, "plugins.json"), JSON.stringify({ plugins: [{ spec: "@scope/plug@latest" }] }));
await mkdir(path.join(cfg, "plugins", "node_modules", "@scope", "plug"), { recursive: true });
await writeFile(path.join(cfg, "plugins", "node_modules", "@scope", "plug", "package.json"), JSON.stringify({ name: "@scope/plug", version: "1.0.0" }));
await writeFile(path.join(cfg, "library.json"), JSON.stringify({ skills: [{ name: "known" }], mcp: [], instructions: { sets: [{ id: "default" }, { id: "kept" }] } }));
await mkdir(path.join(cfg, "library", "instruction-sets"), { recursive: true });
await writeFile(path.join(cfg, "library", "instruction-sets", "kept.md"), "# kept\n");
await writeFile(path.join(cfg, "library", "instruction-sets", "old.md"), "# removed set\n");
await writeFile(path.join(cfg, "gateway-conversations", "one.jsonl"), "x".repeat(2048));
for (const name of ["plugins.json.bak", "providers.json.bak", "logins.json.bak", "settings.json.bak", "old.json.bak"]) {
  await writeFile(path.join(cfg, name), "{}");
}

// pi keeps plugins as npm packages; one declared is absent, one present is
// nobody's dependency.
await mkdir(path.join(box, ".pi", "agent", "npm", "node_modules", "declared"), { recursive: true });
await mkdir(path.join(box, ".pi", "agent", "npm", "node_modules", "stray"), { recursive: true });
await writeFile(
  path.join(box, ".pi", "agent", "npm", "package.json"),
  JSON.stringify({ dependencies: { declared: "1.0.0", absent: "^2.0.0" } }),
);
await writeFile(path.join(box, ".pi", "agent", "npm", "node_modules", "declared", "package.json"), JSON.stringify({ name: "declared", version: "1.0.0" }));
await writeFile(path.join(box, ".pi", "agent", "npm", "node_modules", "stray", "package.json"), JSON.stringify({ name: "stray", version: "0.1.0" }));

// One subagent handed to two agents, and one skill whose copies disagree.
await mkdir(path.join(box, ".claude", "agents"), { recursive: true });
await mkdir(path.join(box, ".codex", "agents"), { recursive: true });
await writeFile(path.join(box, ".claude", "agents", "reviewer.md"), "claude copy\n");
await writeFile(path.join(box, ".codex", "agents", "reviewer.md"), "codex copy\n");
await mkdir(path.join(box, ".agents", "skills", "shared"), { recursive: true });
await mkdir(path.join(box, ".codex", "skills", "shared"), { recursive: true });
await writeFile(path.join(box, ".agents", "skills", "shared", "SKILL.md"), "one text\n");
await writeFile(path.join(box, ".codex", "skills", "shared", "SKILL.md"), "another text\n");

// A plugin whose folder was deleted but whose link stayed.
await (await import("node:fs/promises")).symlink(path.join(cfg, "plugins", "node_modules", "gone-target"), path.join(cfg, "plugins", "node_modules", "gone-link"));

const { scan, configDir } = await import("../src/scan.mjs");
const { applyFix } = await import("../src/fixes.mjs");

test("configDir follows XDG_CONFIG_HOME", () => {
  assert.equal(configDir(), cfg);
});

test("scan finds the smells it promises", async () => {
  const report = await scan();
  const ids = new Set(report.findings.map((f) => f.id));
  assert.ok(ids.has("secrets-readable"), "a 644 key file is a finding");
  assert.ok(ids.has("dangling-fallback"), "fallback to a missing provider is a finding");
  assert.ok(ids.has("backup-litter"));
  assert.ok(report.score < 100);
  assert.equal(report.inventory.providers.length, 2);
  assert.equal(report.inventory.plugins.total, 1);
});

test("instruction sets: a set without a file and a file without a set", async () => {
  const report = await scan();
  const missing = report.findings.find((f) => f.id === "instruction-missing");
  const leftover = report.findings.find((f) => f.id === "instruction-leftover");
  assert.deepEqual(missing.items.map((i) => i.label), ["default"], "library.json lists it, the folder doesn't have it");
  assert.deepEqual(leftover.items.map((i) => i.label), ["old"], "the folder has a file nobody lists");
  assert.equal(report.inventory.instructions.sets, 2);
});

test("pi packages: declared but missing, installed but undeclared", async () => {
  const report = await scan();
  const missing = report.findings.find((f) => f.id === "pi-missing");
  const extra = report.findings.find((f) => f.id === "pi-extra");
  assert.deepEqual(missing.items.map((i) => i.label), ["absent"]);
  assert.deepEqual(extra.items.map((i) => i.label), ["stray"]);
});

test("one subagent in two agents, one skill that drifted", async () => {
  const report = await scan();
  const dup = report.findings.find((f) => f.id === "asset-duplicate");
  const drift = report.findings.find((f) => f.id === "skill-drift");
  assert.deepEqual(dup.items.map((i) => i.label), ["subagents · reviewer"]);
  assert.deepEqual(drift.items.map((i) => i.label), ["shared"]);
});

test("a symlink whose target is gone is a broken link", async () => {
  const report = await scan();
  const broken = report.findings.find((f) => f.id === "broken-link");
  assert.deepEqual(broken.items.map((i) => i.label), ["gone-link"]);
});

test("trash-files moves a leftover into the box and keeps a copy", async () => {
  const report = await scan();
  const leftover = report.findings.find((f) => f.id === "instruction-leftover");
  const moved = (await applyFix("trash-files", { items: leftover.items })).changed;
  assert.deepEqual(moved, ["old.md"]);
  await assert.rejects(stat(path.join(cfg, "library", "instruction-sets", "old.md")));
  const boxes = await (await import("node:fs/promises")).readdir(path.join(cfg, ".tidy", "trash"));
  const found = await Promise.all(boxes.map((b) => stat(path.join(cfg, ".tidy", "trash", b, "files", "old.md")).catch(() => null)));
  assert.ok(found.some(Boolean), "the file is in the trash, not gone");
});

test("chmod fix narrows a key file to 600", async () => {
  await applyFix("chmod", { items: [{ file: "providers.json" }] });
  const mode = (await stat(path.join(cfg, "providers.json"))).mode & 0o777;
  assert.equal(mode, 0o600);
});

test("dropping a fallback keeps the file's mode and the other entries", async () => {
  const changed = (await applyFix("drop-fallbacks")).changed;
  assert.deepEqual(changed, ["a → gone/model"]);
  const data = JSON.parse(await readFile(path.join(cfg, "providers.json"), "utf8"));
  assert.deepEqual(data.providers[0].fallback, ["a/a"]);
  assert.equal((await stat(path.join(cfg, "providers.json"))).mode & 0o777, 0o600);
});

test("backups keep three and move the rest to .tidy", async () => {
  const moved = (await applyFix("trash-backups")).changed;
  assert.equal(moved.length, 2);
  const left = (await (await import("node:fs/promises")).readdir(cfg)).filter((n) => n.includes(".bak"));
  assert.equal(left.length, 3);
});

test("the conversations directory is renamed, not deleted", async () => {
  const changed = (await applyFix("trash-dir", { name: "gateway-conversations" })).changed;
  assert.equal(changed.length, 1);
  await assert.rejects(stat(path.join(cfg, "gateway-conversations")));
  const trash = await (await import("node:fs/promises")).readdir(path.join(cfg, ".tidy", "trash"));
  assert.equal(trash.length, 3, "one box from the leftover, one from the backups, one from the directory");
});

test("fixes refuse to touch anything outside the config directory", async () => {
  await assert.rejects(async () => applyFix("chmod", { items: [{ path: "/etc/hosts" }] }));
});
