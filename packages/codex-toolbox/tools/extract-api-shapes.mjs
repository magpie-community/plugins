import fs from "node:fs";
import path from "node:path";

// 从 Codex 客户端包里提取「接口 -> 期望响应结构」。
// 两条路：
//   1) 顺着 .parse(schema) 找到 zod schema 定义，按字段和类型生成应答；
//   2) 找不到 schema 时，从调用点后面的代码里读出响应被访问了哪些字段，按用法猜类型。
// 输出 compat/api-shapes.json：{ "/接口/模板": { 字段: 默认值 } }。

const asarPath = process.argv[2] || "";
const outPath = process.argv[3] || "";
if (!asarPath || !outPath) {
  console.error("usage: node tools/extract-api-shapes.mjs <app.asar|webview.asar> <out.json>");
  process.exit(1);
}

const buf = fs.readFileSync(asarPath);
const headerSize = buf.readUInt32LE(12);
const header = JSON.parse(buf.toString("utf8", 16, 16 + headerSize));
const base = 16 + headerSize;

const files = [];
(function walk(node, prefix) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const full = prefix ? prefix + "/" + name : name;
    if (entry.files) walk(entry, full);
    else files.push({ path: full, offset: Number(entry.offset || 0), size: entry.size });
  }
})(header, []);

const chunks = [];
for (const file of files) {
  if (!/\.(js|mjs|cjs)$/.test(file.path) || file.size < 500) continue;
  chunks.push({ name: file.path, text: buf.toString("utf8", base + file.offset, base + file.offset + file.size) });
}

const schemaCache = new Map();

function readObjectFields(text, braceIndex) {
  let depth = 0;
  let end = braceIndex;
  for (let index = braceIndex; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === "{") depth += 1;
    else if (ch === "}") { depth -= 1; if (depth === 0) { end = index; break; } }
  }
  const body = text.slice(braceIndex + 1, end);
  const fields = [];
  let level = 0;
  let key = "";
  let inKey = false;
  let value = "";
  let inValue = false;
  for (const ch of body) {
    if (!inKey && !inValue) {
      if (ch === '"' && level === 0) { inKey = true; key = ""; continue; }
      if ("{[( ".includes(ch)) level += 1;
      else if ("}]) ".includes(ch)) level -= 1;
      continue;
    }
    if (inKey) {
      if (ch === '"') { inKey = false; inValue = true; value = ""; continue; }
      key += ch;
      continue;
    }
    if (inValue) {
      if (ch === '"' && level === 0) {
        fields.push({ name: key, sample: value });
        inValue = false; key = ""; value = "";
        continue;
      }
      if ("{[( ".includes(ch)) level += 1;
      else if ("}]) ".includes(ch)) level -= 1;
      value += ch;
    }
  }
  return fields;
}

function extractSchemaFields(text, schemaName) {
  if (schemaCache.has(schemaName)) return schemaCache.get(schemaName);
  let fields = findSchemaLiteral(text, schemaName);
  if (!fields) {
    // 导出时改名：n.d(t,{FY:h,...}) —— 先把别名解回来
    const alias = new RegExp("\\b" + schemaName.replace(/\$/g, "\\$") + "\\s*:\\s*([A-Za-z_$][\\w$]*)").exec(text);
    if (alias) fields = findSchemaLiteral(text, alias[1]);
  }
  schemaCache.set(schemaName, fields);
  return fields;
}

function findSchemaLiteral(text, schemaName) {
  const pattern = new RegExp("(?:^|[,;=({\\s])" + schemaName.replace(/\$/g, "\\$") + "\\s*=\\s*[A-Za-z_$][\\w$]*\\.Ikc\\(\\{");
  const match = pattern.exec(text);
  if (!match) return null;
  const brace = text.indexOf("{", match.index + match[0].length - 1);
  const fields = readObjectFields(text, brace);
  return fields.length ? fields : null;
}

// 游标类字段固定为 null（客户端普遍按 string|null 用）
const CURSOR_FIELDS = new Set(["cursor", "next_cursor", "prev_cursor", "next_page_token", "page_token", "offset"]);

const RESERVED = new Set([
  "length", "map", "filter", "find", "some", "forEach", "every", "reduce", "flatMap", "sort", "slice",
  "includes", "startsWith", "endsWith", "split", "join", "trim", "replace", "match", "toString", "valueOf",
  "then", "catch", "finally", "constructor", "prototype", "keys", "values", "entries", "at", "concat", "indexOf",
  "push", "pop", "shift", "unshift", "charAt", "substring", "substr", "padStart", "padEnd", "toLowerCase", "toUpperCase"
]);

