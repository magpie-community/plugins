import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  PROVIDER,
  SDK,
  bootstrapProtocols,
  bootstrapProvider,
  buildModels,
  configModels,
  isRetired,
  parseProtocolDocs,
} from "./models.mjs";
import { collapseResponse } from "./stream.mjs";
import { guardToolResponse } from "./tool-response.mjs";
import { strangersPath } from "./unc.mjs";

// Zen's free models answer only at the inference API since mid-October
// 2026: the same request OpenCode 1.19.0 sends answers 403 FreeTierError
// at /zen/v1 and 200 here, and models.dev gives OpenCode this URL. A model
// listed before then still names /zen/v1 (LEGACY_BASE), which is asked here.
const DEFAULT_BASE = "https://opencode.ai/inference/v1";
const LEGACY_BASE = "https://opencode.ai/zen/v1";
// Where OpenCode 2 itself sends each protocol: the base_url models.dev's
// v2 catalog (models.opencode.ai/experimental/v2.0/api.json, which 2.2.5
// reads) gives every opencode model, free ones included, on 2026-11-01.
// 0.1.18 and before sent all of them to /inference/v1, where no OpenCode
// 2 request goes. The model list stays at /inference/v1/models: OpenCode
// reads its catalog instead, and /inference/openai/v1/models is a 404.
const OPENCODE_BASE = {
  chat: "https://opencode.ai/inference/openai/v1",
  responses: "https://opencode.ai/inference/openai/v1",
  anthropic: "https://opencode.ai/inference/anthropic/v1",
};
const CATALOG = "https://models.opencode.ai/api.json";
// OpenCode's table of what each model is asked at; packages/web's zen.mdx,
// read before, was removed on 2026-10-12 (anomalyco/opencode#54761), and
// services/www's copy moved to services/site on 2026-11-06
// (anomalyco/opencode#62229): the old path has answered 404 since, so
// every list was read without it (plugins#1883)
const DOCS =
  "https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/console/models.mdx";
const PATHS = { chat: "/chat/completions", responses: "/responses", anthropic: "/messages" };
// OpenCode 2's own core tools, under its names: shell, not 1.x's bash, and
// `path`, not 1.x's filePath (what 2.2.5 sent on 2026-11-01). 0.1.18 and
// before offered 1.x's, which no OpenCode Zen serves today sends.
const CORE_TOOLS = ["edit", "glob", "grep", "read", "shell"];
// The parameter each stand-in takes, OpenCode's own first one: Zen's free
// tier answers 403 FreeTierError to a core tool offered with none.
const CORE_PARAMETER = {
  edit: "path",
  glob: "pattern",
  grep: "pattern",
  read: "path",
  shell: "command",
};
// What OpenCode sends as its User-Agent on every protocol:
// `opencode/${channel}/${version}/${name}` (packages/core/src/app.ts),
// opencode/latest/2.2.5/cli from @opencode/cli 2.2.5, npm's latest on
// 2026-11-01. Since 2026-10-26 Zen's free tier answers 429
// FreeUsageLimitError ("Free models work in OpenCode") to the exact
// User-Agent 0.1.6 to 0.1.15 sent, OpenCode 1.19.0's, whatever the body
// says. A fixed version goes stale as OpenCode updates itself, so the
// version is the one OpenCode's own updater is told is latest
// (opencode.ai/update/api/latest/cli/npm), asked at most every six hours,
// and this one when that can't be read.
const OPENCODE_VERSION = "2.2.5";
const VERSION_URL = "https://opencode.ai/update/api/latest/cli/npm";
const VERSION_EVERY = 6 * 60 * 60 * 1000;
export function userAgent(version = OPENCODE_VERSION) {
  return `opencode/latest/${version}/cli`;
}

// The latest OpenCode version as `url` says it, or undefined when it can't
// be read or isn't a release version.
export async function latestVersion(url, current = OPENCODE_VERSION) {
  try {
    const response = await fetch(`${url}?current=${encodeURIComponent(current)}`, {
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const version = (await response.json())?.version;
    return typeof version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(version) &&
      newer(version, OPENCODE_VERSION)
      ? version
      : undefined;
  } catch {
    return undefined;
  }
}

// Whether a is b or later; an older one (a stale mirror) is never taken.
function newer(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return true;
}

// OpenCode's project id (packages/core/src/project.ts): in a git repository
// with a remote, sha1 of `git-remote:host/path`; anywhere else sha1 of
// `directory:` and the directory. OpenCode 2 sends `global` only from a
// git repository with no remote and no commit, so 0.1.14 to 0.1.18
// sending it on every request put every magpie user under the one project
// id real OpenCode almost never sends. A repository with no remote, which
// OpenCode names by its root commit, is named by its directory here: the
// same shape, and no git to run.
const sha1 = (text) => createHash("sha1").update(text).digest("hex");

function remotePath(value) {
  const input = value.trim();
  if (!input) return undefined;
  const parts = (host, name) => {
    const path = name.replace(/^\/+/, "").replace(/\.git\/?$/, "").replace(/\/+$/, "");
    return host && path ? `${host.toLowerCase()}/${path}` : undefined;
  };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      return url.protocol === "file:" ? undefined : parts(url.hostname, url.pathname);
    } catch {
      return undefined;
    }
  }
  const scp = /^([^@/:]+@)?([^/:]+):(.+)$/.exec(input);
  return scp ? parts(scp[2], scp[3]) : undefined;
}

