// Explicit client-side setup only. Never run from the Magpie gateway or npm lifecycle.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const [action, client, target, provider] = process.argv.slice(2);
const install = action === "install";
if (!["install", "uninstall"].includes(action) || !["pi", "claude", "dsh", "opencode"].includes(client)) {
  console.error("node native/setup.mjs install|uninstall pi|claude|opencode|dsh [config file] [DSH active title provider ID]");
  process.exit(2);
}
const home = homedir();
const defaults = {
  pi: join(process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "extensions", "smart-title.ts"),
  claude: join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"),
  opencode: process.env.OPENCODE_CONFIG || join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "opencode.json"),
};
if (!target && !defaults[client]) throw Error("Supply the target profile's cordis.patch.yml path.");
const path = resolve(target || defaults[client]);
if (install && !target && client === "opencode" && existsSync(path + "c")) {
  throw Error("Found opencode.jsonc. Follow native/opencode/README.md to preserve comments.");
}
if (existsSync(path) && !lstatSync(path).isFile()) throw Error("Pass the real config file path.");
const before = existsSync(path) ? readFileSync(path, "utf8") : null;
const url = file => pathToFileURL(join(here, file)).href;
const source = before ?? "";

function edit() {
  if (client === "pi") {
    const bridge = 'export { default } from ' + JSON.stringify(url("pi.mjs")) + ';\n';
    if (source && source.trim() !== bridge.trim()) throw Error("Pi extension already exists with different contents.");
    return install ? bridge : null;
  }
  if (client === "dsh") {
    const file = join(here, "dsh", "index.mjs").replaceAll("\\", "/").replaceAll("'", "''");
    const start = "# BEGIN magpie-smart-title";
    const end = "# END magpie-smart-title";
    if (!provider || !/^[A-Za-z0-9_-]+$/.test(provider)) throw Error("Specify the current DSH title provider ID.");
    const block = [start, "- id: " + provider, "  disabled: true", "- insert:", "    - id: smart-title-dsh",
      "      name: '" + file + "'", end, ""].join(source.includes("\r\n") ? "\r\n" : "\n");
    if (source.includes(block)) return install ? before : source.replace(block, "");
    if (source.includes(start) || source.includes(end) || source.includes("smart-title-dsh")) {
      throw Error("Different DSH title patch present. Inspect it first.");
    }
    if (!install) return before;
    if (source.trim() && !/^\s*(?:#[^\n]*\n\s*)*-/u.test(source)) throw Error("Expected a YAML patch list.");
    return source + (source && !source.endsWith("\n") ? "\n" : "") + block;
  }
  if (!install && before === null) return null;
  const config = JSON.parse((before ?? "{}").replace(/^\uFEFF/, ""));
  if (!config || Array.isArray(config) || typeof config !== "object") throw Error("Expected a JSON object.");
  if (client === "opencode") {
    if ("plugin" in config) throw Error("OpenCode 2 requires plugins. Check the installed version before migrating.");
    const directory = url("opencode");
    const entries = config.plugins ?? [];
    if (!Array.isArray(entries)) throw Error("Expected plugins array.");
    const isOurs = x => x?.package === directory;
    if (install === entries.some(isOurs)) return before;
    config.plugins = install ? [...entries, { package: directory }] : entries.filter(x => !isOurs(x));
  } else {
    const file = join(here, "claude", "hook.mjs");
    if (install && !existsSync(join(here, "claude", "node_modules", "@anthropic-ai", "claude-agent-sdk", "sdk.mjs"))) {
      throw Error("Install the local Claude SDK first. See native/README.md.");
    }
    const quoted = value => {
      const clean = process.platform === "win32" ? value.replaceAll("\\", "/") : value;
      if (/[^a-zA-Z0-9_.:\/ +@\-\p{L}\p{N}]/u.test(clean)) throw Error("Use a simple absolute path for the hook.");
      return '"' + clean + '"';
    };
    const command = quoted(process.execPath) + " " + quoted(file);
    const hooks = config.hooks ??= {};
    if (typeof hooks !== "object" || Array.isArray(hooks)) throw Error("Expected hooks object.");
    for (const event of ["UserPromptSubmit", "Stop"]) {
      const groups = hooks[event] ?? [];
      if (!Array.isArray(groups)) throw Error("Expected an array of hook groups.");
      const ours = h => h?.type === "command" && h.command === command;
      if (install) {
        if (!groups.some(g => g.hooks?.some(ours))) {
          hooks[event] = [...groups, { hooks: [{ type: "command", command, timeout: 10 }] }];
        }
      } else if (groups.some(g => g.hooks?.some(ours))) {
        hooks[event] = groups.flatMap(g => {
          if (!g.hooks?.some(ours)) return [g];
          const remaining = g.hooks.filter(h => !ours(h));
          return remaining.length ? [{ ...g, hooks: remaining }] : [];
        });
        if (!hooks[event].length) delete hooks[event];
      }
    }
  }
  if (before && JSON.stringify(JSON.parse(before.replace(/^\uFEFF/, ""))) === JSON.stringify(config)) return before;
  return JSON.stringify(config, null, 2) + "\n";
}

const after = edit();
if (after !== before) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  if (after !== null) writeFileSync(tmp, after, { flag: "wx", mode: 0o600 });
  try {
    if ((existsSync(path) ? readFileSync(path, "utf8") : null) !== before) throw Error("Concurrent configuration edit.");
    if (after === null) unlinkSync(path);
    else renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
console.log(client, after === before ? "unchanged" : "updated", path);