// 真实接口字段：要么带下划线，要么是这些常见名字；其余（压缩后的短标识符）丢掉
const COMMON_FIELDS = new Set([
  "items", "data", "cursor", "error", "id", "name", "type", "state", "status", "title", "url", "value",
  "values", "result", "results", "entries", "list", "total", "count", "next", "prev", "page", "size",
  "kind", "label", "description", "provider", "providers", "plugins", "apps", "links", "accounts", "account",
  "user", "profile", "permissions", "capabilities", "capability", "config", "settings", "meta", "metadata",
  "content", "text", "message", "messages", "conversation", "conversations", "model", "models", "slug",
  "icon", "image", "images", "file", "files", "folder", "folders", "node", "nodes", "children", "parent",
  "path", "paths", "reference", "references", "favorites", "thumbnail", "thumbnails", "usage", "credits",
  "plan", "plans", "quota", "limits", "features", "flags", "enabled", "disabled", "available", "availability",
  "detail", "details", "records", "rows", "nodes", "assets", "asset", "tags", "groups", "filters", "sort",
  "order", "version", "versions", "display", "snippet", "preview", "attachments", "attachment", "sources"
]);

function defaultFor(sample) {
  const text = String(sample || "");
  if (/\.YOg\(/.test(text)) return [];
  if (/\.Ikc\(/.test(text)) return {};
  if (/\.zMY\(\)/.test(text)) return false;
  if (/\.aig\(\)/.test(text)) return 0;
  if (/\.YjP\(\)/.test(text)) return "";
  const literal = /\.euz\("([^"]+)"\)/.exec(text);
  if (literal) return literal[1];
  return undefined;
}

// 从调用点往后看代码，推出响应里被读了哪些字段、各自像什么类型
function fieldsFromUsage(text, callIndex) {
  const window = text.slice(callIndex, callIndex + 1600);
  const before = text.slice(Math.max(0, callIndex - 300), callIndex);
  const names = new Set();
  const eq = before.lastIndexOf("=");
  if (eq > 0) {
    const head = before.slice(0, eq);
    const name = /([A-Za-z_$][\w$]*)\s*$/.exec(head);
    if (name && !RESERVED.has(name[1])) names.add(name[1]);
  }
  if (!names.size) {
    const parsed = /\.([A-Za-z_$][\w$]*)\.parse\(/.exec(window);
    if (parsed && parsed[1] !== "parse" && !RESERVED.has(parsed[1])) names.add(parsed[1]);
  }
  if (!names.size) return null;
  const usage = new Map();
  for (const name of names) {
    const escaped = name.replace(/\$/g, "\\$");
    const fieldPattern = new RegExp("\\b" + escaped + "\\??\\.([A-Za-z_$][\\w$]*)", "g");
    let hit;
    while ((hit = fieldPattern.exec(window)) !== null) {
      const field = hit[1];
      if (RESERVED.has(field)) continue;
      if (!/^[a-z][a-z0-9_]*$/.test(field)) continue;
      if (!field.includes("_") && !COMMON_FIELDS.has(field)) continue;
      const after = window.slice(hit.index + hit[0].length, hit.index + hit[0].length + 40);
      let kind = "unknown";
      if (/^\s*\??\.\s*(map|filter|find|some|forEach|every|reduce|flatMap|sort)\s*\(/.test(after)) kind = "array";
      else if (/^\s*\??\.\s*(length|at)\b/.test(after)) kind = "array";
      else if (/^\s*\[/.test(after)) kind = "object";
      else if (/^\s*\??\.\s*[A-Za-z_$]/.test(after)) kind = "object";
      else if (/^\s*===\s*"/.test(after)) kind = "string";
      const current = usage.get(field);
      if (!current || current === "unknown") usage.set(field, kind);
    }
  }
  if (!usage.size) return null;
  const template = {};
  for (const [field, kind] of usage) {
    if (CURSOR_FIELDS.has(field)) { template[field] = null; continue; }
    template[field] = kind === "array" ? [] : kind === "string" ? "" : {};
  }
  return template;
}

const shapes = {};
const stats = { schema: 0, usage: 0, none: 0 };
for (const chunk of chunks) {
  const callPattern = /safe(?:Get|Post|Put|Patch|Delete)\("(\/[^"]*)"/g;
  let call;
  while ((call = callPattern.exec(chunk.text)) !== null) {
    const apiPath = call[1];
    if (!apiPath.startsWith("/") || apiPath.startsWith("/backend-api")) continue;
    if (shapes[apiPath]) continue;
    const window = chunk.text.slice(call.index, call.index + 2400);
    const parseMatch = /\.([A-Za-z_$][\w$]*)\.parse\(/.exec(window);
    let template = null;
    if (parseMatch) {
      const fields = extractSchemaFields(chunk.text, parseMatch[1]);
      if (fields && fields.length) {
        template = {};
        for (const field of fields) {
          const value = defaultFor(field.sample);
          if (value !== undefined) template[field.name] = value;
        }
        if (Object.keys(template).length) stats.schema += 1;
      }
    }
    if (!template) {
      template = fieldsFromUsage(chunk.text, call.index);
      if (template) stats.usage += 1;
    }
    if (!template || !Object.keys(template).length) { stats.none += 1; continue; }
    shapes[apiPath] = template;
  }
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(shapes, null, 2) + "\n", "utf8");
console.error("endpoints: " + Object.keys(shapes).length + " (schema " + stats.schema + ", usage " + stats.usage + ", skipped " + stats.none + ") -> " + outPath);