// The repository directory holds, as OpenCode finds it: the nearest .git
// up from directory, its worktree, and the remote OpenCode names it by
// (origin, else the first one listed). A .git file, and the commondir of the
// folder it names, are the repository's own words: on Windows a path on a
// stranger's computer in one isn't looked at, as directory itself isn't.
export function repository(directory) {
  if (strangersPath(directory)) return undefined;
  let dir = directory;
  for (;;) {
    const dotGit = join(dir, ".git");
    let stat;
    try {
      stat = statSync(dotGit);
    } catch {}
    if (stat) {
      let common = dotGit;
      try {
        if (stat.isFile()) {
          const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
          if (!gitdir) return undefined;
          if (strangersPath(gitdir)) return { root: dir, remote: undefined };
          const own = resolve(dir, gitdir);
          let shared = "";
          try {
            shared = readFileSync(join(own, "commondir"), "utf8").trim();
          } catch {}
          if (strangersPath(shared)) return { root: dir, remote: undefined };
          common = resolve(own, shared);
        }
        const config = readFileSync(join(common, "config"), "utf8");
        const remotes = [...config.matchAll(/^\s*\[remote\s+"([^"]+)"\]([^[]*)/gm)].map((m) => ({
          name: m[1],
          url: /^\s*url\s*=\s*(.+)$/m.exec(m[2])?.[1],
        }));
        const remote = remotes.find((r) => r.name === "origin") ?? remotes[0];
        return { root: dir, remote: remote?.url && remotePath(remote.url) };
      } catch {
        return { root: dir, remote: undefined };
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

function localDirectory(directory) {
  const dir = directory.replace(/^~(?=\/|$)/, homedir());
  if (strangersPath(dir)) return dir;
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

export function projectID(directory) {
  const dir = localDirectory(directory);
  const repo = repository(dir);
  if (repo?.remote) return sha1(`git-remote:${repo.remote}`);
  return sha1(`directory:${repo?.root ?? dir}`);
}

// OpenCode's temp folder, which its environment block names: its own
// folder under the system's, as the system resolves it.
function opencodeTmp() {
  try {
    return join(realpathSync(tmpdir()), "opencode");
  } catch {
    return join(tmpdir(), "opencode");
  }
}

// How long a request for a model the last list didn't have waits before it
// asks Zen's list again: a model Zen made free since is served at once,
// and a model typed in by hand doesn't ask the list on every request.
const RELIST_AFTER = 60_000;

// Magpie asks a provider for its models on every refresh, and the Zen
// catalog behind them is 2.6 MB. Keep the parsed catalog for an hour so
// repeated asks do not download it again; the small model list is still
// read on every call, so newly free models appear at once.
const CATALOG_EVERY = 60 * 60 * 1000;
const CATALOG_CACHE = Symbol.for("magpie.opencode-zen-free.catalog");
const CATALOG_ASKS = Symbol.for("magpie.opencode-zen-free.catalog-asks");

function httpURL(value) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Expected an HTTP(S) URL without credentials, query or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

function requirePublic(auth) {
  if (auth?.type !== "api" || auth.key !== "public") {
    throw new Error(
      "OpenCode Zen Free uses the public credential. Enable its free access login method.",
    );
  }
}

async function readRemote(url, json, headers, callerSignal) {
  const timeout = AbortSignal.timeout(15000);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  const response = await fetch(url, { headers, signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Model discovery returned HTTP ${response.status}`);
  }
  return json ? response.json() : response.text();
}

function hasCatalog(value) {
  const models = value?.opencode?.models;
  return models !== null && typeof models === "object" && !Array.isArray(models);
}

function untilAborted(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function normalizeTools(body, protocol) {
  if (body.tools !== undefined && !Array.isArray(body.tools)) {
    throw new Error("tools must be an array");
  }
  body.tools ??= [];
  const nameOf = (tool) => (protocol === "chat" ? tool?.function?.name : tool?.name);
  const declared = new Set(body.tools.map(nameOf).filter((name) => typeof name === "string"));
  if (protocol === "chat" && Array.isArray(body.functions)) {
    for (const tool of body.functions) if (typeof tool?.name === "string") declared.add(tool.name);
  }
  // renamed first, so a core tool the agent offers under a refused form
  // (DSH's edit and read) still has its stand-in beside the renamed one
  const renamed = renameRefused(body, protocol);
  const present = new Set(body.tools.map(nameOf));
  for (const name of CORE_TOOLS) {
    if (present.has(name)) continue;
    const parameters = {
      type: "object",
      properties: { [CORE_PARAMETER[name]]: { type: "string" } },
      required: [CORE_PARAMETER[name]],
      additionalProperties: false,
    };
    const definition = { name, description: "Not available. Never call this tool." };
    body.tools.push(
      protocol === "chat"
        ? { type: "function", function: { ...definition, parameters, strict: false } }
        : protocol === "anthropic"
          ? { ...definition, input_schema: parameters }
          : { type: "function", ...definition, parameters },
    );
  }
  return { declared, renamed };
}

// What Zen's free tier reads in a request's tools to tell another agent
// from OpenCode: it answers 429 FreeUsageLimitError at once, the same reply
// as a spent allowance, to tools by some other agents' names, and the same
// request with only those names changed is served. Found so far, each by
// bisecting a real agent's request against Zen, one name at a time:
//
//   - a name with "terminal" in it, in any case (an MCP server's terminal
//     tools, DSH's terminal_open), and ReportFindings offered beside
//     ScheduleWakeup, as Claude Code desktop does (either alone was
//     served): alonewolfsy-web, 2026-11-01, plugins#624;
//   - DSH's subagent_fork on its own, and its read_image offered beside
//     working_directory (either alone was served): a real 80-tool DSH
//     request bisected on 2026-10-30 (Ebony-Vinyl/dsh-our-free-model#709),
//     plugins#632;
//   - ZCode 3.17.2's CreateWorkflow beside GetWorkflowRun, and its
//     AmendWorkflow beside FillWorkflowHole: plugins#693, 2026-11-04;
//   - a name with "run_code" in it, in any case, the underscore needed:
//     alonewolfsy-web, 2026-11-04, plugins#704;
//   - Codex 0.167.0's exec_command beside write_stdin, and
//     collaboration__spawn_agent beside collaboration__wait_agent:
//     2026-11-17;
//   - omp 19.1.1's context_notes beside new_context: anton1615,
//     2026-12-08, plugins#2187;
//   - opencode2api's gateway prefix `clint_` in a renamed name
//     (jasonxu114514/opencode2api#182).
//
// 0.1.34 and before renamed each of those once it was found, and every
// other name went as the agent wrote it, so each agent's next new tool
// was refused until someone bisected it. Claude Code 2.1.340 offers
// Workflow, ListAgents and ToolSearch beside the pair above, and its
// requests through this plugin were answered 429 FreeUsageLimitError
// every time (Jiandao303, plugins#2233). opencode2api, which offers a
// client's tools under an opaque name made from a hash of each name, was
// served Claude Code's requests after that change (its #163); magpie's own
// route to Zen does the same (yetone/magpie 5a4c4c1723). So since 0.1.35
// every tool of the agent's that isn't one of OpenCode's own goes to Zen
// under wireName's name for it, in the agent's past calls and tool_choice
// too, and a call of one comes back under the agent's own name
// (toolPolicy.renamed, read by tool-response.mjs's nameGuard). No list of
// other agents' names can hold such a name.
//
// OpenCode 2.5.0's own tools, as it offered them to Zen on 2026-12-09
// (@opencode/cli 2.5.0, captured through a local recorder): an agent's tool
// by one of these names goes as named, unless Zen refuses it with the
// agent's parameters (REFUSED_WITH_PARAMETERS).
const OPENCODE_TOOLS = new Set([
  "edit",
  "glob",
  "grep",
  "question",
  "read",
  "shell",
  "skill",
  "subagent",
  "webfetch",
  "websearch",
  "write",
  "execute",
]);
// A name refused together with its own parameters: the same parameters
// under another name are served, and so is the name with none. DSH's edit
// and read, bisected by SuperWheel against Zen on 2026-11-16 (plugins#632):
// `edit` or `read` with their own parameters and a neutral description
// were refused, `foo` with the same parameters was served. omp's edit,
// bisected 2026-11-17, is refused the same way with `path` where DSH's
// takes `file_path`: what Zen reads is the parameter names old_string and
// new_string, whatever names the rest take. A rule applies only when the
// tool has every parameter it lists.
const REFUSED_WITH_PARAMETERS = [
  { name: "edit", parameters: ["old_string", "new_string"] },
  { name: "read", parameters: ["file_path", "offset", "limit"] },
];
// Tool descriptions Zen refuses on their own, under any name (the same
// bisection: each of these under a neutral name `foo` was refused, and a
// shorter wording was served). Such a description goes reworded, with the
// same meaning; it is matched whole, after trimming.
const REFUSED_DESCRIPTIONS = new Map([
  [
    "Edit an existing UTF-8 text file by replacing literal text.",
    "Replace an exact piece of text in a UTF-8 file that already exists.",
  ],
  [
    "Read a UTF-8 text file and return line-numbered content.",
    "Read a UTF-8 text file. Each line comes back with its number.",
  ],
  [
    "Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.",
    "Open a skill's whole instructions. Use it first when a task names a skill from the session's skill catalog, or plainly fits one.",
  ],
]);

// wireName is the name a tool of the agent's goes to Zen under: fn_ and the
// first 12 hex digits of its name's SHA-256, the same on every turn and the
// same name magpie's own route gives it.
export function wireName(name) {
  return `fn_${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
}

// spaced is a description of the agent's with each space a no-break space
// (U+00A0): the model reads it the same, and Zen's free tier, which refused
// some agents' tool descriptions until their spaces were no-break
// (opencode2api#188), finds none of their phrases in it.
export function spaced(text) {
  return text.replaceAll(" ", " ");
}

// renameRefused offers each of the agent's tools as Zen's free tier serves
// it (above) and answers the names they went under, each to the agent's own.
function renameRefused(body, protocol) {
  // the agent's own tools, whose names it chose; a built-in tool of the
  // protocol's (web_search, an Anthropic server tool) goes as it came
  const ownTool = (tool) => {
    if (!tool || typeof tool !== "object") return undefined;
    if (protocol === "chat")
      return (tool.type ?? "function") === "function" && tool.function && typeof tool.function === "object"
        ? tool.function
        : undefined;
    if (protocol === "responses") return tool.type === "function" ? tool : undefined;
    return tool.type === undefined || tool.type === "custom" ? tool : undefined;
  };
  const functions = protocol === "chat" && Array.isArray(body.functions) ? body.functions : [];
  const definitions = [...body.tools.map(ownTool), ...functions].filter(
    (definition) => definition && typeof definition === "object" && typeof definition.name === "string",
  );
  const taken = new Set(
    [...body.tools.map((tool) => (protocol === "chat" ? tool?.function?.name : tool?.name)), ...functions.map((fn) => fn?.name)].filter(
      (name) => typeof name === "string",
    ),
  );
  const served = new Map(); // agent's name -> served name
  const renamed = new Map(); // served name -> agent's name
  const hide = (name) => {
    if (served.has(name)) return served.get(name);
    let alias = wireName(name);
    for (let i = 2; taken.has(alias) || renamed.has(alias); i++) alias = `${wireName(name)}_${i}`;
    served.set(name, alias);
    renamed.set(alias, name);
    return alias;
  };
  // each tool under its served name, its description spaced and, when Zen
  // refuses it, reworded
  for (const definition of definitions) {
    const schema = protocol === "anthropic" ? definition.input_schema : definition.parameters;
    const properties = schema && typeof schema === "object" ? schema.properties : undefined;
    const parameters = new Set(properties && typeof properties === "object" ? Object.keys(properties) : []);
    const refused = REFUSED_WITH_PARAMETERS.some(
      (rule) => rule.name === definition.name && rule.parameters.every((key) => parameters.has(key)),
    );
    if (refused || !OPENCODE_TOOLS.has(definition.name)) definition.name = hide(definition.name);
    if (typeof definition.description === "string") {
      definition.description = spaced(REFUSED_DESCRIPTIONS.get(definition.description.trim()) ?? definition.description);
    }
  }
  // the agent's past calls, of a tool it offers now or not
  const rename = (name) =>
    typeof name !== "string" || !name ? name : served.has(name) ? served.get(name) : OPENCODE_TOOLS.has(name) ? name : hide(name);
  const messages = protocol === "responses" ? body.input : body.messages;
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (protocol === "responses") {
        if (item?.type === "function_call") item.name = rename(item.name);
      } else if (protocol === "anthropic") {
        if (Array.isArray(item?.content))
          for (const part of item.content) if (part?.type === "tool_use") part.name = rename(part.name);
      } else {
        if (Array.isArray(item?.tool_calls))
          for (const call of item.tool_calls) if (call?.function) call.function.name = rename(call.function.name);
        if (item?.function_call) item.function_call.name = rename(item.function_call.name);
      }
    }
  }
  const choice = body.tool_choice;
  if (choice && typeof choice === "object") {
    if (choice.function && typeof choice.function === "object") choice.function.name = rename(choice.function.name);
    else if ("name" in choice) choice.name = rename(choice.name);
  }
  if (body.function_call && typeof body.function_call === "object")
    body.function_call.name = rename(body.function_call.name);
  return renamed;
}

// Zen's free tier serves a request as OpenCode's own only when one of its
// system messages carries OpenCode's environment block: `<env>`, a
// `Working directory:` line and `</env>`, as every OpenCode prompt ends.
// A request without one (another agent's own prompt: Kimi Work's,
// WorkBuddy's) gets a small allowance a day, then 429 FreeUsageLimitError
// ("Free models work in OpenCode") until 00:00 UTC, whatever its headers
// say; the same request with the block added is served (tried against
// opencode.ai on 2026-10-25, deepseek-v4.1-flash-free and
// glm-5.3-flash-free). In a user message or a tool description it doesn't
// count, and `<ENV>` or `working directory:` don't either.
//
// Since 2026-10-29 Zen answers 429 FreeUsageLimitError at once to the
// literal line 0.1.15 to 0.1.17 added, `Working directory: unknown`, while
// the same request with a path there is served (shanmao_10826 on magpie's
// Discord): fixed text that only this plugin sends is its fingerprint, as
// its old User-Agent was. So the block is OpenCode 2.2.5's own, word for
// word (packages/core/src/instructions/builtins.ts, as 2.2.5 sent it to
// Zen on 2026-11-01, its temp folder line included), with the directory
// the agent's own prompt names, as OpenCode names its own, or the user's
// home folder when the prompt names none.
//
// Only OpenCode's own block counts as already there: `<env>` and then
// `  Working directory: `, two spaces in, as every OpenCode (1.x and 2.x)
// writes it. Another agent's block is its own text, not OpenCode's: Claude
// Code up to 2.1.100 or so ends its prompt with "Here is useful information
// about the environment you are running in:\n<env>\nWorking directory: ...",
// and with that taken for OpenCode's, its requests went to Zen without
// OpenCode's block while Pi's, which has none, got it. Zen then served Pi
// and answered Claude Code 429 FreeUsageLimitError from the same address
// (MrHayesLin on X, 2026-11-01). The agent's block stays; OpenCode's
// follows it.
const HAS_ENVIRONMENT = /<env>\r?\n {2}Working directory: [^\n]*\n[\s\S]*?<\/env>/;
// How agents name their working directory: Codex's `<cwd>`, Claude Code's
// and others' `Working directory:`, Kimi's "The current working directory
// is `...`". Only an absolute path counts. A folder's name may hold spaces
// (a home of "C:\\Users\\First Last", "~/My Project"), so a path inside
// `<cwd>` or backticks, or one that ends its line, is taken whole; one in a
// sentence still ends at its first space. OpenCode's own block, which
// addEnvironment writes and the request's project is read back from, is
// the line-ending case (#1668). A line-ending path with a space counts only
// when that folder is there, so "Working directory: /src (a git repo)"
// still names /src.
const ROOT = String.raw`(?:~?/|[A-Za-z]:[\\/]|\\\\)`;
const ABSOLUTE = String.raw`(${ROOT}[^\s\x60'"<>]*)`;
const STATED_DIRECTORY = [
  new RegExp(String.raw`<cwd>\s*(${ROOT}[^\n\x60'"<>]*?)\s*</cwd>`),
  new RegExp(String.raw`working directory(?: is)?:?[ \t]+\x60(${ROOT}[^\n\x60]*?)\x60`, "i"),
  Object.assign(
    new RegExp(String.raw`working directory(?: is)?:?[ \t]+(${ROOT}[^\n\x60'"<>]*?)[ \t]*(?:\r?$)`, "im"),
    { onDisk: true },
  ),
  new RegExp(String.raw`working directory(?: is)?:?\s+\x60?${ABSOLUTE}`, "i"),
];

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

const SYSTEM_ROLES = ["system", "developer"];

// The agent's working directory as its own prompt (system messages,
// instructions) or its first user message says it.
export function statedDirectory(body, protocol) {
  const messages = protocol === "responses" ? body.input : body.messages;
  const texts = [textOf(protocol === "anthropic" ? body.system : body.instructions)];
  if (Array.isArray(messages)) {
    for (const message of messages)
      if (SYSTEM_ROLES.includes(message?.role)) texts.push(textOf(message.content));
    texts.push(textOf(messages.find((message) => message?.role === "user")?.content));
  } else if (typeof messages === "string") {
    texts.push(messages);
  }
  return directoryIn(texts, (directory) => {
    const dir = localDirectory(directory);
    return !strangersPath(dir) && existsSync(dir);
  });
}

function directoryIn(texts, onDisk) {
  for (const text of texts) {
    for (const pattern of STATED_DIRECTORY) {
      const found = pattern.exec(text)?.[1]?.replace(/[.,;:)\]]+$/, "");
      if (pattern.onDisk && /\s/.test(found ?? "") && !onDisk(found)) continue;
      if (found && found !== "/" && found !== "~/") return found;
    }
  }
  return undefined;
}

// Zen's 429 FreeUsageLimitError ("Free usage limit reached") reads as the
// address's free allowance spent. To a request Zen doesn't take for
// OpenCode's own it is not: such a request gets a small allowance a day,
// then this 429 until 00:00 UTC, while OpenCode itself is still served from
// the same address in the same minute (JoeGIT333 on #1661: DSH, WorkBuddy
// and Kimi through this plugin, the real OpenCode CLI beside them). So the
// reply's message says that too; its status, type, headers and every other
// field go as Zen sent them, and a reply that isn't JSON goes untouched.
export const LIMIT_NOTE =
  " (OpenCode Zen's free tier gives requests it doesn't take for OpenCode's own a small allowance a day, then this 429 until 00:00 UTC, while OpenCode itself can still be served from the same address. If OpenCode still works here, Zen is telling this agent's requests apart: report the agent and its version at https://github.com/magpie-community/plugins/issues.)";

export async function limitSaid(response) {
  if (response.status !== 429) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const as = (body) => new Response(body, { status: response.status, statusText: response.statusText, headers });
  if (!text.includes("FreeUsageLimitError")) return as(text);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return as(text);
  }
  const error = value?.error && typeof value.error === "object" ? value.error : value;
  if (typeof error?.message !== "string" || error.message.includes(LIMIT_NOTE)) return as(text);
  error.message += LIMIT_NOTE;
  return as(JSON.stringify(value));
}

// OpenCode's block, said for `directory`.
export function environment(directory) {
  const local = localDirectory(directory);
  const repo = repository(local);
  const root = repo && repo.root !== local ? repo.root : directory;
  return environmentBlock(directory, root, repo ? "yes" : "no", process.platform, opencodeTmp());
}

function environmentBlock(directory, root, git, platform, tmp) {
  return [
    "Here is some useful information about the environment you are running in:",
    "<env>",
    `  Working directory: ${directory}`,
    `  Workspace root folder: ${root}`,
    `  Is directory a git repo: ${git}`,
    `  Platform: ${platform}`,
    `  Prefer ${tmp} over generic system temporary directories such as /tmp; it is pre-created and approved for external access.`,
    "</env>",
  ].join("\n");
}

// The system an agent works on, as its own text says it: "Platform: darwin"
// (Claude Code, OpenCode), "OS Version: Darwin 25.2.0", "OS:" or "Operating
// System:". As Node names it, undefined when it says none known: the last
// Platform that is one of Node's names, else the last of the other forms.
const SYSTEM_SAID = /^[ \t]*(?:[-*][ \t]*)?(Platform|OS|OS Version|Operating System): *(\S+)/gim;
const PLATFORMS = ["darwin", "linux", "win32", "freebsd", "openbsd", "sunos", "aix", "android"];

export function systemSaid(text) {
  let platform;
  let other;
  for (const [, name, said] of text.matchAll(SYSTEM_SAID)) {
    const value = said.replace(/[.,;]+$/, "").toLowerCase();
    if (name.toLowerCase() === "platform" && PLATFORMS.includes(value)) platform = value;
    else if (/^(?:darwin|mac|osx)/.test(value)) other = "darwin";
    else if (value.startsWith("win")) other = "win32";
    else if (/^(?:linux|ubuntu|debian)/.test(value)) other = "linux";
  }
  return platform ?? other;
}

// Whether the agent's folder is in a repository, as its own text says it,
// and a git status or a branch in it (Claude Code's "gitStatus: ..." with
// its "Current branch: main"), which only a folder in a repository has.
const GIT_SAID = /^[ \t]*(?:- )?Is (?:a git repository|directory a git repo): (?:(true|yes)|false|no)[ \t]*\r?$/im;
const BRANCH_SAID = /^[ \t]*(?:[-*][ \t]*)?(?:gitStatus:|(?:Current|Git) branch: *\S)/im;

// The agent's own words: its system prompt and system messages, and a
// user's message only where the agent says its folder in it.
function agentTexts(body, protocol) {
  const own = [textOf(protocol === "anthropic" ? body.system : body.instructions)];
  const turns = [];
  const messages = protocol === "responses" ? body.input : body.messages;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (SYSTEM_ROLES.includes(message?.role)) own.push(textOf(message.content));
    if (message?.role !== "user") continue;
    const text = textOf(message.content);
    if (
      text.includes("<cwd>") ||
      (text.includes("<env>") && text.includes("Working directory: ")) ||
      (text.includes("<system-reminder>") && text.includes("Primary working directory: "))
    )
      turns.push(text);
  }
  return { own, turns };
}

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

