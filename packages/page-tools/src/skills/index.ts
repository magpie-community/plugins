import type { McpContent, McpServerDef } from "../mcp-http.ts";
import { JsonRpcError } from "../mcp-http.ts";
import { parseSkillUri } from "./catalog.ts";
import type { ReadFileResult, SkillCatalog } from "./catalog.ts";

const MAX_READ_TEXT_BYTES = 256 * 1024;

export const SKILLS_SERVER_DESCRIPTION = "Read a server's skill before its tools.";

function textResult(text: string, isError = false): { content: McpContent[]; isError?: boolean } {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function formatKb(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  while (end > 0) {
    try {
      const out = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, end));
      return { text: out, truncated: true };
    } catch {
      end--;
    }
  }
  return { text: "", truncated: true };
}

function requireUri(params: any): string {
  if (!params || typeof params.uri !== "string" || params.uri.length === 0) {
    throw new JsonRpcError(-32602, "Invalid params: uri must be a non-empty string");
  }
  return params.uri;
}

export function createSkillsServerDef(catalog: SkillCatalog): McpServerDef {
  const listTool = async (args: Record<string, unknown>) => {
    const generation = catalog.generation?.id ?? "unknown";
    const servers = catalog.servers();
    const server = typeof args.server === "string" && args.server.trim() ? args.server.trim() : undefined;
    if (server && !servers.includes(server)) {
      const available = servers.length ? servers.join(", ") : "(none)";
      return textResult(`No skills published for server ${server} (generation ${generation}). Servers with skills: ${available}.`);
    }
    const metas = catalog.listWithMeta(server);
    if (metas.length === 0) {
      return textResult(`No skills published (generation ${generation}).`);
    }
    const lines = [
      `${metas.length} ${metas.length === 1 ? "skill" : "skills"} (generation ${generation}). Load one with get before using that server's tools.`,
    ];
    for (const meta of metas) {
      const bytes = meta.entry.resources.reduce((sum, r) => sum + r.size, 0);
      const description = String(meta.entry.frontmatter.description ?? "").replace(/\s*\n\s*/g, " ").trim();
      lines.push(`- ${meta.skill} — server: ${meta.server} — uri: ${meta.entry.uri} — ${meta.entry.resources.length} files, ${formatKb(bytes)} KB`);
      lines.push(`  ${description}`);
    }
    return textResult(lines.join("\n"));
  };

  const getTool = async (args: Record<string, unknown>) => {
    const input = typeof args.uri === "string" ? args.uri : "";
    if (!input) return textResult("uri is required. Pass a skill:// URI, <server>/<skill>, or unique skill name.", true);
    const resolved = catalog.normalizeSkillRef(input);
    if (!resolved.ok) {
      const candidates = resolved.candidates.length ? `\nNearest candidates:\n${resolved.candidates.map((c) => `- ${c}`).join("\n")}` : "";
      return textResult(`${resolved.message}${candidates}`, true);
    }
    const file = catalog.readFile(resolved.uri);
    const meta = catalog.getSkillMeta(resolved.uri);
    if (!file || !meta || file.text === undefined) {
      return textResult(`Unable to load SKILL.md for ${resolved.uri}.`, true);
    }
    const supporting = meta.entry.resources.filter((r) => r.uri !== meta.entry.uri);
    const lines = [
      `uri: ${meta.entry.uri}`,
      `root: ${meta.rootUri}`,
      `digest: ${file.digest}`,
      "",
      file.text,
      "",
      "Files in this skill:",
    ];
    if (supporting.length === 0) {
      lines.push("- (none)");
    } else {
      for (const r of supporting) lines.push(`- ${r.uri} (${r.size} bytes)`);
    }
    lines.push(
      "",
      `Note: Relative paths in SKILL.md resolve against ${meta.rootUri}/; read them with the \`read\` tool. Files are delivered as text only and nothing is installed locally.`,
    );
    return textResult(lines.join("\n"));
  };

  const readTool = async (args: Record<string, unknown>) => {
    const uri = typeof args.uri === "string" ? args.uri : "";
    if (!uri) return textResult("uri is required. Pass a skill:// file or directory URI.", true);
    const file = catalog.readFile(uri);
    if (file) {
      if (file.text === undefined) {
        return textResult(`Binary file: ${file.uri} (${file.mimeType}, ${file.size} bytes). Binary files are not delivered by this tool.`, true);
      }
      const truncated = truncateUtf8(file.text, MAX_READ_TEXT_BYTES);
      const lines = [
        `uri: ${file.uri}`,
        `mimeType: ${file.mimeType}`,
        `size: ${file.size}`,
        `digest: ${file.digest}`,
        "",
        truncated.text,
      ];
      if (truncated.truncated) {
        lines.push("", `[truncated: output limited to ${MAX_READ_TEXT_BYTES} bytes of UTF-8 text]`);
      }
      return textResult(lines.join("\n"));
    }
    const directory = catalog.readDirectory(uri);
    if (directory) {
      const parsedDirectory = parseSkillUri(uri, { allowTrailingSlash: true });
      const lines = [`uri: ${parsedDirectory?.canonicalUri ?? uri.replace(/\/$/, "")}`, "", "Direct children:"];
      if (directory.length === 0) {
        lines.push("- (empty)");
      } else {
        for (const child of directory) {
          lines.push(`- ${child.name} — ${child.mimeType} — ${child.uri}`);
        }
      }
      return textResult(lines.join("\n"));
    }
    return textResult(`No file or directory found at ${uri}. Call get for the skill URI to see the skill's file list.`, true);
  };

  return {
    serverName: "skills",
    serverDescription: SKILLS_SERVER_DESCRIPTION,
    instructions: () => {
      const servers = catalog.servers();
      const serverText = servers.length ? servers.join(", ") : "none currently published";
      return `${SKILLS_SERVER_DESCRIPTION} Skills are currently published for: ${serverText}. Workflow: call list once per task, load the matching manual with get, then use read for referenced files before calling that server's tools.`;
    },
    tools: [
      {
        name: "list",
        description: "List usage skills (manuals) published for the MCP servers behind this hub, optionally filtered by server. Check this once per task before first using a server's tools, then load the matching skill with get.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "Optional MCP server id to filter by." },
          },
          additionalProperties: false,
        },
      },
      {
        name: "get",
        description: "Load a skill's full SKILL.md instructions and file manifest. Accepts a skill:// URI, <server>/<skill>, or unique skill name. Call this before using a server's tools to follow its rules and references.",
        inputSchema: {
          type: "object",
          properties: {
            uri: { type: "string", description: "skill:// URI, <server>/<skill>, or unique skill name." },
          },
          required: ["uri"],
          additionalProperties: false,
        },
      },
      {
        name: "read",
        description: "Read a supporting file or list a directory inside a published skill by its skill:// URI (e.g. skill://<server>/<skill>/references/guide.md). Text files above 256 KiB are truncated; binary files error.",
        inputSchema: {
          type: "object",
          properties: {
            uri: { type: "string", description: "skill:// URI of a file or directory inside a published skill." },
          },
          required: ["uri"],
          additionalProperties: false,
        },
      },
    ],
    handlers: {
      list: listTool,
      get: getTool,
      read: readTool,
    },
    extraMethods: {
      "skills/list": async (_params: any) => ({
        resultType: "complete",
        skills: catalog.list(),
        ttlMs: 60000,
        cacheScope: "shared",
      }),
      "skills/get": async (params: any) => {
        const uri = requireUri(params);
        const skill = catalog.get(uri);
        if (!skill) throw new JsonRpcError(-32602, `Unknown skill URI: ${uri}`);
        return { resultType: "complete", skill };
      },
      "resources/read": async (params: any) => {
        const uri = requireUri(params);
        const file: ReadFileResult | null = catalog.readFile(uri);
        if (!file) throw new JsonRpcError(-32602, `Unknown resource URI: ${uri}`);
        return {
          contents: [
            file.text !== undefined
              ? { uri: file.uri, mimeType: file.mimeType, text: file.text }
              : { uri: file.uri, mimeType: file.mimeType, blob: file.base64! },
          ],
        };
      },
      "resources/directory/read": async (params: any) => {
        const uri = requireUri(params);
        const resources = catalog.readDirectory(uri);
        if (!resources) throw new JsonRpcError(-32602, `Unknown or non-directory resource URI: ${uri}`);
        return { resultType: "complete", resources };
      },
    },
    extraCapabilities: () => {
      if (process.env.SKILLS_DECLARE_EXTENSION === "1") {
        return { resources: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } } };
      }
      return {};
    },
    backendForTool: () => "skills",
  };
}