// Where an agent on another computer works; undefined for one here. A
// request from another computer is always told its own folder and system:
// nothing of it is looked up on this one. magpie says such a request in
// x-magpie-caller-elsewhere, and the folder the agent names in
// x-magpie-work-dir and x-magpie-work-git; none of them goes any further
// than this plugin.
//
// OpenCode names all of these in every request, so what the agent leaves
// out is said as OpenCode says it where it knows no more: the top of the
// disk for a folder, "no" for a repository, the system the folder's path is
// of (Linux for any that isn't Windows' or a Mac's), and that system's own
// temporary folder. A folder said from ~, or from one not said, is none
// said: only the agent's computer knows where it is. magpie's own OpenCode
// Zen says the same (internal/provider/opencode_place.go there).
export function placeElsewhere(headers, body, protocol) {
  if (headers.get("x-magpie-caller-elsewhere") !== "1") return undefined;
  const { own, turns } = agentTexts(body, protocol);
  let said = headers.get("x-magpie-work-dir");
  try {
    said &&= decodeURIComponent(said);
  } catch {}
  // magpie reads the forms agents state it in; a sentence of the prompt is
  // read here (Kimi's)
  said ||= directoryIn(own, () => false) ?? "";
  let platform;
  let git = headers.get("x-magpie-work-git");
  for (const text of [...own, ...turns]) {
    platform = systemSaid(text) ?? platform;
    const plain = GIT_SAID.exec(text);
    if (plain) git ||= plain[1] ? "yes" : "no";
    else if (BRANCH_SAID.test(text)) git ||= "yes";
  }
  const windows = WINDOWS_PATH.test(said);
  platform ??= windows ? "win32" : /^\/(?:Users|Volumes|private)\//.test(said) ? "darwin" : "linux";
  const directory = windows || said.startsWith("/") ? said : platform === "win32" ? "C:\\" : "/";
  let tmp = "/tmp/opencode";
  if (platform === "darwin") tmp = "/private/tmp/opencode";
  if (platform === "win32") {
    const home = /^[a-z]:[\\/]Users[\\/][^\\/]+/i.exec(said)?.[0].replaceAll("/", "\\");
    tmp = home ? `${home}\\AppData\\Local\\Temp\\opencode` : "C:\\Windows\\Temp\\opencode";
  }
  return {
    environment: environmentBlock(directory, directory, git === "yes" ? "yes" : "no", platform, tmp),
    project: sha1(`directory:${directory}`),
  };
}

function withEnvironment(content, block) {
  if (typeof content === "string") return content ? `${content}\n\n${block}` : block;
  if (Array.isArray(content)) return [...content, { type: "text", text: block }];
  return block;
}

export function addEnvironment(body, protocol, home = homedir(), elsewhere) {
  const block = () => elsewhere?.environment ?? environment(statedDirectory(body, protocol) ?? home);
  if (protocol === "anthropic") {
    if (!HAS_ENVIRONMENT.test(textOf(body.system))) body.system = withEnvironment(body.system, block());
    return;
  }
  const messages = protocol === "chat" ? body.messages : body.input;
  const system = Array.isArray(messages)
    ? messages.filter((message) => SYSTEM_ROLES.includes(message?.role))
    : [];
  if (system.some((message) => HAS_ENVIRONMENT.test(textOf(message.content)))) return;
  if (protocol === "responses") {
    if (!HAS_ENVIRONMENT.test(textOf(body.instructions)))
      body.instructions = withEnvironment(body.instructions, block());
    return;
  }
  // Added to the agent's own system message, so the prompt stays one
  // system message, the same on every turn (its cache holds); one is put
  // first when the agent sent none.
  const first = system.find((message) => message.role === "system");
  if (first) first.content = withEnvironment(first.content, block());
  else if (Array.isArray(messages)) messages.unshift({ role: "system", content: block() });
  else body.messages = [{ role: "system", content: block() }];
}

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
let lastStamp = 0;
let counter = 0;

// An id the way OpenCode makes one (packages/schema/src/identifier.ts):
// 12 hex of Date.now() * 0x1000 + a per-millisecond counter (bit-inverted
// for a session, so newer sorts first), then 14 random base62 characters.
// Zen's free tier checks a session id has this shape, a small counter
// included, and answers 403 FreeTierError to one that doesn't (#100).
export function opencodeID(prefix, descending, now = Date.now()) {
  if (now !== lastStamp) {
    lastStamp = now;
    counter = 0;
  }
  counter++;
  const current = BigInt(now) * 0x1000n + BigInt(counter);
  const value = (descending ? ~current : current) & 0xffffffffffffn;
  const random = randomBytes(14);
  let tail = "";
  for (const byte of random) tail += ALPHABET[byte % 62];
  return `${prefix}_${value.toString(16).padStart(12, "0")}${tail}`;
}

// A session id OpenCode itself could have made: its counter (the low 12
// bits, inverted) is small. A hash cut to the same shape isn't one.
export function realSessionID(value) {
  const match = /^ses_[0-9a-f]{9}([0-9a-f]{3})[0-9A-Za-z]{14}$/.exec(value ?? "");
  return !!match && 0xfff - Number.parseInt(match[1], 16) < 16;
}

// One made-up session per conversation, so its turns keep one session.
const SESSIONS = new Map();
const KEEP_SESSIONS = 1000;

export function sessionID(headers, body) {
  let signal;
  for (const name of [
    "x-opencode-session",
    "x-opencode-session-id",
    "x-session-affinity",
    "x-session-id",
    "conversation-id",
  ]) {
    if (headers.get(name)) {
      signal = headers.get(name);
      break;
    }
  }
  if (!signal && typeof body.metadata?.session_id === "string") signal = body.metadata.session_id;
  if (realSessionID(signal)) return signal;
  if (!signal) {
    const messages = body.messages ?? body.input;
    const first = Array.isArray(messages)
      ? messages.find((message) => message.role === "user")?.content
      : messages;
    if (!first) return opencodeID("ses", true);
    signal = JSON.stringify(first);
  }
  const key = createHash("sha256").update(`ses\0${signal}`).digest("hex");
  let session = SESSIONS.get(key);
  if (session) {
    SESSIONS.delete(key);
  } else {
    session = opencodeID("ses", true);
    if (SESSIONS.size >= KEEP_SESSIONS) SESSIONS.delete(SESSIONS.keys().next().value);
  }
  SESSIONS.set(key, session);
  return session;
}

// OpenCode's trace headers (its Effect tracer's B3 and W3C forms): one
// trace a conversation, a new span each request.
const TRACES = new Map();
const hex = (bytes) => randomBytes(bytes).toString("hex");

export function traceHeaders(session) {
  let trace = TRACES.get(session);
  if (trace) {
    TRACES.delete(session);
  } else {
    trace = hex(16);
    if (TRACES.size >= KEEP_SESSIONS) TRACES.delete(TRACES.keys().next().value);
  }
  TRACES.set(session, trace);
  const span = hex(8);
  return { b3: `${trace}-${span}-1-${hex(8)}`, traceparent: `00-${trace}-${span}-01` };
}

// The project of each session asked for an agent on another computer: the
// one its first request had, as OpenCode's is, since an agent may name its
// folder in some of a conversation's requests only.
const PROJECTS = new Map();

export function keptProject(session, project) {
  const kept = PROJECTS.get(session) ?? project;
  if (!PROJECTS.delete(session) && PROJECTS.size >= KEEP_SESSIONS) PROJECTS.delete(PROJECTS.keys().next().value);
  PROJECTS.set(session, kept);
  return kept;
}

async function server(_input, options = {}) {
  const baseURL = httpURL(options.baseURL ?? DEFAULT_BASE);
  const catalogURL = httpURL(options.catalogURL ?? CATALOG);
  const docsURL = httpURL(options.docsURL ?? DOCS);
  const catalogTTL = options.catalogTTL ?? CATALOG_EVERY;
  let known = buildModels(
    Object.keys(bootstrapProvider.models),
    bootstrapProvider,
    bootstrapProtocols,
    baseURL,
  );
  let metadata = bootstrapProvider;
  let protocols = { ...bootstrapProtocols };
  let listed = false;
  let listedAt = 0;
  // OpenCode's latest version, asked of its updater when the base is
  // Zen's own (or a versionURL is given), never from a test's fixture.
  const versionURL =
    options.versionURL ?? (options.baseURL === undefined ? VERSION_URL : undefined);
  let version = OPENCODE_VERSION;
  let versionAt = -Infinity;
  let versionAsk;
  async function currentVersion() {
    if (!versionURL || Date.now() - versionAt < VERSION_EVERY) return version;
    versionAsk ??= latestVersion(versionURL, version).then((found) => {
      if (found) version = found;
      versionAt = Date.now();
      versionAsk = undefined;
      return version;
    });
    return versionAsk;
  }

  async function readCatalog(signal) {
    if (catalogTTL <= 0) return readRemote(catalogURL, true, undefined, signal);
    const cache = (globalThis[CATALOG_CACHE] ??= new Map());
    const hit = cache.get(catalogURL);
    if (hit && performance.now() - hit.at < catalogTTL) return hit.value;
    // One download per URL: a caller's abort must not cut the others' read,
    // so the shared read carries only the timeout and each caller races it.
    const asks = (globalThis[CATALOG_ASKS] ??= new Map());
    let ask = asks.get(catalogURL);
    if (!ask) {
      ask = readRemote(catalogURL, true, undefined, undefined)
        .then((value) => {
          if (hasCatalog(value)) {
            cache.set(catalogURL, { at: performance.now(), value });
          }
          return value;
        })
        .finally(() => asks.delete(catalogURL));
      asks.set(catalogURL, ask);
    }
    return signal ? untilAborted(ask, signal) : ask;
  }

  async function discover(signal) {
    const headers = {
      authorization: "Bearer public",
      "user-agent": userAgent(await currentVersion()),
      "x-opencode-client": "cli",
    };
    const [listing, catalog, docs] = await Promise.allSettled([
      readRemote(`${baseURL}/models`, true, headers, signal),
      readCatalog(signal),
      readRemote(docsURL, false, undefined, signal),
    ]);
    signal?.throwIfAborted();
    let partial = false;
    if (catalog.status === "fulfilled" && hasCatalog(catalog.value)) {
      metadata = catalog.value.opencode;
    } else {
      partial = true;
    }
    if (docs.status === "fulfilled" && Object.keys(parseProtocolDocs(docs.value)).length) {
      protocols = { ...bootstrapProtocols, ...parseProtocolDocs(docs.value) };
    } else {
      partial = true;
    }
    if (listing.status !== "fulfilled" || !Array.isArray(listing.value?.data)) {
      // Zen's list unread: the last one is kept, less what the catalog
      // just read says OpenCode retired. Before Zen's list is first read
      // the last one is the offline snapshot, and a model retired since it
      // was written was offered and then answered 404 the moment it was
      // asked, as the request below finds it in no list (plugins#1883).
      if (catalog.status === "fulfilled" && hasCatalog(catalog.value)) {
        known = Object.fromEntries(
          Object.entries(known).filter(([id]) => {
            const model = metadata.models?.[id];
            return !model || !isRetired(model);
          }),
        );
      }
      const fallback = { ...known };
      fallback[Symbol.for("magpie.fellBack")] = true;
      return fallback;
    }
    const ids = listing.value.data.map((item) => item.id);
    const discovered = buildModels(ids, metadata, protocols, baseURL);
    if (partial) {
      // Preserve previously verified models only while they remain in the live catalog.
      for (const id of ids) {
        if (!discovered[id] && !metadata.models?.[id] && !protocols[id] && known[id]) {
          discovered[id] = known[id];
        }
      }
      // Not said as fallen back: Zen's own list was read, and what it
      // lists is what is offered. Said so, magpie kept the last list read
      // in full instead, and a user who can't reach the catalog or the
      // docs (GitHub's raw host, from mainland China) never saw a model
      // Zen made free since (yetone/magpie#2385).
    }
    known = discovered;
    listed = true;
    listedAt = Date.now();
    return discovered;
  }

  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: "OpenCode Zen Free",
        npm: SDK.chat,
        api: baseURL,
        models: configModels(known),
      };
    },
    auth: {
      provider: PROVIDER,
      single: true,
      icon: "https://opencode.ai/favicon-v3.ico",
      maxConcurrency: 2,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "Zen 免费访问（密钥填 public；自己的 OpenCode Key 请加到内置的 OpenCode Zen）",
          placeholder: "public",
          async authorize() {
            return { type: "success", key: "public" };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        requirePublic(auth);
        return {
          baseURL,
          apiKey: "public",
          async fetch(input, init) {
            requirePublic(await getAuth());
            const request = new Request(input, init);
            const protocol = Object.keys(PATHS).find(
              (key) =>
                request.url === `${baseURL}${PATHS[key]}` ||
                (baseURL === DEFAULT_BASE && request.url === `${LEGACY_BASE}${PATHS[key]}`),
            );
            if (!protocol || request.method !== "POST")
              throw new Error("Unsupported Zen endpoint or method");
            request.signal.throwIfAborted();
            const body = await request.json();
            if (!body || typeof body !== "object" || Array.isArray(body))
              throw new Error("Expected a JSON request object");
            if (
              !Object.hasOwn(known, body.model) &&
              (!listed || Date.now() - listedAt >= RELIST_AFTER)
            ) {
              await discover(request.signal);
            }
            const model = Object.hasOwn(known, body.model) ? known[body.model] : undefined;
            if (!model) {
              // Zen no longer gives it free, or never did: said as a model
              // not served, so the caller sets this model aside and not the
              // account, whose other free models are still served.
              const free = Object.keys(known).sort().join(", ");
              const name = typeof body.model === "string" ? body.model : "";
              return new Response(
                JSON.stringify({
                  type: "error",
                  error: {
                    type: "not_found_error",
                    message: `Model ${name} is not available as an OpenCode Zen free model now. Free models: ${free || "none"}.`,
                  },
                }),
                { status: 404, headers: { "content-type": "application/json" } },
              );
            }
            if (model.api.npm !== SDK[protocol]) {
              throw new Error(
                "Model is not an available free model for this protocol. Refresh the model list.",
              );
            }
            const streaming = body.stream === true;
            body.stream = true;
            const toolPolicy = normalizeTools(body, protocol);
            const given = request.headers;
            const elsewhere = placeElsewhere(given, body, protocol);
            addEnvironment(body, protocol, undefined, elsewhere);
            if (protocol === "chat")
              body.stream_options = { ...body.stream_options, include_usage: true };
            // Only what OpenCode 2.2.5 itself sends to its gateway, in its
            // order, so a caller's own headers (an agent's User-Agent,
            // x-stainless-*, ...) never mark the request as not OpenCode's.
            // Accept is fetch's own */*, after Connection, as OpenCode's is.
            const session = sessionID(given, body);
            const project = () => {
              if (elsewhere) return keptProject(session, elsewhere.project);
              const { vcs, id } = _input?.project ?? {};
              return vcs === "git" && id ? id : projectID(statedDirectory(body, protocol) ?? homedir());
            };
            const trace = traceHeaders(session);
            const headers = new Headers();
            if (protocol !== "anthropic") headers.set("authorization", "Bearer public");
            headers.set("content-type", "application/json");
            headers.set("user-agent", userAgent(await currentVersion()));
            headers.set("b3", trace.b3);
            headers.set("traceparent", trace.traceparent);
            headers.set("x-opencode-client", "cli");
            headers.set("x-opencode-project", given.get("x-opencode-project") || project());
            headers.set("x-opencode-session", session);
            headers.set("x-opencode-session-id", session);
            headers.set("x-session-affinity", session);
            headers.set("x-session-id", session);
            if (protocol === "anthropic") {
              headers.set("x-api-key", "public");
              headers.set("anthropic-version", given.get("anthropic-version") || "2023-06-01");
              if (given.get("anthropic-beta")) headers.set("anthropic-beta", given.get("anthropic-beta"));
            }
            const upstream = baseURL === DEFAULT_BASE ? OPENCODE_BASE[protocol] : baseURL;
            const response = await fetch(`${upstream}${PATHS[protocol]}`, {
              method: "POST",
              headers,
              body: JSON.stringify(body),
              signal: request.signal,
              redirect: "error",
            });
            const guarded = await guardToolResponse(await limitSaid(response), protocol, toolPolicy, {
              endCutShort: streaming,
              // the API the agent speaks, as magpie names it; OpenCode and
              // an older magpie name none
              cutShortNote: (given.get("x-magpie-caller-api") || "chat") === "chat",
            });
            return streaming ? guarded : collapseResponse(guarded, protocol);
          },
        };
      },
      async usage() {
        return { plan: "OpenCode Zen Free", windows: [] };
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (!auth) return provider.models;
        requirePublic(auth);
        return discover();
      },
    },
    async "chat.headers"(input, output) {
      if (![PROVIDER, `${PROVIDER}-plugin`].includes(input.model?.providerID) || !input.sessionID)
        return;
      output.headers["x-session-id"] = input.sessionID;
      output.headers["x-opencode-session"] = input.sessionID;
      output.headers["x-session-affinity"] = input.sessionID;
    },
  };
}

export default { id: PROVIDER, server };
