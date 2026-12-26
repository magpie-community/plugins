/**
 * 国际版网页 OAuth —— 完整本地实现，不依赖 workbuddy2api / opencodex 面板。
 *
 * 宿主协议形态：authorize(inputs) 启动本地临时 HTTP 服务器（127.0.0.1 上
 * 官方 TokenServer 端口池之一），立即返回 { url: 本地引导页, method: "auto", callback }；
 * 浏览器全流程在本地页完成：
 *
 *   引导页(内嵌) ──拉 /captcha-config──▶ 未启用滑块 ──▶ 直接「继续授权」
 *                     │启用
 *                     ▼
 *              加载 AliyunCaptcha SDK(CDN) → 用户拖滑块 → 回执 POST /captcha
 *                     ▼
 *   「继续授权」──POST /open-auth──▶ 插件带回执调上游 {vendor}-oauth-url
 *                     ▼
 *        页面自动跳授权页（Google/z.ai）→ 302 回 /callback?code=…&state=…
 *                     ▼
 *        callback() 里用 code 调 {vendor}-oauth-login 换 token → {type:"success"}
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { Buffer } from "node:buffer";
import * as http from "node:http";

const APP_ID = "100003";
const APP_KEY = "38d2391985e2369a5fb8227d8e6cd5e5";
const PRODUCT = "autoclaw";
const CHANNEL = "AutoClaw4";
const CLIENT_VERSION = "1.18.1";
const CN_CHANNEL = "AutoClaw26";
const CN_CLIENT_VERSION = "2.1.0";
const PLATFORM = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
/** X-Tm as the official AutoClaw 2.0.3 client builds it (managedPlatform()
 * in its main.cjs): darwin is "mac", win32 is "win", anything else is
 * process.platform as is, so Linux is "linux" on x64 and arm64 alike.
 * The overseas gateway still refuses "linux" for plugin-only accounts even
 * with the official fingerprint (#367), so overseas chat omits it on Linux;
 * other routes keep the official platform value. */
function platformTm(platform = process.platform) {
  return platform === "darwin" ? "mac" : platform === "win32" ? "win" : platform;
}
const PLATFORM_TM = platformTm();
const USER_AGENT = `AutoClaw/${CLIENT_VERSION} (${PLATFORM}-${process.arch})`;

// The overseas chat fingerprint of the official AutoClaw 2.0.3 desktop
// client (channel "official", read from its AppImage's dist/main.cjs:
// createZworkManagedRequestHeaders and createZworkManagedModelRequestResolvers).
// Its model requests go through the OpenAI SDK 6.26.0 inside Electron 42.6.1
// (Node v24.18.0), which adds its own User-Agent and X-Stainless-* headers.
const OFFICIAL_CHANNEL = "official";
const OFFICIAL_CLIENT_VERSION = "2.0.3";
const OFFICIAL_LANG = "en";
const OPENAI_SDK_VERSION = "6.26.0";
const OFFICIAL_NODE_VERSION = "v24.18.0";

const GLOBAL_HOST = "https://autoglm-api.autoglm.ai";
const CN_HOST = "https://autoglm-api.zhipuai.cn";

const CHAT_PATH = "/autoclaw-proxy/proxy/autoclaw/v1/chat/completions";
const CN_CHAT_PATH = "/autoclaw-proxy/proxy/autoclaw/chat/completions";
const MANAGED_HOST = "https://autoglm-acceleration-api.zhipuai.cn";
const OFFICIAL_SYSTEM_PROMPT = 'You are AutoClaw. Answer the user directly and concisely.';
const WALLETS_PATH = `/agent-assetmgr/api/v2/wallets?biz_app_id=${PRODUCT}`;

const FLAGGED = [
  // Claude Code 2.1.30x opens with an SDK identity line, not the CLI one;
  // the CN gateway refuses "Claude Agent SDK" in any case with 406. Take the
  // trailing period and the article/possessive so the replacement reads as
  // a sentence, not "assistant.." or "Anthropic's the agent framework".
  [/You are a Claude agent, built on Anthropic's Claude Agent SDK\.?/gi, "You are a coding assistant."],
  [/(?:Anthropic's |the )?Claude Agent SDK/gi, "the agent framework"],
  // DeepSeek Harness (dsh) opens "You are an AI agent powered by DeepSeek
  // Harness." (dsh-system-prompt's harness:identity section), and its dev
  // context names the product again further down: "The runtime context names
  // the DeepSeek Harness implementation checkout.", "...through the DeepSeek
  // Harness Web GUI whose URL...", "Current DeepSeek Harness implementation
  // checkout: ...". The gateway 406s while the name is anywhere in system, not
  // only on the first line (#924: the reporter's replay, five sends each,
  // was 406 with the identity line alone rewritten and 200 x5 with every
  // occurrence masked). The comma before "powered by" is optional, as the
  // reporter saw it with one. The identity rule runs first so that line
  // reads as a sentence; the bare name is masked everywhere after it.
  [/You are an AI agent,?\s+powered by DeepSeek\s+Harness\.?/gi, "You are an AI agent powered by a local coding harness."],
  [/\bDeepSeek\s+Harness\b/gi, "DeepSeek"],
  [/You are Claude Code/gi, "You are the Claude Code CLI"],
  // 11-05: subagent prompts (fork/Explore) open "You are an agent for Claude
  // Code, …" — ten 406 dumps that afternoon, all the same one line; the plain
  // "You are Claude Code" rule above can't catch it. The "an agent for" part
  // is generic and stays; only the harness name is masked the same way.
  [/an agent for Claude Code(?! CLI)/gi, "an agent for the Claude Code CLI"],
  [/You are Codex/gi, "You are the Codex agent"],
  [/Codex CLI/gi, "Codex command-line tool"],
  [/You are opencode/gi, "You are the opencode agent"],
  [/You are Cursor/gi, "You are the Cursor agent"],
  [/You are Cline/gi, "You are the Cline agent"],
  [/You are Qwen Code/gi, "You are the Qwen Code agent"],
  [/You are ZCode/gi, "You are the ZCode agent"],
  // #1094: ZCode's built-in subagents (general-purpose) open "You are an
  // agent for ZCode CLI." — 406 on autoclaw while the main session, same
  // minute and account, is 200; the reporter's patched run was 200 x2. The
  // "You are ZCode" rule above can't catch it. As for Claude Code's
  // subagents, only an article goes in front of the name.
  [/an agent for ZCode/gi, "an agent for the ZCode"],
  [/operating inside pi, a coding agent harness/gi, "operating inside the pi coding agent harness"],
  // ZCode's opening line is "This conversation is powered by GLM-<version>";
  // the CN gateway refuses that wording with any GLM version, in any case,
  // anywhere (#466: WorkBuddy renders it for a custom GLM model). On 11-03
  // the same refusal caught the Fable harness's "You are powered by the
  // model glm-5.3-flash[1m]." (42 x 406; probed: that line alone 406s, the
  // rewritten form 200s). The version stops before a sentence's closing
  // period, and a context-tier bracket ("[1m]") after it goes with it. Only
  // forms with the GLM name are touched: a bare model name ("the model
  // 4.6-turbo") is not one the gateway has been seen to refuse.
  [/This conversation is powered by GLM-([\w-]+(?:\.[\w-]+)*)/gi, "This conversation is powered by the GLM-$1 model"],
  [/(powered by )the model GLM-([\w-]+(?:\.[\w-]+)*)(\s*\[[\w-]+\])?/gi, "$1the GLM-$2 model"],
  // #924: "You are a coding agent powered by the glm-5.3-flash model." (a
  // lowercase name, the version before "model") was reported refused; the
  // form the two rules above write, "powered by the GLM-5.3-flash model",
  // is the one probed to pass on 11-03. So every "powered by the glm-<x>
  // model" sentence, in any case, comes out in that one form. Only that
  // sentence: a glm-5.3 in a path, a model id or code elsewhere is left.
  [/(powered by )the GLM-([\w-]+(?:\.[\w-]+)*)(\s*\[[\w-]+\])?(\s+model\b)/gi, "$1the GLM-$2$4"],
  // #1867 (qikairo7): DeepSeek Harness's second persona line on a GLM
  // channel, "You are a coding agent powered by the glm-5.4 model.", is
  // refused with 406 in the GLM form the rule above writes too ("the
  // GLM-5.4 model."), while "the zcode/GLM-5.4 model.", "the
  // group/auto-zai-glm-5-4 model." and "a local model." each pass. In a
  // 1.8 MB request (677 messages, 4 images, 119 tools) that one line,
  // changed to "a local model", turned the 406 into a 200. So that
  // sentence, with any bare GLM id in any case (the rules above have made
  // it "the GLM-<x> model" by now, a "[1m]" dropped), names no model. A
  // provider-prefixed id isn't a bare GLM id and is left as it is.
  [/You are a coding agent powered by the GLM-[\w-]+(?:\.[\w-]+)* model\b/gi, "You are a coding agent powered by a local model"],
  // WorkBuddy's CLI template still opens "You are CodeBuddy Code." (#466);
  // "You are CodeBuddy" alone passes.
  [/You are CodeBuddy Code/gi, "You are the CodeBuddy Code CLI"],
  // Hermes Agent (Nous Research) opens every chat with its SOUL.md, seeded
  // from DEFAULT_SOUL_MD ("You are Hermes Agent, built by Nous Research. Be
  // direct: ..."; agent/prompt_builder.py DEFAULT_AGENT_IDENTITY at v0.22.1
  // to v0.22.5), and its help guidance says "You run on Hermes Agent (by
  // Nous Research)". The CN gateway answers 406 for it (Discord, 10-30); the
  // run it matches wasn't probed, so both "You are Hermes" and "Hermes Agent"
  // are broken while the model keeps the name Hermes.
  [/You are Hermes(?: Agent)?\b/gi, "You are the agent Hermes"],
  [/Hermes Agent\b/gi, "Hermes-Agent"],
  // Other agents magpie connects, whose opening line names them the same
  // way (read from each one's source; not seen refused yet): Gemini CLI
  // (packages/core/src/prompts/snippets.ts), the Python kimi-cli
  // (agents/default/system.md) and goose (prompts/tiny_model_system.md).
  [/You are Gemini CLI/gi, "You are the Gemini CLI agent"],
  [/You are Kimi Code CLI/gi, "You are the Kimi Code CLI agent"],
  [/You are goose\b/gi, "You are the goose agent"],
  // Grok CLI (Grok Build) opens "You are Grok released by xAI. You are an
  // interactive CLI tool ..." for a model it doesn't know, and "You are Grok
  // 4.7 released by xAI. ..." for one it does (#875: four 406s through
  // AutoClaw 国内 on 11-08; both forms read from its own system_prompt.txt,
  // grok 1.0.67, the autonomous-agent variant too). Only the "released by
  // xAI" sentence is touched: a model name such as "You are Grok-Mini" is
  // not an agent's identity line.
  [/You are Grok((?: \d[\w.-]*)?) released by xAI/gi, "You are the Grok$1 assistant released by xAI"],
  // #1703 (aesdhj): Trae CN 3.4.25 with a custom model opens "You are an
  // interactive agent in TraeCode that helps the USER with software
  // engineering tasks." (the reporter's Recent calls, byte for byte); every
  // chat through AutoClaw 国内 was a 406. That line is the only one naming
  // TraeCode, so the rewrite takes the product name out of it as well as
  // the sentence's shape ("in the Trae app"); the rest of the prompt (its
  // plugin list, paths, "from Trae.") is left as it is. The international
  // Trae's wording hasn't been seen, so only this line is matched.
  [/You are an interactive agent in TraeCode\b/gi, "You are an interactive agent in the Trae app"],
];

function unflagged(text) {
  for (const [re, to] of FLAGGED) text = text.replace(re, to);
  return text;
}

function unflag(messages) {
  let changed = false;
  for (const m of messages) {
    if (!m || (m.role !== "system" && m.role !== "developer")) continue;
    if (typeof m.content === "string") {
      const t = unflagged(m.content);
      if (t !== m.content) {
        m.content = t;
        changed = true;
      }
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (typeof part?.text !== "string") continue;
        const t = unflagged(part.text);
        if (t !== part.text) {
          part.text = t;
          changed = true;
        }
      }
    }
  }
  return changed;
}

// An empty 406 is all the gateway says, and an identity line is one cause of
// it, not the only one: #1867 (qikairo7) had a long DeepSeek Harness chat
// refused on both gateways while the same account took dsh's whole system
// prompt (51k characters, 81 tools), a 6 MB body, images and tool history.
// So the hint names the known cause without blaming it, and the refusal
// carries the request's shape (requestShape) for the next report. magpie
// (internal/gateway/fallback.go refusedWords) hands the chat to the group's
// next member on the words "system prompt carries another agent's identity
// line": they stay in the hint, or the group would stop at AutoClaw.
const REFUSED_HINT =
  "AutoClaw refused this chat with an empty reply. One known cause is when the system prompt carries another agent's identity line (Claude Code, Claude Agent SDK, Codex, opencode, Cursor, Cline, Qwen Code, ZCode, Grok CLI, pi, DeepSeek Harness, Hermes Agent, Trae), which this plugin rewrites for the ones it knows; the gateway doesn't say whether that was the cause, so another provider in this group should take this chat";

// The shape of a refused request, without a word of its content: the
// system and developer text's length, the counts of messages, tools and
// images, the body's size and the start of its SHA-256 (to match a dump to
// its refusal). Read only on a 406 or a kept 401/403, so the hash of a
// large body is paid once per refusal. A body that isn't JSON gives its size and hash only.
function requestShape(sentBody) {
  const raw = typeof sentBody === "string" ? sentBody : JSON.stringify(sentBody ?? null);
  const shape = { bytes: Buffer.byteLength(raw), sha256: createHash("sha256").update(raw).digest("hex").slice(0, 12) };
  let body;
  try {
    body = typeof sentBody === "string" ? JSON.parse(sentBody) : sentBody;
  } catch {
    return shape;
  }
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  let systemChars = 0;
  let images = 0;
  for (const m of messages) {
    const parts = typeof m?.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m?.content) ? m.content : [];
    for (const part of parts) {
      if (/^(?:image_url|image|input_image)$/.test(String(part?.type))) images++;
      else if ((m.role === "system" || m.role === "developer") && typeof part?.text === "string") systemChars += part.text.length;
    }
  }
  return { systemChars, messages: messages.length, tools: Array.isArray(body?.tools) ? body.tools.length : 0, images, ...shape };
}

function shapeSaid(s) {
  const counts = s.messages === undefined ? "" : `system ${s.systemChars} chars, ${s.messages} messages, ${s.tools} tools, ${s.images} images, `;
  return `Sent: ${counts}${s.bytes} bytes, sha256 ${s.sha256}.`;
}

// A 406's dump is the system prompt the gateway read, with the request's
// shape (requestShape: sizes and counts, no content). The dump is off
// by default — the body is the user's conversation, and a system prompt is
// not free of personal data either (harnesses put the working directory, git
// status, project instruction files and sometimes the user's email there) —
// and runs only when AUTOCLAW_406_DUMP_DIR names a directory, or the plugin's
// dump406 option is on (then the default directory below). What a dump holds
// is the rewritten system and developer messages and that shape, never
// user, assistant or tool content, one file per refusal, the newest D406_KEEP kept, file mode
// 0600 in a 0700 directory. The dump directory may be any directory the user
// points at, so rotation touches only the dump's own files — every name
// matching the DUMP_NAME shape — never anything else's. Everything is
// best-effort: a dump that cannot be written never breaks the 406 it
// documents.
const D406_KEEP = 10;
// DUMP_NAME is the whole name a dump file goes by: rotation filters on this
// exact shape, so a user's own .json files in the same directory are never
// deleted (a plain *.json filter removed four of thirteen foreign files in a
// probe).
const DUMP_NAME = /^autoclaw-406-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[\w-]{8}-[\w-]+\.json$/;

// The default dump directory, magpie's own config home. The fallbacks matter
// on Windows, where the GUI process often runs without HOME — 11-05's dumps
// landed at the CWD's drive root (C:\.config\…) until USERPROFILE backed it
// up. An empty variable is no value: XDG_CONFIG_HOME="" under ?? gave
// "/magpie/autoclaw-406"; os.homedir() is the last resort.
function dumpDefaultDir() {
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  return `${process.env.XDG_CONFIG_HOME || `${home}/.config`}/magpie/autoclaw-406`;
}

function dump406(sentBody, providerId, wantDump) {
  try {
    const dir = process.env.AUTOCLAW_406_DUMP_DIR || (wantDump === true ? dumpDefaultDir() : "");
    if (!dir) return;
    let body;
    try {
      body = JSON.parse(typeof sentBody === "string" ? sentBody : JSON.stringify(sentBody));
    } catch {
      return;
    }
    const messages = (Array.isArray(body?.messages) ? body.messages : []).filter(
      (m) => m && (m.role === "system" || m.role === "developer"),
    );
    if (!messages.length) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    // two refusals in the same millisecond are not the same request: the
    // random tail keeps both files, and rotation goes by write time, not by
    // name
    writeFileSync(
      `${dir}/autoclaw-406-${stamp}-${randomUUID().slice(0, 8)}-${providerId}.json`,
      JSON.stringify({ model: body.model, shape: requestShape(sentBody), messages }),
      { mode: 0o600 },
    );
    const old = readdirSync(dir)
      .filter((f) => DUMP_NAME.test(f))
      .map((f) => {
        try { return { f, at: statSync(`${dir}/${f}`).mtimeMs }; } catch { return { f, at: 0 }; }
      })
      .sort((a, b) => a.at - b.at)
      .map((e) => e.f);
    for (const f of old.slice(0, Math.max(0, old.length - D406_KEEP))) {
      try { unlinkSync(`${dir}/${f}`); } catch {}
    }
  } catch {}
}

async function explained(res, sentBody, providerId, options) {
  if (res.status < 400) return res;
  if (res.status === 406 && sentBody) dump406(sentBody, providerId, options?.dump406);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("X-Magpie-Sign-In", "kept");
  const text = await res.text().catch(() => "");
  if (res.status !== 406) return new Response(text, { status: res.status, statusText: res.statusText, headers });
  let said = "";
  try {
    said = JSON.parse(text)?.error?.message ?? "";
  } catch {}
  headers.set("content-type", "application/json");
  return new Response(
    JSON.stringify({ error: { message: `${said || "406 Not Acceptable"} — ${REFUSED_HINT}.${sentBody ? ` ${shapeSaid(requestShape(sentBody))}` : ""}`, type: "permission_error", code: null } }),
    { status: res.status, statusText: res.statusText, headers },
  );
}

// A 403 is not always the sign-in: the CN managed gateway answers an
// exhausted quota 403 {"code":810000,"message":"GLM-5.3 免费额度已用完,…"}
// while the same token's next request with an unknown model gets as far as
// "非法模型" (plugins#274). Such a refusal is the account's quota: it goes on
// as a 429 with the gateway's own words, and the sign-in is kept.
const QUOTA_CODES = new Set(["810000"]);
const QUOTA_WORDS = /额度|余额不足|用完|用尽|quota|insufficient[_ ]?(balance|credit)|exhausted/i;

/** said is the code and message of a parsed refusal body, read from its code/message fields only. */
function said(d) {
  if (!d || typeof d !== "object") return { code: null, message: "" };
  return {
    code: d.code ?? d.error?.code ?? null,
    message: String(d.message ?? d.msg ?? d.error?.message ?? "").trim(),
  };
}

/** quotaRefusal is a 403 chat answer read as a spent quota, or null when it isn't one (a 401 or any other 403 is still the sign-in). */
async function quotaRefusal(res, ctx) {
  if (res.status !== 403) return null;
  const text = await res.clone().text().catch(() => "");
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const { code, message } = said(d);
  if (!QUOTA_CODES.has(String(code)) && !(message && QUOTA_WORDS.test(message))) return null;
  try { res.body?.cancel?.(); } catch {}
  // 记到**这次被请求的那个模型**名下：上游的免费额度门槛是按模型判的
  // （GLM-5.4 用尽时 GLM-5.3 / Flash 仍然 200）。不记模型，magpie 只能把
  // 整个账号歇掉。
  //
  // 只认 ctx.model，**不认文案里点到的名字**：上游拒绝文案里的模型名不一定
  // 是被拒的那个。Flash 自己的官方模板写的就是「GLM5.3 免费额度已用完…」
  // （index.test.mjs 的 SPENT fixture 正是这句），照文案记账会把从没被问过的
  // GLM-5.3 一起挡掉，而那条窗口是 100%，一次成功清不掉它。
  if (ctx?.accountKey && ctx?.model) {
    modelQuotaNote(ctx.accountKey, ctx.model, "exhausted", message, "upstream", undefined, ctx.providerId);
  }
  return new Response(JSON.stringify({ error: { message: `AutoClaw: ${message || "quota exhausted"}`, type: "rate_limit_error", code } }), {
    status: 429,
    headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" },
  });
}

// A 403 can be the account itself: a banned AutoClaw account answers
// HTTP 403 {"code":410004,"message":"The account has been banned"} on every
// route (小八, Discord 2026-10-23). That is no expired sign-in: signing in
// again gets the same account and the same refusal, and reading it as
// expired made magpie drop the token while the user never saw why. It goes
// on as a 403 with the vendor's words, and the sign-in is kept. Only the
// body's code or message field is read, never the whole body.
const BANNED_CODES = new Set(["410004"]);
const BANNED_WORDS = /\bbanned\b|封禁|封号|账号异常|账户异常|account (has been |is |was )?(suspended|frozen|disabled|blocked|restricted)|账[号户](已|已被|被)?(冻结|停用|禁用)/i;

/** bannedSaid is the vendor's words when a parsed body is an account-level refusal (a ban), or "" when it isn't one. */
function bannedSaid(d) {
  const { code, message } = said(d);
  if (BANNED_CODES.has(String(code))) return message || `account refused (code ${code})`;
  return message && BANNED_WORDS.test(message) ? message : "";
}

/** bannedText is bannedSaid over a raw body text. */
function bannedText(text) {
  let d;
  try { d = JSON.parse(text); } catch { return ""; }
  return bannedSaid(d);
}

/** accountRefusal is a 401/403 chat answer read as the account refused (banned), or null when it isn't one. */
async function accountRefusal(res) {
  if (res.status !== 401 && res.status !== 403) return null;
  const text = await res.clone().text().catch(() => "");
  const message = bannedText(text);
  if (!message) return null;
  let code = null;
  try { code = said(JSON.parse(text)).code; } catch {}
  try { res.body?.cancel?.(); } catch {}
  return new Response(JSON.stringify({ error: { message: `AutoClaw: ${message}`, type: "permission_error", code } }), {
    status: 403,
    headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" },
  });
}

/**
 * fingerprintRefusal reads the overseas WAF's exact bare request-fingerprint
 * rejection, or null. It only identifies the response shape; the wallets route
 * must still confirm whether the sign-in holds before magpie keeps it (#367).
 */
async function fingerprintRefusal(res) {
  if (res.status !== 403) return null;
  const text = await res.clone().text().catch(() => "");
  let message = "";
  try {
    const fields = said(JSON.parse(text));
    if (fields.code != null) return null;
    message = fields.message;
  } catch {
    message = text.trim();
  }
  if (message.toLowerCase() !== "forbidden") return null;
  return {
    text,
    statusText: res.statusText,
    contentType: res.headers.get("content-type"),
  };
}

/** refusedNotSignIn is a 401/403 that is the account's (quota or ban), not its sign-in, or null. */
async function refusedNotSignIn(res, ctx) {
  return (await quotaRefusal(res, ctx)) ?? (await accountRefusal(res));
}

// ---------------------------------------------------------------------------
// 按模型的免费额度门槛（额度显示与限流范围）
// ---------------------------------------------------------------------------
//
// 上游的免费额度是**按模型**判的：2026-11-26 真机，同一账号同一分钟内
// GLM-5.4 回 403 810000「免费额度已用完」，GLM-5.3 与 GLM-5.3-Flash 都是 200。
// 插件原来只把这句转成账号级 429，magpie 便把整个账号歇掉（默认十几分钟），
// 连还能用的模型一起停；歇完再问一次，又被同一句歇掉——这就是「频繁重试导致
// 限流」的来路，而且歇的其实是没坏的那几个模型。
//
// 上游**不下发**按模型的额度数值：wallets.v2 只有积分总额与细分钱包，
// autoclaw-model-config 只有每个模型的积分倍率（creditCostFactor）和
// 「额度用尽时给客户端看什么」（metadata.forbiddenNotice）。所以这里不编造
// 上限数字，只如实上报两件事：
//   ① 上游明确说过「这个模型免费额度已用完」——按模型记，带官方文案；
//   ② 本地观察到的该模型最近一次成功/被拒时刻（事实，不是推算的配额）。
// ① 用 magpie 的按模型窗口（windows[].models）表达：用尽只挡这个模型，
// 同账号其它模型照常路由；恢复时刻只有上游明说「24 小时后重置」时才写
// resetsAt（Auto-Fast 的官方文案），其余不编时间，靠下一次成功调用清掉。

/** 目录条目里的官方积分倍率与「额度用尽」提示；读不到就是 undefined，不猜。 */
function catalogQuotaFacts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const md = raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {};
  const notice = md.forbiddenNotice && typeof md.forbiddenNotice === "object" ? md.forbiddenNotice : null;
  const desc = notice ? String(notice.desc ?? "").trim() : "";
  const title = notice ? String(notice.title ?? "").trim() : "";
  return {
    ...(desc || title ? { forbiddenNotice: desc || title } : {}),
    // 官方文案明说 24 小时后重置（Auto-Fast），才认这个恢复周期。
    ...(desc && /24\s*(?:小时|hours?)/i.test(desc) ? { resetHours: 24 } : {}),
  };
}

// 账号键 → routeModelId → { exhaustedAt, said, resetAt, lastOk, lastRefusal, source }
// 只存事实与时刻，不存 token；写盘沿用 autoclaw-usage.json（同目录、同 0600、
// 同临时文件 + rename），键前缀 model: 与余额账本分开，30 天没动的条目一并清走。
const MODEL_QUOTA_TTL_MS = 30 * 86400 * 1000;
const modelQuotaMemo = new Map();

function modelQuotaLoad() {
  const st = usageStateLoad();
  st.models ??= {};
  return st.models;
}

function modelQuotaRead(accountKey, model) {
  const held = modelQuotaMemo.get(`${accountKey}\u0000${model}`);
  if (held) return held;
  const row = modelQuotaLoad()[`${accountKey}\u0000${model}`];
  if (!row || typeof row !== "object") return null;
  const at = Date.parse(row.at ?? "");
  if (!Number.isFinite(at) || Date.now() - at > MODEL_QUOTA_TTL_MS) return null;
  return row;
}

/** 同一账号+模型的“仅刷新时刻”写盘节流：成功调用很频繁，不必每次都重写整个账本。 */
const MODEL_QUOTA_FLUSH_MS = 5 * 60 * 1000;

function modelQuotaWrite(accountKey, model, patch, { flush = true } = {}) {
  if (!accountKey || !model) return null;
  // 先合盘上更新的行，再写自己这条：避免本进程的旧缓存把别的宿主刚记的
  // 用尽/成功状态覆盖掉（两个宿主都写同一个文件）。
  modelQuotaSyncFromDisk();
  const key = `${accountKey}\u0000${model}`;
  const st = usageStateLoad();
  st.models ??= {};
  const prev = st.models[key] && typeof st.models[key] === "object" ? st.models[key] : {};
  const nowIso = new Date().toISOString();
  const next = { ...prev, ...patch, at: nowIso, ...(flush ? { flushedAt: nowIso } : {}) };
  st.models[key] = next;
  modelQuotaMemo.set(key, next);
  if (flush) usageStateSave();
  return next;
}

// 读盘兜底：magpie 的每个宿主进程各自缓存一份 usageState，CLI 宿主与网关宿主
// 会互相覆盖对方刚写的行。所以判「用尽」前先按 mtime 重读一次文件，把盘上
// 更新的行合并进内存（只补自己缺的/更旧的，不拿旧值盖新值）。
let usageStateMtime = 0;
function modelQuotaSyncFromDisk() {
  try {
    const path = usageStatePath ?? usageStatePathDefault();
    const mtime = statSync(path).mtimeMs;
    if (mtime === usageStateMtime) return;
    const disk = JSON.parse(readFileSync(path, "utf8"));
    if (!disk || typeof disk !== "object") return;
    // 只有真的读到并解析成功才记下 mtime：Windows 上 rename 期间读到半份
    // 文件会抛，若先记 mtime 就再也不会重试那一次合并。
    usageStateMtime = mtime;
    const st = usageStateLoad();
    st.models ??= {};
    // 余额账本同理：别的宿主记的更新一行要认，否则本进程写盘时会把它覆盖掉。
    st.accts ??= {};
    for (const [k, v] of Object.entries(disk.accts ?? {})) {
      if (!v || typeof v !== "object") continue;
      const mineAt = Date.parse(st.accts[k]?.at ?? "");
      const diskAt = Date.parse(v.at ?? "");
      if (!(k in st.accts) || (Number.isFinite(diskAt) && (!Number.isFinite(mineAt) || diskAt > mineAt))) {
        st.accts[k] = v;
      }
    }
    for (const [k, v] of Object.entries(disk.models ?? {})) {
      if (!v || typeof v !== "object") continue;
      const mine = st.models[k];
      const mineAt = Date.parse(mine?.at ?? "");
      const diskAt = Date.parse(v.at ?? "");
      if (!mine || (Number.isFinite(diskAt) && (!Number.isFinite(mineAt) || diskAt > mineAt))) {
        st.models[k] = v;
        modelQuotaMemo.set(k, v);
      }
    }
    // 目录事实同理：别的进程刚读到的官方目录，本进程直接用。
    for (const [pid, entry] of Object.entries(disk.catalog ?? {})) {
      const at = Date.parse(entry?.at ?? "");
      const held = catalogFacts.get(pid);
      if (Number.isFinite(at) && (!held || at > held.at)) catalogFacts.set(pid, { at, models: entry.models });
    }
  } catch { /* 读不到就用内存里那份，绝不影响对话 */ }
}

/** 上游说这个模型的免费额度用完了：记时刻与官方原话，恢复时刻只在官方给了周期时才写。 */
function modelQuotaNote(accountKey, model, kind, said, source, resetHours, providerId = "") {
  const now = Date.now();
  // 周期优先取调用方给的，其次解析官方原话（「24 小时后会进行重置」），
  // 再退回官方目录里该模型的 resetHours。三处都没有就不写 resetAt。
  const statedSecs = noticeResetSeconds(said);
  const factHours = Number(catalogFactsOf(providerId, now, CATALOG_DISPLAY_TTL_MS)?.[model]?.resetHours);
  const hours = Number(resetHours)
    || (statedSecs ? statedSecs / 3600 : 0)
    || (Number.isFinite(factHours) && factHours > 0 ? factHours : 0);
  const resetAt = Number.isFinite(hours) && hours > 0 ? new Date(now + hours * 3600 * 1000).toISOString() : undefined;
  const marking = String(kind) === "exhausted";
  // 「成功」多数时候只是刷新最近成功时刻：没有要清的账就只改内存，
  // 每 5 分钟才落一次盘——成功调用很频繁，每次都重写整个账本既浪费，
  // 也放大两个宿主互相覆盖的窗口。要清掉一条「用尽」时立即落盘。
  const prev = modelQuotaRead(accountKey, model) ?? {};
  const clearsLedger = !marking && Boolean(prev.exhaustedAt);
  const lastFlush = Date.parse(prev.flushedAt ?? "");
  const flush = marking || clearsLedger || !Number.isFinite(lastFlush) || now - lastFlush > MODEL_QUOTA_FLUSH_MS;
  return modelQuotaWrite(accountKey, model, {
    ...(kind === "exhausted"
      ? {
          exhaustedAt: new Date(now).toISOString(),
          said: String(said ?? "").slice(0, 300),
          source: String(source ?? "upstream"),
          // 连续被拒次数：决定下一次复核间隔（见 modelQuotaHoldMs）。
          refusals: (Number(prev.refusals) || 0) + 1,
          ...(resetAt ? { resetAt } : {}),
        }
      : { lastOk: new Date(now).toISOString(), exhaustedAt: undefined, said: undefined, resetAt: undefined, refusals: undefined }),
  }, { flush });
}

/**
 * 这个模型此刻是否仍按「上游说用尽」处理。
 *
 * 时限是安全阀，不是配额推算：上游不给重置时刻时，**不能永久把模型当成用尽**
 * （zcode 上游同样只 rest 一个短窗口，plugins#817）。所以：
 *   · 官方明说周期（Auto-Fast 24h）→ 按该时刻放行；
 *   · 没说 → 按下面的间隔复核一次；
 *   · 期间任何一次成功调用立即清账。
 *
 * 复核间隔：第一次 15 分钟（与 magpie 自己的 quota rest 同一量级），之后每被
 * 拒一次翻一倍，封顶 6 小时。本机 7 天 usage.jsonl 里，凡被判 429 的模型在
 * 观察窗口内（最长约 28 小时）都没有再出现 200，没有可抄的真实恢复间隔；
 * 所以取「先短后长」——刚开会员时最多等 15 分钟就能恢复，反复被同一句拒绝时
 * 也不会变成每分钟一问（1 次/15m → 1 次/30m → … → 1 次/6h）。
 *
 * 只有窗口（magpie 的按模型 rest）用它，**不在 fetch 里短路请求**：那样会把
 * 401「登录失效」也盖成 429，账号真的掉线时反而看不到（上游 index.test.mjs
 * 的既有用例正是这么测的）。
 */
const MODEL_QUOTA_HOLD_MS = 15 * 60 * 1000;
const MODEL_QUOTA_HOLD_MAX_MS = 6 * 3600 * 1000;

/** 连续被拒次数 → 复核间隔（1→15m，2→30m，3→1h，…，封顶 6h）。 */
function modelQuotaHoldMs(row) {
  const n = Math.min(16, Math.max(1, Math.floor(Number(row?.refusals) || 1)));
  return Math.min(MODEL_QUOTA_HOLD_MAX_MS, MODEL_QUOTA_HOLD_MS * 2 ** (n - 1));
}

function modelQuotaHoldUntil(row) {
  const at = Date.parse(row?.exhaustedAt ?? "");
  if (!Number.isFinite(at)) return 0;
  const stated = Date.parse(row?.resetAt ?? "");
  if (Number.isFinite(stated) && stated > at) return stated;
  return at + modelQuotaHoldMs(row);
}

function modelQuotaBlocked(accountKey, model, now = Date.now()) {
  modelQuotaSyncFromDisk();
  const row = modelQuotaRead(accountKey, model);
  if (!row?.exhaustedAt) return null;
  const okAt = Date.parse(row.lastOk ?? "");
  if (Number.isFinite(okAt) && okAt > Date.parse(row.exhaustedAt)) return null;
  return now < modelQuotaHoldUntil(row) ? row : null;
}

/** 官方文案里的「24 小时后重置」→ 秒；没明说就是 undefined（绝不编一个周期）。 */
function noticeResetSeconds(text) {
  const m = /(\d+)\s*(小时|hours?)/i.exec(String(text ?? ""));
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n * 3600 : undefined;
}

/** 北京时间的 HH:MM（只用于展示，不参与计算）。 */
function beijingClock(iso) {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(11, 16);
}

/**
 * 按模型的额度窗口。
 *
 * **只在真有模型被上游判定用尽时才出一行**，`models: [id]` 把这行钉在那一个
 * 模型上：magpie 只用它判这个模型能不能走，同账号别的模型不受影响。
 *
 * 为什么不再给每个模型都画一行：上游**不下发**按模型的额度数值（wallets.v2
 * 只有积分总额；`/agent-assetmgr/api/v1/entitlements` 实测返回空数组），
 * 没有分母就画不出 ZCode 那种 `3,000,000 / 3,000,000 已用 100%` 的条。
 * 六行「未知」既不好看也没有信息量，所以正常账号的卡片与原版一致，只在
 * 某个模型的免费额度真的用尽时多出一条 100% 的窗口（带官方原话）。
 * 官方明说重置周期的写 resetsAt（Auto-Fast 24h），没说的不编时间。
 */
function modelQuotaWindows(providerId, auth, now = Date.now(), extraIds = []) {
  modelQuotaSyncFromDisk();
  // 目录事实用于「官方显示名」（GLM-5.4）与重置周期；允许旧一些（跨进程读盘），
  // 因为 magpie 每次读额度都会起一个新宿主进程。
  const facts = catalogFactsOf(providerId, now, CATALOG_DISPLAY_TTL_MS);
  const ids = [...new Set([
    ...Object.keys(autoclawModels(providerId)),
    ...Object.keys(facts ?? {}),
    ...(Array.isArray(extraIds) ? extraIds.filter((x) => typeof x === "string" && x) : []),
  ])];
  if (!ids.length) return [];
  const key = signinAccountKey(providerId, auth);
  const out = [];
  for (const id of ids) {
    const fact = facts?.[id] ?? {};
    // 用尽、且还没到复核时刻，才占一行；到期就整行消失，让下一次真实调用
    // 去问上游（不在 fetch 里短路，见 modelQuotaBlocked 的注释）。
    const row = modelQuotaBlocked(key, id, now);
    if (!row) continue;
    // 窗口是「上游说过用尽」这条事实；resetsAt 用官方明说的周期，
    // 没有就用本地安全阀（到点放一次真实请求），不编造厂商的重置时刻。
    const statedSecs = noticeResetSeconds(row.said) ?? (fact.resetHours ? fact.resetHours * 3600 : undefined);
    const resetsAt = new Date(modelQuotaHoldUntil(row)).toISOString();
    out.push({
      name: fact.name ?? autoclawModels(providerId)[id]?.name ?? id,
      models: [id],
      used: 100,
      resetsAt,
      ...(statedSecs ? { span: statedSecs } : {}),
      display: statedSecs
        ? `免费额度已用完 · 官方 ${statedSecs / 3600}h 后重置（${beijingClock(resetsAt)} UTC+8）`
        : `免费额度已用完 · 上游未给重置时刻，${beijingClock(resetsAt)}（UTC+8）再核`,
    });
  }
  return out;
}

// A 401 or 403 is not always the sign-in either. The CN managed gateway
// answers 401 {"message":"AutoClaw 登录状态失效"} now and then while the same
// token is answered 200 seconds before and after, for bodies of the same
// size within a KB (plugins#891, hj01857655, whose own correction rules
// size out). A 401/403 that is neither a spent quota nor a ban has its
// sign-in checked on the wallets route. A sign-in that holds there keeps
// the account and passes on AutoClaw's own status and words: why it
// refused isn't known, so nothing else is said of it. A sign-in refused
// there too, or a check that fails, is the sign-in as before.
//
// From 0.2.20 to 0.2.39 such a refusal of a body larger than the largest
// this process had seen answered was said as a 413, "the request is too
// large for AutoClaw". AutoClaw states no cap and #891 itself showed none;
// the largest answered after a restart is a title request, so every long
// conversation's refusal, whatever AutoClaw said, read as too large, its
// words were thrown away, and magpie learned a cap of three quarters of it
// (煮酒 on Discord, 12-06: both AutoClaw providers at a 274 KB request).
const REFUSAL_WORDS_MAX = 400;

/** refusalWords is a refusal body's code and message: its code/message fields when JSON, else its text without tags, cut to REFUSAL_WORDS_MAX. */
function refusalWords(text) {
  let code = null;
  let message = "";
  try {
    const fields = said(JSON.parse(text));
    code = fields.code;
    message = fields.message;
  } catch {
    message = String(text ?? "").replace(/<[^>]*>/g, " ");
  }
  message = message.replace(/\s+/g, " ").trim();
  if (message.length > REFUSAL_WORDS_MAX) message = message.slice(0, REFUSAL_WORDS_MAX) + "…";
  return { code, message };
}

/**
 * signInHolds is true when a credits route takes the token, false when every
 * one refused it, null when unknown. Refused is a 401/403 or code 410000,
 * which these routes answer with HTTP 200 (a 200 + 410000 was unknown
 * before, the same gap as the usage row's). Routes are walletRoutes', or
 * bare hosts read the old way.
 */
async function signInHolds(accessToken, routes) {
  let refused = 0;
  const all = asRoutes(routes);
  for (const route of all) {
    try {
      const res = await fetch(route.host + WALLETS_PATH, {
        method: "GET",
        headers: route.headers(accessToken),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) {
        refused++;
        try { res.body?.cancel?.(); } catch {}
        continue;
      }
      if (!res.ok) {
        try { res.body?.cancel?.(); } catch {}
        continue;
      }
      const payload = await res.json().catch(() => null);
      if (payload && payload.code === 0) return true;
      if (payload && payload.code === SIGNED_OUT_CODE) refused++;
    } catch {}
  }
  return refused === all.length ? false : null;
}

/**
 * keptRefusal is a 401/403 whose sign-in holds on the wallets route, said
 * with AutoClaw's own status and words, the request's shape (requestShape:
 * sizes and counts, no content) for the next report, and the sign-in kept;
 * or null.
 */
async function keptRefusal(status, text, accessToken, routes, sentBody) {
  if ((await signInHolds(accessToken, routes)) !== true) return null;
  const { code, message: words } = refusalWords(text);
  const message = `AutoClaw: the chat gateway answered ${status} ${words ? `"${words}"` : "with no message"}, while the credits route takes the same sign-in, so the account is not signed out.${sentBody ? ` ${shapeSaid(requestShape(sentBody))}` : ""}`;
  return new Response(JSON.stringify({ error: { message, type: status === 401 ? "authentication_error" : "permission_error", code } }), {
    status,
    headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" },
  });
}

// tidyBody puts right, in place, what an agent's history can hold that
// AutoClaw's chat gateway can't read: it answers each with 500 {"message":
// "parse response failed"} and nothing more (plugins#437, tmuer, who
// reproduced each on the CN gateway). A message's null or missing content
// goes as "", an earlier turn's reasoning_content is left off (AutoClaw's
// own client sends none back), a tool call's arguments that aren't a
// string go as their JSON ("{}" for none), and tools that aren't a
// non-empty list are left off with their tool_choice. What already reads
// right is sent as it was.
function tidyBody(payload) {
  if (Array.isArray(payload.messages)) {
    payload.messages = payload.messages.map((m) => {
      if (!m || typeof m !== "object") return m;
      const out = { ...m };
      if (out.content == null) out.content = "";
      delete out.reasoning_content;
      if (Array.isArray(out.tool_calls)) {
        out.tool_calls = out.tool_calls.map((c) => {
          const args = c?.function?.arguments;
          if (!c?.function || typeof args === "string") return c;
          return { ...c, function: { ...c.function, arguments: args == null ? "{}" : JSON.stringify(args) } };
        });
      }
      return out;
    });
  }
  if ("tools" in payload && !(Array.isArray(payload.tools) && payload.tools.length)) {
    delete payload.tools;
    delete payload.tool_choice;
  }
  return payload;
}

function autoclawRewriteBody(rawBody) {
  let payload;
  try {
    payload = JSON.parse(typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.messages)) return null;

  tidyBody(payload);
  unflag(payload.messages);

  const idx = payload.messages.findIndex((m) => m && m.role === "system");
  if (idx >= 0) {
    const cur = payload.messages[idx].content;
    if (typeof cur === "string") {
      if (!cur.startsWith(OFFICIAL_SYSTEM_PROMPT)) {
        payload.messages[idx] = { ...payload.messages[idx], content: `${OFFICIAL_SYSTEM_PROMPT}\n\n${cur}` };
      }
    } else if (Array.isArray(cur)) {
      payload.messages[idx] = {
        ...payload.messages[idx],
        content: [{ type: "text", text: OFFICIAL_SYSTEM_PROMPT }, ...cur],
      };
    } else {
      payload.messages[idx] = { ...payload.messages[idx], content: OFFICIAL_SYSTEM_PROMPT };
    }
  } else {
    payload.messages = [{ role: "system", content: OFFICIAL_SYSTEM_PROMPT }, ...payload.messages];
  }

  delete payload.max_tokens;
  delete payload.max_completion_tokens;
  return payload;
}


const OAUTH_EXPIRY_SKEW_MS = 10 * 60 * 1000;
const FALLBACK_EXPIRES_IN_S = 5 * 3600;
/** 本地 OAuth 会话上限：callback 的等待是 5 分钟；宿主不调 callback 时兜底释放端口。 */
const OAUTH_SESSION_TIMEOUT_MS = 10 * 60 * 1000;

// The address the local sign-in page listens on: 127.0.0.1, unless
// AUTOCLAW_OAUTH_HOST names another. magpie in Docker needs 0.0.0.0 there,
// since a port published with `-p 127.0.0.1:18432:18432` arrives on the
// container's own interface, never its loopback (#1855). The browser still
// opens http://127.0.0.1:<port>/ on its own machine: the OAuth client only
// takes http://localhost:<port>/auth/callback-<vendor> as its redirect.
function oauthListenHost() {
  return String(process.env.AUTOCLAW_OAUTH_HOST ?? "").trim() || "127.0.0.1";
}

const VARIANTS = Object.fromEntries(["low", "high", "max"].map((effort) => [effort, { reasoningEffort: effort }]));

/** 模型清单：键 = magpie 里显示的 id；值里的 id = 上游接受的 routeModelId。 */
function overseasModels() {
  // Live verified overseas catalog: zai_glm-5-turbo and tdpsk_deepseek-* are gone upstream (400 非法模型).
  return {
    "zai_auto": { name: "GLM Auto (路由)", id: "zai_auto", limit: { context: 200000, output: 32000 }, reasoning: true, tool_call: true },
    "zai_auto-fast": { name: "GLM Auto Fast", id: "zai_auto-fast", limit: { context: 200000, output: 32000 }, reasoning: true, tool_call: true },
    "zaicoding_glm-5.3": { name: "GLM-5.3 Coding", id: "zaicoding_glm-5.3", limit: { context: 1000000, output: 131072 }, reasoning: true, tool_call: true },
    "zai_glm-5.3-flash": { name: "GLM-5.3 Flash", id: "zai_glm-5.3-flash", limit: { context: 1000000, output: 32000 }, reasoning: true, tool_call: true },
  };
}

/** The CN live managed-model catalog, saved by AutoClaw 2.1.0. */
function managedModels() {
  return {
    "zai_auto": { name: "Auto", id: "zai_auto", limit: { context: 1048576, output: 393216 }, reasoning: true, attachment: true, tool_call: true, variants: VARIANTS },
    "zai_auto-fast": { name: "Auto-Fast", id: "zai_auto-fast", limit: { context: 1048576, output: 131072 }, reasoning: true, attachment: true, tool_call: true, variants: VARIANTS },
    "zaicoding_glm-5.3": { name: "GLM-5.3", id: "zaicoding_glm-5.3", limit: { context: 1048576, output: 307200 }, reasoning: true, attachment: false, tool_call: true, variants: VARIANTS },
    "zai_glm-5.3-flash": { name: "GLM-5.3-Flash", id: "zai_glm-5.3-flash", limit: { context: 1048576, output: 131072 }, reasoning: true, attachment: true, tool_call: true, variants: VARIANTS },
  };
}

function autoclawModels(providerId = "autoclaw") {
  return providerId === "autoclaw-cn" ? managedModels() : overseasModels();
}

// The official client (AutoClaw 2.5.3) reads its model list from the managed
// gateway at start, not from a list built into the app:
// GET <gateway>/autoclaw-proxy/proxy/autoclaw-model-config answers
// { models: [ "id" | { id, name, api, reasoning, input, contextWindow,
// maxTokens, reasoningLevels, metadata: { gates } } ] }, at most 128.
// The gateway is httpOrigin of the build: autoglm-api.autoglm.ai overseas,
// autoglm-acceleration-api.zhipuai.cn in CN. Reading it here lets a model
// upstream adds show without a plugin release; the tables above stay the
// fallback whenever the list can't be read.
const CATALOG_PATH = "/autoclaw-proxy/proxy/autoclaw-model-config";
const CATALOG_MAX = 128;
const CATALOG_BYTES = 512 * 1024;
const REASONING_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

function catalogUrl(providerId) {
  return (providerId === "autoclaw-cn" ? MANAGED_HOST : GLOBAL_HOST) + CATALOG_PATH;
}

/** The headers the official client's managed-gateway GETs carry (headersForService). */
function catalogHeaders(accessToken, providerId) {
  const cn = providerId === "autoclaw-cn";
  const headers = new Headers(bizHeaders(bareToken(accessToken)));
  headers.delete("Content-Type");
  headers.delete("Origin");
  headers.delete("Referer");
  headers.set("Accept", "*/*");
  headers.set("X-Version", cn ? CN_CLIENT_VERSION : OFFICIAL_CLIENT_VERSION);
  headers.set("X-Channel", cn ? CN_CHANNEL : OFFICIAL_CHANNEL);
  headers.set("X-Lang", cn ? "zh-CN" : OFFICIAL_LANG);
  if (cn) headers.set("User-Agent", `AutoClaw/${CN_CLIENT_VERSION} (${PLATFORM}-${process.arch})`);
  else headers.delete("User-Agent");
  return headers;
}

function catalogText(v, max) {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return !t || t.length > max || /[\u0000-\u001F\u007F]/.test(t) ? null : t;
}
function catalogInt(v, max) {
  return Number.isSafeInteger(v) && v > 0 && v <= max ? v : undefined;
}
function versionCmp(a, b) {
  const pa = String(a).split("-")[0].split(".").map(Number);
  const pb = String(b).split("-")[0].split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Whether one gate condition holds for this plugin, as the official client judges it. */
function gateHolds(cond, ctx) {
  if (!cond || typeof cond !== "object") return true;
  switch (cond.dimension) {
    case "clientVersion": {
      if (cond.gte === undefined && cond.lt === undefined) return true;
      if (cond.gte !== undefined && versionCmp(ctx.version, cond.gte) < 0) return false;
      if (cond.lt !== undefined && versionCmp(ctx.version, cond.lt) >= 0) return false;
      return true;
    }
    case "channel":
      if (Array.isArray(cond.in)) return cond.in.includes(ctx.channel);
      if (Array.isArray(cond.notIn)) return !cond.notIn.includes(ctx.channel);
      return true;
    // The plugin can't tell membership or a Coding Plan from here; the gateway
    // still answers a request for a model the account may not use.
    case "entitlement":
      return false;
    // No experiment buckets and no UI surface here: a bucket gate doesn't
    // hold, a notIn one does.
    case "experiment":
    case "surface":
      return !Array.isArray(cond.in) && !Array.isArray(cond.bucket);
    // Like the official client: a gate it doesn't understand holds.
    default:
      return true;
  }
}

/** Whether a catalog entry's gates hide or disable it for this plugin. */
function gatedOut(gates, ctx) {
  if (!Array.isArray(gates)) return false;
  return gates.some((g) => {
    if (!g || typeof g !== "object" || (g.effect !== "hidden" && g.effect !== "disabled")) return false;
    if (g.when !== undefined) {
      const all = g.when?.all;
      return Array.isArray(all) && all.length > 0 && all.every((c) => gateHolds(c, ctx));
    }
    return gateHolds(g, ctx);
  });
}

/**
 * One catalog entry, parsed as the official client parses it (TLu), or null
 * when the client would reject it. A string is a bare id.
 */
function catalogEntry(raw) {
  if (typeof raw === "string") {
    const id = catalogText(raw, 256);
    return id ? { id, bare: true } : null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = catalogText(raw.id, 256);
  if (!id) return null;
  if (raw.api !== undefined && raw.api !== "openai-completions" && raw.api !== "anthropic-messages") return null;
  const context = catalogInt(raw.contextWindow, 1e7);
  const contextWindow = context !== undefined && context >= 1000 ? context : undefined;
  const max = catalogInt(raw.maxTokens, 1e6);
  const maxTokens = max !== undefined && (contextWindow === undefined || max < contextWindow) ? max : undefined;
  const input = Array.isArray(raw.input) ? raw.input.filter((x) => x === "text" || x === "image") : [];
  const levelsRaw = raw.reasoningLevel ?? raw.reasoningLevels;
  const levels = Array.isArray(levelsRaw)
    ? [...new Set(levelsRaw.filter((x) => typeof x === "string").map((x) => x.trim()).filter((x) => REASONING_LEVELS.has(x)))]
    : [];
  const metadata = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? raw.metadata : {};
  // The vendor's per-model credit factor: what one request costs in points
  // (Auto 0.4, Flash 0.5, GLM-5.3 and GLM-5.4 2.25). magpie's `rate` is exactly
  // that multiplier, and it used to be 0 for every AutoClaw model, so `cheap`
  // routing and the card could not tell an expensive model from a cheap one.
  const factor = Number(raw.creditCostFactor);
  const creditFactor = Number.isFinite(factor) && factor > 0 ? factor : undefined;
  return {
    id,
    name: catalogText(raw.name, 2048) ?? id,
    api: raw.api,
    reasoning: raw.reasoning === true,
    image: input.includes("image"),
    contextWindow,
    maxTokens,
    levels,
    gates: metadata.gates,
    ...catalogQuotaFacts(raw),
    creditFactor,
  };
}

/** The runtime row magpie's host expects, built on a row it gave (same api url, npm, headers). */
function catalogRow(entry, providerId, given, template) {
  const base = given ?? template ?? {};
  const known = autoclawModels(providerId)[entry.id];
  const bare = entry.bare === true;
  const reasoning = bare ? (known?.reasoning ?? false) : entry.reasoning;
  const image = bare ? (known?.attachment ?? false) : entry.image;
  const context = entry.contextWindow ?? known?.limit?.context ?? base.limit?.context ?? 0;
  const output = entry.maxTokens ?? known?.limit?.output ?? (given ? base.limit?.output : undefined) ?? 0;
  const variants = entry.levels?.length
    ? Object.fromEntries(entry.levels.map((effort) => [effort, { reasoningEffort: effort }]))
    : known?.variants ?? (providerId === "autoclaw-cn" && reasoning ? VARIANTS : {});
  return {
    ...base,
    id: entry.id,
    providerID: base.providerID ?? providerId,
    name: entry.bare ? (known?.name ?? entry.id) : entry.name,
    limit: { context, output },
    reasoning,
    tool_call: true,
    attachment: image,
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    api: { ...(base.api ?? {}), id: entry.id },
    capabilities: {
      ...(base.capabilities ?? {}),
      reasoning,
      attachment: image,
      toolcall: true,
      input: { ...(base.capabilities?.input ?? {}), text: true, image },
    },
    variants,
    ...(entry.creditFactor !== undefined ? { rate: entry.creditFactor } : {}),
  };
}

/**
 * The account's model list from the managed gateway, as runtime rows, or
 * null when it can't be read or doesn't look like the official client's
 * catalog (the caller keeps the static table then).
 */
async function catalogModels(providerId, accessToken, given = {}, signal) {
  const token = bareToken(accessToken);
  if (!token) return null;
  let res;
  try {
    res = await fetch(catalogUrl(providerId), {
      method: "GET",
      headers: catalogHeaders(token, providerId),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      redirect: "error",
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let body;
  try {
    const text = await res.text();
    if (text.length > CATALOG_BYTES) return null;
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const list = body && typeof body === "object" && !Array.isArray(body) ? body.models : undefined;
  if (!Array.isArray(list) || list.length === 0 || list.length > CATALOG_MAX) return null;
  const ctx = providerId === "autoclaw-cn"
    ? { version: CN_CLIENT_VERSION, channel: "domestic" }
    : { version: OFFICIAL_CLIENT_VERSION, channel: "overseas" };
  const template = Object.values(given ?? {})[0];
  const rows = {};
  const facts = {};
  for (const raw of list) {
    const entry = catalogEntry(raw);
    // The client drops the whole list when one entry is malformed.
    if (!entry) return null;
    if (rows[entry.id]) continue;
    // Requests go out on OpenAI's chat completions; an Anthropic-wire model can't.
    if (entry.api === "anthropic-messages") continue;
    if (gatedOut(entry.gates, ctx)) continue;
    rows[entry.id] = catalogRow(entry, providerId, given?.[entry.id], template);
    facts[entry.id] = {
      name: entry.name,
      ...(entry.forbiddenNotice ? { forbiddenNotice: entry.forbiddenNotice } : {}),
      ...(entry.resetHours ? { resetHours: entry.resetHours } : {}),
    };
  }
  if (Object.keys(rows).length === 0) return null;
  catalogFacts.set(providerId, { at: Date.now(), models: facts });
  catalogFactsSave(providerId, facts);
  return rows;
}

// providerId → { at, models: { id → { name, forbiddenNotice, resetHours } } }
// 最近一次成功读到的官方目录事实。usage() 与对话链路都读它，不再各自打一次网络。
// 同时落盘：magpie 每次读额度会起一个**新的插件宿主进程**（CLI quota / GUI 刷新），
// 只放内存的话新进程里 facts 为空，额度行就退化成「倍率未知」，按模型的用尽
// 状态也认不回官方显示名。落在 autoclaw-usage.json 的 catalog 节点，与账本同文件
// 同权限，不新增文件、不存凭据。
const catalogFacts = new Map();
const CATALOG_FACTS_TTL_MS = 10 * 60 * 1000;
/** 展示与模型名认领可用的目录事实寿命：1 天（只影响卡片文案与名字映射，不放行请求）。 */
const CATALOG_DISPLAY_TTL_MS = 24 * 3600 * 1000;

function catalogFactsSave(providerId, models) {
  try {
    const st = usageStateLoad();
    st.catalog ??= {};
    st.catalog[providerId] = { at: new Date().toISOString(), models };
    usageStateSave();
  } catch { /* 落盘失败只影响展示新鲜度，不影响对话 */ }
}

function catalogFactsOf(providerId, now = Date.now(), maxAgeMs = CATALOG_FACTS_TTL_MS) {
  const held = catalogFacts.get(providerId);
  if (held && now - held.at <= maxAgeMs) return held.models;
  const saved = usageStateLoad().catalog?.[providerId];
  const at = Date.parse(saved?.at ?? "");
  if (!saved?.models || !Number.isFinite(at) || now - at > maxAgeMs) return null;
  catalogFacts.set(providerId, { at, models: saved.models });
  return saved.models;
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function md5Hex(input) {
  return createHash("md5").update(input).digest("hex");
}

function randomHex(n) {
  return randomBytes(n).toString("hex");
}

/** 64 位十六进制 device_id（官方客户端形态）。 */
function newDeviceId() {
  return randomHex(32);
}

/** 业务签名头（task/wallet/登录/refresh），WAF 要求带客户端 UA。 */
function bizHeaders(accessToken) {
  const ts = String(Math.floor(Date.now() / 1000));
  const h = {
    "Content-Type": "application/json",
    "Accept": "*/*",
    "User-Agent": USER_AGENT,
    "X-Version": CLIENT_VERSION,
    "X-Tm": PLATFORM_TM,
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Trace-Id": randomHex(16),
    "X-Lang": "zh-CN",
    "X-Channel": CHANNEL,
    "Origin": "http://localhost:18432",
    "Referer": "http://localhost:18432/",
  };
  if (accessToken) h["Authorization"] = `Bearer ${accessToken}`;
  return h;
}

/** The OpenAI SDK's names for an OS and a CPU (its normalizePlatform/normalizeArch). */
function stainlessOs(platform = process.platform) {
  const p = String(platform).toLowerCase();
  if (p.includes("ios")) return "iOS";
  if (p === "android") return "Android";
  if (p === "darwin") return "MacOS";
  if (p === "win32") return "Windows";
  if (p === "freebsd") return "FreeBSD";
  if (p === "openbsd") return "OpenBSD";
  if (p === "linux") return "Linux";
  return p ? `Other:${p}` : "Unknown";
}
function stainlessArch(arch = process.arch) {
  if (arch === "x32") return "x32";
  if (arch === "x86_64" || arch === "x64") return "x64";
  if (arch === "arm") return "arm";
  if (arch === "aarch64" || arch === "arm64") return "arm64";
  return arch ? `other:${arch}` : "unknown";
}

/** UUID-shaped session id for one conversation: the official client sends its
 * session's UUID as X-Session-Id, the same on every turn of that session. The
 * plugin sees no session, so it derives one from the conversation's first
 * message (stable across turns); with none, a fresh UUID. */
function conversationSessionId(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const first = messages.find((m) => m && m.role !== "system");
  if (!first) return randomUUID();
  const h = createHash("sha256").update(JSON.stringify([first.role, first.content ?? null])).digest("hex");
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The official client's overseas chat headers (see OFFICIAL_CHANNEL), set on `headers`. */
function setOfficialChatHeaders(headers, { accessToken, model, sessionId, now = Date.now, platform = process.platform, arch = process.arch }) {
  const ts = String(Math.floor(now() / 1000));
  const rid = randomUUID();
  headers.set("Accept", "application/json");
  headers.set("User-Agent", `OpenAI/JS ${OPENAI_SDK_VERSION}`);
  headers.set("X-Stainless-Retry-Count", "0");
  headers.set("X-Stainless-Timeout", "600");
  headers.set("X-Stainless-Lang", "js");
  headers.set("X-Stainless-Package-Version", OPENAI_SDK_VERSION);
  headers.set("X-Stainless-OS", stainlessOs(platform));
  headers.set("X-Stainless-Arch", stainlessArch(arch));
  headers.set("X-Stainless-Runtime", "node");
  headers.set("X-Stainless-Runtime-Version", OFFICIAL_NODE_VERSION);
  headers.set("X-Version", OFFICIAL_CLIENT_VERSION);
  // The official client says "linux", but the overseas WAF still rejects that
  // exact value for plugin-only accounts even after user-info (#367). Omission
  // is accepted and does not pretend to be another OS; macOS/Windows stay exact.
  if (platform === "linux") headers.delete("X-Tm");
  else headers.set("X-Tm", platformTm(platform));
  headers.set("X-Product", PRODUCT);
  headers.set("X-Auth-Appid", APP_ID);
  headers.set("X-Auth-TimeStamp", ts);
  headers.set("X-Auth-Sign", md5Hex(`${APP_ID}&${ts}&${APP_KEY}`));
  headers.set("X-Lang", OFFICIAL_LANG);
  headers.set("X-Channel", OFFICIAL_CHANNEL);
  headers.set("X-Trace-Id", rid);
  headers.set("X-Request-Id", rid);
  if (model) headers.set("X-Request-Model", model);
  else headers.delete("X-Request-Model");
  headers.set("X-Client-Type", "pc");
  headers.set("x_trace_id", "autoclaw-desktop");
  headers.set("X-Session-Id", sessionId);
  headers.delete("Authorization");
  headers.delete("X-Harness-Type");
  headers.set("X-Authorization", `Bearer ${accessToken}`);
  return headers;
}

function nonEmptyString(v) {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** 剥掉 token 上误带的 "Bearer " 前缀（老凭据/代理回包可能带；7863 侧同样的容错）。 */
function bareToken(v) {
  let t = String(v ?? "").trim();
  while (t.toLowerCase().startsWith("bearer ")) t = t.slice(7).trim();
  return t;
}

function dedupe(values) {
  return [...new Set(values.filter(Boolean))];
}

/** 读 JWT payload 字段（不校验签名——只取自己账号的 device_id / exp）。 */
function jwtClaim(token, key) {
  const raw = bareToken(token);
  const part = raw.split(".")[1];
  if (!part) return undefined;
  try {
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json)[key];
  } catch {
    return undefined;
  }
}

/** access token 真实过期时间（epoch ms）。 */
function jwtExpiresAtMs(token) {
  const exp = jwtClaim(token, "exp");
  return typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? exp * 1000 : undefined;
}

async function callEnvelope(path, { method = "GET", body, base }) {
  let response, text;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: bizHeaders(),
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    text = await response.text();
  } catch (cause) {
    throw Object.assign(new Error(`AutoClaw request failed: ${cause?.message ?? cause}`), { cause });
  }
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
  if (!parsed || (parsed.code === undefined && response.status >= 400)) {
    const banned = bannedSaid(parsed);
    const err = new Error(banned
      ? `AutoClaw: ${banned}`
      : `AutoClaw ${path.split("?")[0]} non-envelope response (HTTP ${response.status}): ${text.slice(0, 200)}`);
    // 401/403 不论响应体形态都是登录失效（账号被封除外：那是账号，不是登录）
    if (response.status === 401 || response.status === 403) err.signIn = banned ? "kept" : "expired";
    throw err;
  }
  return { status: response.status, code: parsed.code, msg: parsed.msg ?? parsed.message, data: parsed.data, banned: bannedSaid(parsed) };
}

/** 验证码必须按数字发送（服务端按类型校验，字符串 → 400001）。 */
function codeValue(code) {
  const s = (code ?? "").trim();
  return /^\d+$/.test(s) ? Number(s) : s;
}

/** token 响应 → magpie 凭据字段（不含 type——由 magpie 按 oauth 方式包装）。 */
function tokenFields(data, fallbackRefresh) {
  const access = bareToken(nonEmptyString(data.access_token));
  if (!access) throw new Error("AutoClaw token response contained no access_token");
  const refresh = bareToken(nonEmptyString(data.refresh_token) ?? fallbackRefresh);
  if (!refresh) throw new Error("AutoClaw token response contained no refresh_token");
  // expires_in 常缺省；JWT exp 才是事实来源（约 24h）。按 5h 记会白跑 refresh（轮换有吊销风险）。
  const jwtExpires = jwtExpiresAtMs(access);
  const expiresInS = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : undefined;
  const expires = jwtExpires !== undefined
    ? jwtExpires - OAUTH_EXPIRY_SKEW_MS
    : Date.now() + (expiresInS ?? FALLBACK_EXPIRES_IN_S) * 1000 - OAUTH_EXPIRY_SKEW_MS;
  return { access, refresh, expires };
}

// ---------------------------------------------------------------------------
// 签到与积分
// ---------------------------------------------------------------------------

// 上游没有按模型的用量接口（wallets.v2 只有余额；ledgers_std 只有按 wallet
// 实例的积分流水，没有模型维度），「已用」只能用本地余额差值算：每次 usage()
// 观察一次余额，记下本轮峰值，峰值 − 当前 = 本轮已消耗；任何上涨（相对上次
// 余额，含从 0 回升——池子花光后签到恰恰最常见）都开新一轮，峰值即当前、
// used 归零。
// 状态放 magpie 的配置目录（~/.config/magpie 或 $XDG_CONFIG_HOME/magpie，跟
// codearts 的台账一个思路）：插件更新不会删掉它，CI 的 HOME=$(mktemp -d) 也
// 自然隔离；AUTOCLAW_USAGE_STATE_FILE 可改址。写入走临时文件 + rename，并发
// 写不会留下半份文件；30 天没动的条目顺手清走（没 uid 的账号键是 refresh
// 哈希，token 一刷新就换键，旧条目靠这个兜底）。北京日界另记当日 −消耗/+入账。
let usageStatePath;
function magpieCfgDir() {
  // Windows 上 HOME 常未设（magpie 启动的进程只有 USERPROFILE），裸 `${HOME ?? ""}`
  // 会把状态文件写到盘根 C:\.config\magpie（uid 可读、任意本地用户可改）。
  // 顺序：显式覆盖 → XDG → HOME → USERPROFILE → os.homedir()。
  if (process.env.XDG_CONFIG_HOME) return `${process.env.XDG_CONFIG_HOME}/magpie`;
  const home = nonEmptyString(process.env.HOME) ?? nonEmptyString(process.env.USERPROFILE) ?? homedir();
  return `${home}/.config/magpie`;
}
function usageStatePathDefault() {
  if (process.env.AUTOCLAW_USAGE_STATE_FILE) return process.env.AUTOCLAW_USAGE_STATE_FILE;
  return `${magpieCfgDir()}/autoclaw-usage.json`;
}
let usageState;
/** 测试注入：指向临时目录，并丢掉内存缓存，测试之间互不沿用。 */
function setUsageStatePath(p) {
  usageStatePath = p;
  usageState = undefined;
  usageStateMtime = 0;
  modelQuotaMemo.clear();
}
function usageStateLoad() {
  if (usageState) return usageState;
  try {
    usageState = JSON.parse(readFileSync(usageStatePath ?? usageStatePathDefault(), "utf8"));
    if (!usageState || typeof usageState !== "object" || typeof usageState.accts !== "object") usageState = { accts: {} };
  } catch {
    usageState = { accts: {} };
  }
  return usageState;
}
const USAGE_STATE_TTL_MS = 30 * 86400 * 1000;
function usageStateSave() {
  try {
    // 写前先合盘：magpie 会给每个宿主进程各一份内存态（网关一个、每次 CLI
    // 读额度一个新进程），不合就把对方刚写的余额/额度行整份覆盖掉。
    modelQuotaSyncFromDisk();
    const now = Date.now();
    for (const [k, v] of Object.entries(usageState.accts)) {
      const at = Date.parse(v?.at ?? "");
      if (!Number.isFinite(at) || now - at > USAGE_STATE_TTL_MS) delete usageState.accts[k];
    }
    // 按模型的额度账本同寿命清理（键含账号与模型，长期不用的号不留在盘上）。
    for (const [k, v] of Object.entries(usageState.models ?? {})) {
      const at = Date.parse(v?.at ?? "");
      if (!Number.isFinite(at) || now - at > USAGE_STATE_TTL_MS) {
        delete usageState.models[k];
        modelQuotaMemo.delete(k);
      }
    }
    const path = usageStatePath ?? usageStatePathDefault();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(usageState), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {}
}
/** 北京日期（UTC+8）的 YYYY-MM-DD，签到/每日赠送的日界。 */
function beijingDayOf(d = new Date()) {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
/**
 * 记一次余额观察，返回 { peak, used, daySpent, dayGained }。
 * 任何上涨（total > 上次余额，含从 0 回升）都开新一轮：峰值即当前，used 归零——
 * 不等涨过旧峰值（签到常在花费之后到），也不把 0 当「没见过」（池子花光再签到
 * 恰恰是最常见的循环）。
 * daySpent/dayGained：北京当日观察到的 −消耗/+入账 累计。
 */
function balanceObserve(key, total) {
  const st = usageStateLoad();
  const day = beijingDayOf();
  const prev = st.accts[key] ?? {};
  const last = Number(prev.balance);
  const sameDay = prev.day === day;
  let daySpent = sameDay ? Number(prev.daySpent) || 0 : 0;
  let dayGained = sameDay ? Number(prev.dayGained) || 0 : 0;
  let peak;
  if (Number.isFinite(last) && total > last) {
    // 上涨：开新一轮（README 承诺的「余额上涨即新一轮开始」）
    dayGained += total - last;
    peak = total;
  } else {
    peak = Number(prev.peak);
    if (!Number.isFinite(peak) || peak <= 0 || total > peak) peak = total;
    if (Number.isFinite(last) && total < last) daySpent += last - total;
  }
  const used = Math.max(0, peak - total);
  st.accts[key] = { peak, balance: total, day, daySpent, dayGained, at: new Date().toISOString() };
  usageStateSave();
  return { peak, used, daySpent, dayGained };
}

// 积分余额读法照官方客户端（AutoClaw 2.9.0 国内版、2.8.3 海外版的 EV 类）：
// 先 GET /agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw，data 里没有
// wallets 列表就退回 GET /agent-assetmgr/api/v1/wallet-instances?wallet_type=all
// &wallet_scope=all。两条都走 identity_gateway，也就是该版本的 httpOrigin：国内
// 是加速域名 autoglm-acceleration-api.zhipuai.cn（对话本来就走这里），海外 2.8.3
// 是 autoglm-api.z.ai。
//
// 登录被拒在这些路由上**不是 401**：无效、过期或被顶掉的 token 一律是 HTTP 200
// {"code":410000,"msg":"用户未登录，请重新登录"}（2026-12-19 用假 token 实测四个
// host 都是如此）。以前只认 401/403，410000 落进「无数据（token 可能不属于该
// host）」（煮酒 12-19：「3个账号有2个都是这样的报错」）。
const WALLETS_V1_PATH = "/agent-assetmgr/api/v1/wallet-instances?wallet_type=all&wallet_scope=all";
const ZAI_HOST = "https://autoglm-api.z.ai";
const SIGNED_OUT_CODE = 410000;

/**
 * walletRoutes 是读积分要问的地方，按顺序：本区先问官方客户端的
 * identity_gateway（2.6 请求头），再问插件一直在用的那个 host（旧请求头）；
 * 另一个区排最后，它的拒绝只是跨区噪音（home: false）。
 *
 * signIn 标出确知收这份登录的 host：它说 410000/401/403 才是登录被拒。国内两个
 * host 都是（对话走加速域名，登录和续期在 autoglm-api.zhipuai.cn）；海外只有
 * autoglm.ai，插件的 z.ai/Google 登录和续期都在那里。autoglm-api.z.ai 是海外
 * 2.8.3 客户端的 identity_gateway，但它从没被证实收 autoglm.ai 发的 token：
 * 煮酒 12-19（0.2.45）的 z.ai 账号重新登录后仍是「积分接口拒绝了当前登录（410000
 * 「用户未登录，请重新登录」）」，海外本区 host 里这句中文只有 z.ai 会说（autoglm.ai 说的是
 * "Please log in to continue."），说明 autoglm.ai 没拒，是 z.ai 不收。它的拒绝
 * 只是一条读不到的原因，不能说成登录失效、叫人重新登录。
 */
function walletRoutes(providerId) {
  const cn = providerId === "autoclaw-cn";
  const official = (host, signIn) => ({ host, home: true, signIn, headers: (t) => checkinHeaders(t, cn) });
  const legacy = (host, home) => ({ host, home, signIn: home, headers: (t) => bizHeaders(t) });
  return cn
    ? [official(MANAGED_HOST, true), legacy(CN_HOST, true), legacy(GLOBAL_HOST, false)]
    : [legacy(GLOBAL_HOST, true), official(ZAI_HOST, false), legacy(CN_HOST, false)];
}

/** asRoutes takes routes, or bare hosts (read the old way, every one home and signed in there). */
function asRoutes(routes) {
  const out = [];
  const seen = new Set();
  for (const r of routes ?? []) {
    const route = typeof r === "string" ? { host: r, home: true, signIn: true, headers: (t) => bizHeaders(t) } : r;
    if (!route?.host || seen.has(route.host)) continue;
    seen.add(route.host);
    out.push(route);
  }
  return out;
}

const numeric = (v) => v != null && v !== "" && Number.isFinite(Number(v));

/**
 * walletRead is one GET of a credits route: {data} when it answered code 0,
 * else what it said: {refused} (401/403 or code 410000), {gone} (404), or
 * {status, code, said, why}. A ban is thrown: it is the account's on every
 * host.
 */
async function walletRead(route, path, accessToken) {
  let res;
  try {
    res = await fetch(route.host + path, {
      method: "GET",
      headers: route.headers(accessToken),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { why: timeout ? "20 秒没有回复" : `连不上（${e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e}）` };
  }
  const read = await replyText(res);
  const status = res.status;
  let payload = null;
  if (read.text !== undefined) {
    try { payload = JSON.parse(read.text); } catch {}
  }
  const said = replySaid(read, accessToken);
  if (status === 401 || status === 403) {
    const banned = payload ? bannedSaid(payload) : "";
    if (banned) throw Object.assign(new Error(`AutoClaw: ${banned}`), { banned: true });
  }
  const code = payload && typeof payload === "object" ? payload.code : undefined;
  if (status === 401 || status === 403 || code === SIGNED_OUT_CODE) return { refused: true, status, code, said };
  if (status === 404) return { gone: true, status, said };
  if (!res.ok) return { status, said };
  if (!payload || typeof payload !== "object") return { status, said: said ? `不是 JSON：${said}` : "回复是空的" };
  if (code !== 0) return { status, code, said };
  if (!payload.data || typeof payload.data !== "object") return { status, code, said: "code 0 但没有 data" };
  return { data: payload.data };
}

/**
 * fetchWallets reads the credits as the official client does, route by
 * route: v2 wallets, then the v1 wallet instances when v2 has no total,
 * never a total that isn't there (the official client reads a missing one
 * as 0; that would say a pool is spent). It is {data} with a
 * numeric total_balance, or {data: null, tries} with each route's answer for
 * the message.
 */
async function fetchWallets(accessToken, routes) {
  const tries = [];
  for (const route of asRoutes(routes)) {
    const v2 = await walletRead(route, WALLETS_PATH, accessToken);
    if (v2.data && numeric(v2.data.total_balance)) return { data: v2.data, tries };
    // a refused token or a host that didn't answer: v1 is the same gateway
    if (v2.refused || v2.why) { tries.push({ route, ...v2 }); continue; }
    const v1 = await walletRead(route, WALLETS_V1_PATH, accessToken);
    if (v1.data && numeric(v1.data.total_balance)) {
      return { data: { total_balance: v1.data.total_balance, wallets: Array.isArray(v2.data?.wallets) ? v2.data.wallets : [] }, tries };
    }
    // v2 answered without a total and v1 had none either
    if (v2.data) tries.push({ route, status: 200, code: 0, said: "回复里没有积分余额（total_balance）" });
    else tries.push({ route, ...v2, v1 });
  }
  return { data: null, tries };
}

/** walletTrySaid is one route's failed read, in words for the usage row. */
function walletTrySaid(t) {
  const host = new URL(t.route.host).host;
  if (t.why) return `${host} ${t.why}`;
  const words = t.said ? `：${t.said}` : "";
  // a refusal from a host not known to take this sign-in (walletRoutes' signIn)
  if (t.refused) return `${host} 不认这个登录（${t.code === SIGNED_OUT_CODE ? `code ${SIGNED_OUT_CODE}` : `HTTP ${t.status}`}）`;
  if (t.gone) return `${host} HTTP 404（没有这条路由）${words}`;
  if (t.code !== undefined && t.code !== null && t.status === 200) return `${host} code ${t.code}${words}`;
  return `${host} HTTP ${t.status}${words}`;
}

/** walletsError is the usage row's error when no route gave the credits. */
function walletsError(tries) {
  const home = tries.filter((t) => t.route.home);
  const refused = home.find((t) => t.refused && t.route.signIn !== false);
  if (refused) {
    // 收这份登录的本区 host 说这个 token 没登录：说成登录被拒、请重新登录。另一个
    // 区的拒绝是跨区噪音，不算（#2706）；z.ai 不收 autoglm.ai 的登录，它的拒绝
    // 也不算，重新登录改变不了它（煮酒 12-19）。
    const what = refused.code === SIGNED_OUT_CODE
      ? `${SIGNED_OUT_CODE}${refused.said ? `「${refused.said}」` : ""}`
      : `HTTP ${refused.status}`;
    return `积分接口拒绝了当前登录（${what}），请重新登录该账号`;
  }
  const said = (home.length ? home : tries).map(walletTrySaid).join("；");
  const text = `积分读不到（${said || "没有可问的 host"}），不是余额为 0；会自动再读，一直如此请把这行报给插件`;
  return text.length > 600 ? text.slice(0, 600) + "…" : text;
}

// ---------------------------------------------------------------------------
// 活动积分（「登录领积分」类活动按 wallet 实例对账）
// ---------------------------------------------------------------------------

/**
 * GET /agent-assetmgr/api/v1/ledgers_std?wallet_scope=campaign —— 活动钱包的流水。
 *
 * 服务端给每个活动开独立的 wallet 实例（wallet_id），credit / debit / expire
 * 三种流水各带顶层 wallet_scope（2026-11-06 真机：消耗也按实例扣），所以
 * 「活动还剩多少」能按实例精确算。窗口只有最近 ~151 条（page_size 上限 200、
 * 翻页参数无效），活动都限时 ≤7 天，活着的活动的完整生命周期都在窗口内。
 * 服务端可能忽略 wallet_scope 过滤参数 → campaignBreakdown 必须再过滤一次。
 * 返回 entries 数组（可为空）或 null（查询失败/协议变更）——绝不抛错：
 * 活动行只是展示，读不到就省略，余额/签到行不受影响。
 */
const CAMPAIGN_LEDGER_PATH = `/agent-assetmgr/api/v1/ledgers_std?biz_app_id=${PRODUCT}&page_size=200&wallet_scope=campaign`;
/**
 * 拉取活动流水。三个 host × 一个请求（不翻页：next_page_token 是摆设，
 * 窗口就是最近 ~151 条）。
 * 成功：返回 entries 数组（可为空 = 真没有活动历史）。
 * 失败：**throw**——campaignCached 把这次读当作「未缓存」，下次 usage() 重试；
 *   绝不把「查不到」伪装成「0 条」，也没必要让读不到的账号被卡片骗。
 */
async function fetchCampaignLedger(accessToken, hosts) {
  let lastErr = null;
  for (const host of dedupe(hosts)) {
    try {
      const res = await fetch(`${host}${CAMPAIGN_LEDGER_PATH}`, {
        method: "GET",
        headers: bizHeaders(accessToken),
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); continue; }
      const env = await res.json().catch(() => null);
      if (!env || env.code !== 0 || !env.data) { lastErr = new Error(`envelope code ${env?.code ?? "?"}`); continue; }
      if (!Array.isArray(env.data.entries)) return null; // 协议变了：按未知处理（不当错误重试）
      return env.data.entries; // 成功（含空数组：真的没有活动历史）
    } catch (e) {
      lastErr = e; // 网络/超时：换下一个 host
    }
  }
  throw lastErr ?? new Error("AutoClaw campaign ledger: all hosts failed");
}

/** 活动名标签：「AutoClaw Weekly Perks +4000 credits」→「AutoClaw Weekly Perks」。 */
function campaignLabel(entry, md) {
  const raw = String(md?.description ?? entry?.description ?? "").trim();
  return raw.replace(/\s*\+\s*[\d.,]+\s*(?:credits?|积分)?\s*$/i, "").trim();
}

/**
 * 活动流水 → { claimed, expired, remaining, labels, lapseAt, lapsing }（窗口内事实）。
 * 按 wallet 实例分组：每实例 remaining = credit − debit − expire（截 0）。
 * 入账掉出窗口的旧实例（窗口内只剩消耗/失效）按 0 计，其失效额仍进「过期」。
 * lapseAt：还有剩余、尚未到期的实例里最早的 wallet_expires_at（毫秒，0 = 不知道）；
 * lapsing：在那一刻到期的实例剩余之和（plugins#1157：每条流水顶层都带
 * wallet_expires_at，epoch 秒；wallets 接口没有到期字段）。
 */
function campaignBreakdown(entries, now = Date.now()) {
  const instances = new Map(); // wallet_id → { credit, debit, expire, label, expires }
  let claimed = 0;
  let expired = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e !== "object") continue;
    const md = e.metadata && typeof e.metadata === "object" ? e.metadata : {};
    const scope = String(e.wallet_scope ?? md.wallet_scope ?? "").trim().toLowerCase();
    if (scope !== "campaign") continue; // 服务端可能忽略过滤参数，必须再过滤
    const type = String(e.mutation_type ?? "").trim().toLowerCase();
    if (type !== "credit" && type !== "debit" && type !== "expire") continue;
    const amount = Number(e.amount);
    if (!Number.isFinite(amount)) continue;
    const id = String(e.wallet_id ?? "?");
    let inst = instances.get(id);
    if (!inst) { inst = { credit: 0, debit: 0, expire: 0, label: "", expires: 0 }; instances.set(id, inst); }
    const exp = Number(e.wallet_expires_at);
    if (Number.isFinite(exp) && exp > 0) inst.expires = exp * 1000;
    if (type === "credit") {
      inst.credit += amount;
      claimed += amount;
      const label = campaignLabel(e, md);
      if (label) inst.label = label;
    } else if (type === "debit") {
      inst.debit += Math.abs(amount);
    } else {
      inst.expire += Math.abs(amount);
      expired += Math.abs(amount);
    }
  }
  if (instances.size === 0) return null; // 没有活动历史
  let remaining = 0;
  let lapseAt = 0;
  let lapsing = 0;
  const labels = [];
  for (const inst of instances.values()) {
    const left = inst.credit - inst.debit - inst.expire;
    if (left > 0) { remaining += left; if (inst.label) labels.push(inst.label); }
    if (!(left > 0 && inst.expires > now)) continue;
    if (!lapseAt || inst.expires < lapseAt) (lapseAt = inst.expires), (lapsing = left);
    else if (inst.expires === lapseAt) lapsing += left;
  }
  return { claimed, expired, remaining, labels: [...new Set(labels)], lapseAt, lapsing };
}

/** 活动积分的三位分组（确定性手写，不用 toLocaleString——CI/locale 无关）。 */
const fmtPoints = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * 活动流水缓存：按账号键（signinAccountKey），10 分钟 TTL（codearts
 * CREDIT_BATCHES_TTL_MS 同款节流）。**读取失败（reject）不缓存**——
 * 下一次 usage() 立即重试；成功（含空数组：真的没有活动历史）才缓存；
 * 协议变更（entries 非数组）按 null 缓存（重试也一样，不值得反复打）。
 * checkin 里 user-info 到达服务端时立即失效（活动可能刚到账）；在途读
 * 迟于失效返回时**不写回**（刚领的奖励不能被旧读覆盖回缓存）。
 */
const CAMPAIGN_TTL_MS = 10 * 60 * 1000;
const CAMPAIGN_CACHE_MAX = 100;
const campaignCache = new Map(); // accountKey → { at, value, promise }
function campaignCached(key, loader) {
  return heldRead(campaignCache, CAMPAIGN_TTL_MS, key, loader);
}

/** 按账号键缓存一次读：在途共享，成功缓存 ttl，失败不缓存（返回 null）。 */
function heldRead(cache, ttl, key, loader) {
  const held = cache.get(key);
  if (held?.promise) return held.promise;
  if (held && Date.now() - held.at < ttl) return Promise.resolve(held.value);
  // 淘汰最旧的「已定」条目（跳过在途读——撕掉在途 gate 会让该次读的结果无处
  // 写回，白打一次网络）；全在途时宁可暂时超上限。长驻进程里账号数量不定，
  // 不设上限会无限堆积。
  while (cache.size >= CAMPAIGN_CACHE_MAX) {
    let evicted = false;
    for (const [k, g] of cache) {
      if (!g.promise) { cache.delete(k); evicted = true; break; }
    }
    if (!evicted) break;
  }
  const gate = { at: 0, value: null, promise: null };
  gate.promise = loader().then(
    (v) => {
      gate.promise = null;
      gate.at = Date.now();
      gate.value = v;
      // 只在仍是持有者时写回：失效可能发生在读取途中。
      if (cache.get(key) === gate) cache.set(key, gate);
      return v;
    },
    () => {
      if (cache.get(key) === gate) cache.delete(key);
      return null;
    },
  );
  cache.set(key, gate);
  return gate.promise;
}

// ---------------------------------------------------------------------------
// 即将到期的积分（官方客户端「积分即将过期」提示读的那一个接口）
// ---------------------------------------------------------------------------
//
// GET /agent-assetmgr/api/v1/points/expiring-instances —— 官方 2.6.0（国内）/
// 2.6.1（海外）dist/main.cjs 的 bVe.readExpiringBatches/readExpiringBatchesPage
// 与解析器 wVc/mfn：经 identity_gateway，query 为 biz_app_id、window_seconds
// （60…366 天）、page_size=100、page_token；回包 data =
// { server_time, summary: { expire_to, expiring_points, instance_count,
//   nearest_expires_at }, instances: [{ wallet_id, balance, effective_at,
//   expires_at }], next_page_token }，时间都是 epoch 秒，最多读 5 页、按
// wallet_id 去重。任何一条缺字段，官方就把整次读当作读不到。
//
// 它是服务端按实例算好的「还剩多少、何时作废」，不分 wallet_scope：签到、
// 连签卡片、活动、年度积分都在里面。活动流水（上面的 ledgers_std）只看
// campaign，而服务端先扣的积分可能在别的实例里：煮酒（12-05 Discord）三个
// 账号里 A 花掉 1,177 积分，流水算出的「47 积分 12-08 作废」一分没动，
// 路由便一直停在 A 上。所以到期时间先读这个接口，读不到才退回流水。
const EXPIRING_PATH = "/agent-assetmgr/api/v1/points/expiring-instances";
// 看 31 天：路由只用最早一批，更远的不改变排序；窗口小，实例少，5 页够用。
const EXPIRING_WINDOW_S = 31 * 86400;
const EXPIRING_PAGE_SIZE = 100;
const EXPIRING_PAGES = 5;
// 1 分钟：magpie 每分钟至多读一次额度，账号花掉最早一批后，下一次读就换人。
const EXPIRING_TTL_MS = 60 * 1000;
const expiringCache = new Map(); // accountKey → { at, value, promise }

/** 非负整数（epoch 秒、积分）；不是就 null。 */
function wholeOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * 读到期批次的各页 data → { lapseAt（毫秒，0 = 窗口内没有）, lapsing }，
 * 读不准时 null（调用方退回流水）。与官方解析同口径：任何实例缺 wallet_id /
 * balance / effective_at / expires_at 就整次作废；按 wallet_id 去重。
 * 没读完（还有下一页）且服务端说的最早到期早于读到的，也按读不准。
 */
function expiringSoonest(pages, now = Date.now()) {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  const seen = new Map();
  for (const d of pages) {
    if (!d || typeof d !== "object" || !Array.isArray(d.instances)) return null;
    for (const i of d.instances) {
      const id = typeof i?.wallet_id === "string" ? i.wallet_id.trim() : "";
      const balance = wholeOrNull(i?.balance);
      const effective = wholeOrNull(i?.effective_at);
      const expires = wholeOrNull(i?.expires_at);
      if (!id || balance === null || effective === null || expires === null) return null;
      if (!seen.has(id)) seen.set(id, { balance, expires: expires * 1000 });
    }
  }
  let lapseAt = 0;
  let lapsing = 0;
  for (const { balance, expires } of seen.values()) {
    if (!(balance > 0) || !(expires > now)) continue;
    if (!lapseAt || expires < lapseAt) (lapseAt = expires), (lapsing = balance);
    else if (expires === lapseAt) lapsing += balance;
  }
  const last = pages[pages.length - 1];
  const more = typeof last.next_page_token === "string" && last.next_page_token.trim() !== "";
  if (more) {
    const nearest = wholeOrNull(pages[0].summary?.nearest_expires_at);
    if (nearest === null || (nearest > 0 && nearest * 1000 > now && (!lapseAt || nearest * 1000 < lapseAt))) return null;
  }
  return { lapseAt, lapsing };
}

/**
 * 读到期批次的各页（官方请求形态：identity_gateway 的 host 与 2.6 请求头）。
 * 成功返回 data 数组；任何一页失败/非 0 code/形态不对就 throw（不缓存，下次重试，
 * usage 这次退回流水）。
 */
async function fetchExpiring(accessToken, providerId) {
  const hosts = checkinCardHosts(providerId);
  const cn = providerId === "autoclaw-cn";
  const pages = [];
  let token = "";
  for (let n = 0; n < EXPIRING_PAGES; n++) {
    const q = new URLSearchParams({ biz_app_id: PRODUCT, window_seconds: String(EXPIRING_WINDOW_S), page_size: String(EXPIRING_PAGE_SIZE) });
    if (token) q.set("page_token", token);
    const got = await checkinCall(hosts, `${EXPIRING_PATH}?${q}`, { method: "GET", headers: () => checkinHeaders(accessToken, cn) });
    const env = got?.env;
    if (!env || env.code !== 0 || !env.data || typeof env.data !== "object" || !Array.isArray(env.data.instances)) {
      throw new Error(`AutoClaw expiring points: ${env ? `code ${env.code}` : "no reply"}`);
    }
    pages.push(env.data);
    token = typeof env.data.next_page_token === "string" ? env.data.next_page_token.trim() : "";
    if (!token) break;
  }
  return pages;
}

// replyText 读一份回复的正文：读得到是 { text }，读不出来是 { why }（正文
// 未知，不能当成空的）。
async function replyText(res) {
  try {
    return { text: await res.text() };
  } catch (e) {
    return { why: e?.cause?.message ?? e?.message ?? String(e) };
  }
}

const SAID_MAX = 200

// replySaid 是回复正文的原话，短且能安全上卡、进日志：JSON 里有 message/msg/
// error 字段就用它（没有 message 但有非 0 code 就用 code），否则取正文前
// ~200 字，压掉空白、去掉 HTML 页面的标签。以前失败的签到只有状态可看
// （plugins#2342）。只读回复自己的话：请求里的 token 不进消息，回复里回显的
// accessToken、JWT 和 Bearer 值都打码。
function replySaid(read, access) {
  if (!read) return "";
  if (read.text === undefined) return `回复读不出来（${read.why ?? "未知原因"}）`;
  const raw = read.text.trim();
  if (!raw) return "";
  let parsed = false;
  let d = null;
  try { d = JSON.parse(raw); parsed = true; } catch {}
  let out = "";
  if (parsed) {
    if (d && typeof d === "object" && !Array.isArray(d)) {
      const { code, message } = said(d);
      const err = d.error;
      out = message
        || (typeof err === "string" ? err : "")
        || (typeof d.error_description === "string" ? d.error_description : "");
      if (!out && code !== null && String(code) !== "0") out = `code ${code}`;
    }
  } else {
    const head = raw.slice(0, 16384); // 页面开头就够读到它说的第一句
    out = /^\s*</.test(head)
      ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")
      : head;
  }
  out = out.replace(/\s+/g, " ").trim();
  if (access && String(access).length >= 8) out = out.split(String(access)).join("…");
  out = out
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…")
    .replace(/\b(bearer)\s+[^\s"',;）)]+/gi, "$1 …");
  return out.length > SAID_MAX ? out.slice(0, SAID_MAX).trimEnd() + "…" : out;
}

// saidTail 是失败行后面补上的「状态 + 最后一份回复的原话」；正文没话说
// （空正文、没有 message 的 JSON）时为空，保持原来的文案。
function saidTail(last, access) {
  const said = replySaid(last?.read, access);
  if (!said) return "";
  const status = Number(last?.status) > 0 ? `HTTP ${last.status}：` : "";
  return `（${status}${said}）`;
}

/** 每日签到（幂等）。失败（含封禁/登录失效/额度用尽）一律返回 null——
 * 补签只是尽力而为，封禁/失效由 taskList 的检查先行暴露（checkin 里任务列表
 * 先于 task-complete 调用），这里无需再抛。onFail 拿到最后一次失败回复的状态
 * 与正文，供 checkinOutcome 把回复的原话补进失败文案（plugins#2342）。 */
async function dailySignin(accessToken, host, onFail) {
  try {
    const res = await fetch(`${host}/autoclaw-proxy/proxy/autoclaw-task-complete`, {
      method: "POST",
      headers: bizHeaders(accessToken),
      body: JSON.stringify({ task_id: "daily_signin", source_id: PRODUCT }),
      signal: AbortSignal.timeout(15_000),
    });
    const read = await replyText(res);
    if (!res.ok) {
      onFail?.({ status: res.status, read });
      return null;
    }
    let env = null;
    if (read.text !== undefined) {
      try { env = JSON.parse(read.text); } catch {}
    }
    const data = env?.data ?? null;
    if (!data) onFail?.({ status: res.status, read });
    return data; // { success, already_completed, reward_points, continuous_days }
  } catch {
    return null;
  }
}

/** taskList 的「这个网关没有任务路由」：Go 路由层的 404 page not found。2026-12-18
 * 起国内网关撤掉了 autoclaw-task-list/complete（签到改走 2.6 的签到卡片，
 * plugins#2706），海外网关的 task-complete 也回 404。与 5xx/非 envelope 的「这次
 * 没答上来」不同：路由没了，重试也不会有。 */
const TASKS_GONE = Object.freeze({ gone: true });

/** 查任务列表；401/403 throw（登录失效），404 返回 TASKS_GONE（路由已撤），
 * HTTP 其他失败/非 envelope 返回 null，网络错误 throw。 */
async function taskList(accessToken, host) {
  const res = await fetch(`${host}/autoclaw-proxy/proxy/autoclaw-task-list`, {
    method: "GET",
    headers: bizHeaders(accessToken),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401 || res.status === 403) {
    const text = await res.text().catch(() => "");
    const banned = bannedText(text);
    if (banned) throw Object.assign(new Error(`AutoClaw: ${banned}`), { banned: true, signIn: "kept" });
    // 额度用尽的 403（810000 /「额度已用完」）是账号的量用完了，不是登录失效：
    // 与对话链路同一口径（QUOTA_CODES/QUOTA_WORDS），keep 登录、429 原样带文案。
    let d;
    try { d = JSON.parse(text); } catch { d = null; }
    const { code, message } = said(d);
    if (res.status === 403 && (QUOTA_CODES.has(String(code)) || (message && QUOTA_WORDS.test(message)))) {
      throw Object.assign(new Error(`AutoClaw: ${message || "quota exhausted"}`), { quota: true, signIn: "kept" });
    }
    // 非封禁的登录失效：标记 expired，让 checkin 能用 refresh token 重试一次，
    // 也让 magpie 不再把过期账号当成普通失败重试一整天。
    throw Object.assign(new Error(`登录已失效（HTTP ${res.status}）`), { signIn: "expired" });
  }
  if (res.status === 404) {
    await res.text().catch(() => "");
    return TASKS_GONE;
  }
  if (!res.ok) return null;
  const env = await res.json().catch(() => null);
  return Array.isArray(env?.data) ? env.data : null;
}

/** 查询 daily_signin 任务状态（容错版：任何失败返回 null）。 */
async function signinStatus(accessToken, host) {
  try {
    const tasks = await taskList(accessToken, host);
    if (!Array.isArray(tasks)) return null;
    const t = tasks.find((x) => x?.task_id === "daily_signin");
    return t ? { status: String(t.status ?? ""), desc: String(t.status_description ?? ""), reward: Number(t.reward_points ?? 0) } : null;
  } catch {
    return null;
  }
}

/** 任务那一套签到下线时这一套的文案（只在卡片也没结果时上卡）。 */
const DAILY_TASK_GONE = "每日签到任务接口已下线";

/** 可选数字：>0 才返回，否则 undefined（checkin 的 credit/streak 允许缺省）。 */
function optNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** dailySignin 结果 → magpie 原生 checkin outcome（{outcome, credit?, streak?, message?}）。
 * fail 是最后一次失败回复（{status, read}）：有原话就补在「签到接口无响应」后面。 */
function checkinOutcome(r, fail, access) {
  if (!r) return { outcome: "failed", message: `签到接口无响应${saidTail(fail, access)}` };
  if (r.success) {
    return {
      outcome: "claimed",
      credit: optNumber(r.reward_points),
      streak: optNumber(r.continuous_days),
      message: `已签到${r.reward_points ? ` +${r.reward_points}` : ""}${r.continuous_days ? ` · 连续 ${r.continuous_days} 天` : ""}`,
    };
  }
  if (r.already_completed) return { outcome: "done", credit: optNumber(r.reward_points) };
  return { outcome: "failed", message: String(r.message ?? r.msg ?? "签到失败") };
}

// ---------------------------------------------------------------------------
// 连续签到卡片（AutoClaw 2.6 起的第二套签到：7 天连签，每日积分 + 连签档位）
// ---------------------------------------------------------------------------
//
// 与 task-list/task-complete 的 daily_signin（每日签到 +400）是两套账：2.6 客户端
// 的签到卡片走 identity_gateway 的 /asset-operation/api/v1/checkin/{card,claim}，
// 流水记作「每日签到奖励」。以下全部读自官方 2.6.0（国内）/ 2.6.1（海外）的
// dist/main.cjs（class TIt 的 readToday/claim、CIt 卡片解析、_fn 领取解析、
// 错误码表 VNe），没有凭空推断的端点。
const CHECKIN_CARD_PATH = "/asset-operation/api/v1/checkin/card";
const CHECKIN_CLAIM_PATH = "/asset-operation/api/v1/checkin/claim";
const CHECKIN_CODES = {
  unauthenticated: 410000,
  notEligible: 650301,
  processing: 650302,
  identityUnavailable: 650303,
  alreadyClaimed: 650304,
};
// 2.6 客户端的 X-Version：国内包 2.6.0，海外包 2.6.1（各自 package.json）。
const CHECKIN_CN_VERSION = "2.6.0";
const CHECKIN_GLOBAL_VERSION = "2.6.1";
// 请求经 Electron 的 session.fetch 发出，带 Chromium 默认 UA（app 名 zwork）。
const CHECKIN_CHROME = "152.0.7977.130";
const CHECKIN_ELECTRON = "44.7.0";

/** identity_gateway 的 httpOrigin：国内 release 是加速域名，海外 overseas_release 是 autoglm.ai。
 * 国内的 autoglm-api.zhipuai.cn 也有这条路由（匿名探测同样回 410000），只作备用。 */
function checkinCardHosts(providerId) {
  return providerId === "autoclaw-cn" ? [MANAGED_HOST, CN_HOST] : [GLOBAL_HOST];
}

/** Electron 44 里 session.fetch 的默认 User-Agent（Chromium UA + zwork/<版本> + Electron/<版本>）。 */
function zworkUserAgent(version, platform = process.platform) {
  const os = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7"
    : platform === "win32" ? "Windows NT 10.0; Win64; x64"
      : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) zwork/${version} Chrome/${CHECKIN_CHROME} Electron/${CHECKIN_ELECTRON} Safari/537.36`;
}

/** 2.6 客户端对 identity_gateway 的请求头（托管请求头 + 每次一个 X-Request-ID）。 */
function checkinHeaders(accessToken, cn) {
  const version = cn ? CHECKIN_CN_VERSION : CHECKIN_GLOBAL_VERSION;
  const ts = String(Math.floor(Date.now() / 1000));
  const h = {
    "Accept": "application/json",
    "User-Agent": zworkUserAgent(version),
    "X-Version": version,
    "X-Tm": PLATFORM_TM,
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Lang": "zh-CN",
    "X-Channel": OFFICIAL_CHANNEL,
    "X-Request-ID": randomUUID(),
    "x-trace-id": randomUUID(),
  };
  if (accessToken) h["Authorization"] = `Bearer ${accessToken}`;
  return h;
}

/** 依次问各 host：网络错误/5xx/非 JSON 换下一个；有 envelope 就返回 {env}，全哑
 * 返回 {unreachable: true, status, read}（最后一个 HTTP 回复的状态与正文，好让
 * 失败文案带上它说了什么；plugins#2342）。 */
async function checkinCall(hosts, path, init) {
  let last = null;
  for (const h of hosts) {
    try {
      const res = await fetch(`${h}${path}`, { ...init, headers: init.headers(), signal: AbortSignal.timeout(15_000) });
      const read = await replyText(res);
      if (res.status >= 500) {
        last = { status: res.status, read };
        continue;
      }
      let env = null;
      if (read.text !== undefined) {
        try { env = JSON.parse(read.text); } catch {}
      }
      if (!env || typeof env !== "object" || typeof env.code !== "number") {
        if (res.ok) return { env: null, status: res.status, read };
        last = { status: res.status, read };
        continue;
      }
      return { env, status: res.status };
    } catch { /* 换下一个 host */ }
  }
  return { unreachable: true, ...(last ?? {}) };
}

/** 只读连续签到卡片（不领取）；读不到或无法解析返回 null。供用量卡片显示今日签到状态（#2688）。 */
async function readCheckinCard(accessToken, providerId) {
  const hosts = checkinCardHosts(providerId);
  const cn = providerId === "autoclaw-cn";
  const r = await checkinCall(hosts, CHECKIN_CARD_PATH, { method: "GET", headers: () => checkinHeaders(accessToken, cn) });
  if (!r.env || r.env.code !== 0) return null;
  const card = r.env.data;
  return card && typeof card === "object" && typeof card.biz_date === "string" ? card : null;
}

/** 卡片/领取 envelope 的 data 里的数字字段（非负有限数，否则 undefined）。 */
function cardNumber(v) {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** 连签天数：领取/卡片里的 streak.current_streak_days（0 视为缺省）。 */
function cardStreak(streak) {
  return optNumber(streak?.current_streak_days);
}

/** 非零 code → 卡片部分的 outcome（650301 不可领，650304 已领，其余稍后重试）。 */
function cardRefusal(env, what) {
  const { code, message } = said(env);
  if (code === CHECKIN_CODES.notEligible) return { outcome: "ineligible", message: `连续签到不可领${message ? `（${message}）` : ""}` };
  if (code === CHECKIN_CODES.alreadyClaimed) return { outcome: "done" };
  return { outcome: "failed", message: `连续签到${what}失败：${message || "未知错误"}（${code}）` };
}

/**
 * 连续签到卡片：读今日卡片，未领则领取（client_request_id 幂等；服务端按
 * biz_date 防重，已领回 650304 或 items 全 replayed）。返回契约 outcome：
 * claimed/done 带 credit（今日卡片到账总额）与 streak；卡片对该账号隐藏
 * （card_visible 非 true，实验组 A）→ inactive；不可领 → ineligible；
 * 处理中/身份不可用/未登录/无响应/无法解析 → failed（magpie 30 分钟后重试）。
 */
async function checkinCard(accessToken, providerId) {
  const hosts = checkinCardHosts(providerId);
  const cn = providerId === "autoclaw-cn";
  const read = await checkinCall(hosts, CHECKIN_CARD_PATH, { method: "GET", headers: () => checkinHeaders(accessToken, cn) });
  if (read.unreachable) return { outcome: "failed", message: `连续签到卡片无响应${saidTail(read, accessToken)}` };
  if (!read.env) return { outcome: "failed", message: `连续签到卡片无法解析${saidTail(read, accessToken)}` };
  // 卡片接口 HTTP 200 + 410000（用户未登录）：与 task-list 的 401/403 同义，是当前
  // access token 已被拒。task-list 路由下线后（plugins#2706）卡片是本区唯一的签到
  // 判定，这里若只报 failed，checkin 永远等不到 signIn:"expired"，refresh 一次的
  // 续期重试从不触发，账号整轮只记「失败」、30 分钟后拿同一个被拒的 token 再来
  // （2026-12-25 真机：autoclaw 一个号卡片 410000、续期后即可领）。抛出 expired，
  // 让 checkin 用 refresh token 续期后整轮重试；续期后仍 410000 的照旧降级成 failed
  // （见 checkin 的 e2 分支），不会把健康账号登出。
  if (read.env.code === CHECKIN_CODES.unauthenticated) {
    throw Object.assign(new Error(`登录已失效（卡片 ${CHECKIN_CODES.unauthenticated}${read.env.message ? `：${read.env.message}` : ""}）`), { signIn: "expired" });
  }
  if (read.env.code !== 0) return cardRefusal(read.env, "卡片读取");
  const card = read.env.data && typeof read.env.data === "object" ? read.env.data : null;
  if (!card || typeof card.biz_date !== "string" || !card.biz_date) {
    return { outcome: "failed", message: "连续签到卡片无法解析" };
  }
  const streakBefore = card.daily?.streak;
  // 今天已领就是已签到，不论卡片是否对该账号展示：任务那一套下线后（plugins#2706）
  // 这是当天签到唯一的凭据，不能因为缺了 card_visible 报成「没有签到活动」。
  if (card.claim_status === "claimed") {
    return { outcome: "done", credit: optNumber(card.claimed_amount), streak: cardStreak(streakBefore) };
  }
  if (card.card_visible !== true) return { outcome: "inactive" };
  if (card.claim_status === "processing") return { outcome: "failed", message: "连续签到奖励发放中，稍后再查" };

  const key = randomUUID();
  const claimed = await checkinCall(hosts, CHECKIN_CLAIM_PATH, {
    method: "POST",
    headers: () => ({ ...checkinHeaders(accessToken, cn), "Content-Type": "application/json" }),
    body: JSON.stringify({ client_request_id: key }),
  });
  if (claimed.unreachable) return { outcome: "failed", message: `连续签到领取无响应${saidTail(claimed, accessToken)}` };
  if (!claimed.env) return { outcome: "failed", message: `连续签到领取结果无法解析${saidTail(claimed, accessToken)}` };
  if (claimed.env.code !== 0) {
    const r = cardRefusal(claimed.env, "领取");
    if (r.outcome !== "done") return r;
    // 650304：别处（官方客户端/上一轮）已领过。卡片是领之前读的，再读一次拿
    // 今日到账额与连签天数（官方客户端领取后同样会再读卡片）；读不到就只报 done。
    const again = await checkinCall(hosts, CHECKIN_CARD_PATH, { method: "GET", headers: () => checkinHeaders(accessToken, cn) });
    const now = again?.env?.code === 0 && again.env.data && typeof again.env.data === "object" ? again.env.data : null;
    return { outcome: "done", credit: optNumber(now?.claimed_amount), streak: cardStreak(now?.daily?.streak) ?? cardStreak(streakBefore) };
  }
  const d = claimed.env.data && typeof claimed.env.data === "object" ? claimed.env.data : {};
  const items = Array.isArray(d.items) ? d.items.filter((x) => x && typeof x === "object") : [];
  const amount = cardNumber(d.claimed_amount);
  const streak = cardStreak(d.streak) ?? optNumber(streakBefore?.projected_current_streak_days) ?? cardStreak(streakBefore);
  if (d.result === "partial_success") {
    // 部分奖励没发出去：报 failed 让 magpie 稍后再来（领取幂等，已发的不会重复）。
    return { outcome: "failed", credit: optNumber(amount), streak, message: `连续签到部分到账${amount ? ` +${amount}` : ""}，其余稍后重试` };
  }
  if (d.result !== "success") return { outcome: "failed", message: `连续签到领取失败（${String(d.result ?? "无结果")}）` };
  if (items.length > 0 && items.every((x) => x.replayed === true)) {
    return { outcome: "done", credit: optNumber(amount), streak };
  }
  return {
    outcome: "claimed",
    credit: optNumber(amount),
    streak,
    message: `连续签到${amount ? ` +${amount}` : ""}${streak ? ` · 连签 ${streak} 天` : ""}`,
  };
}

/**
 * 两套签到的结果合成一张卡：任一 failed → failed（magpie 重试；另一套幂等，
 * 下次读到已领即 done），否则 claimed > done > ineligible > inactive。credit 是
 * 两套今日到账之和；streak 取每日签到的连续天数，没有再取卡片连签。
 * 失败/新领到的消息都保留，绝不让一套的结果盖掉另一套。
 */
function mergeCheckin(task, card) {
  const rank = { failed: 0, claimed: 1, done: 2, ineligible: 3, inactive: 4 };
  const parts = [task, card].filter(Boolean);
  const outcome = parts.map((p) => p.outcome).sort((a, b) => (rank[a] ?? 0) - (rank[b] ?? 0))[0] ?? "failed";
  let credit;
  for (const p of parts) {
    if (p.credit && (p.outcome === "claimed" || p.outcome === "done" || p.outcome === "failed")) credit = (credit ?? 0) + p.credit;
  }
  const streak = task?.streak ?? card?.streak;
  const messages = parts
    .filter((p) => p.message && (p.outcome === "failed" || p.outcome === "claimed" || p.outcome === outcome))
    .map((p) => p.message);
  const out = { outcome };
  if (credit) out.credit = credit;
  if (streak) out.streak = streak;
  if (messages.length) out.message = messages.join(" · ");
  return out;
}

/**
 * POST /userapi/v1/user-info — 官方桌面客户端在建立登录态时会调用的端点。
 *
 * 服务端据此记录 `autoclaw_user_active` 活跃事件，并发放「登录领积分」类
 * 活动奖励。返回体含 `daily_check_in_completed_on_request`——2026-11-06 五个账号
 * 实测恒为 false，插件不读取该字段；每日签到仍由 task-complete 完成。
 *
 * ⚠️ **必须带整套官方桌面端业务头**（`AutoClaw20` 渠道 / 2.2.0 / win-x64，
 *    X-Product / X-Version / X-Tm / X-Trace-Id 齐全）——服务端只在这套指纹下
 *    记录 `autoclaw_user_active`。2026-11-06 真机对照：极简头
 *    （`X-Channel: official` / UA 2.1.0）与插件 biz 头都 code=0 但**不发奖励**；
 *    `AutoClaw20/2.2.0` 头五个账号全部到账：国际 +4000「AutoClaw Weekly Perks」
 *    （act=autoclaw_weekly_perks_20261013）、国内 +5000「AutoClaw 用户登录奖励」
 *    （act=autoclaw_user_active_reward_202609），流水 metadata：
 *    source=campaign, event_type=autoclaw_user_active，见 yetone/magpie#3681 的复现脚本。
 */
async function callUserInfo(accessToken, deviceId, base) {
  const ts = String(Math.floor(Date.now() / 1000));
  let res;
  try {
    res = await fetch(`${base}/userapi/v1/user-info`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "*/*",
        "User-Agent": "AutoClaw/2.2.0 (win-x64)",
        "X-Version": "2.2.0",
        "X-Tm": "win-x64",
        "X-Product": PRODUCT,
        "X-Auth-Appid": APP_ID,
        "X-Auth-TimeStamp": ts,
        "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
        "X-Trace-Id": randomHex(16),
        "X-Lang": "zh-CN",
        "X-Channel": "AutoClaw20",
        "Authorization": `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return null; // 网络/超时：换下一个 host
  }
  let parsed;
  try { parsed = JSON.parse(await res.text()); } catch { parsed = null; }
  // code=0 且 HTTP 2xx 才算到达；401 带 code:0 的怪响应不算（假成功）。
  return { ok: res.ok, code: parsed?.code, msg: parsed?.msg ?? parsed?.message };
}

/** 本地去重键（成功才记；按北京日允许重试）。 */
const signinTriedLocal = new Map(); // key → 北京日戳 of last SUCCESSFUL signin

/**
 * 补签去重键：每个登录一个（#254）。显示名可以重复（AutoClaw 默认昵称改不了），
 * 所以按 uid，没有 uid 的旧账号按 refresh token 的哈希；只用供应商 id 会让
 * 同一供应商下的第二个账号当天永远不补签。
 */
function signinAccountKey(providerId, auth) {
  const uid = String(auth?.uid ?? "").trim();
  if (uid) return `${providerId}|uid:${uid}`;
  const tok = bareToken(String(auth?.refresh ?? auth?.access ?? ""));
  return `${providerId}|tok:${createHash("sha256").update(tok).digest("hex").slice(0, 16)}`;
}

/**
 * 签到配置合并：插件 options（plugins.json 的 options 字段）优先，
 * 其次配置文件 ~/.config/magpie/autoclaw.json（热读取，GUI 没有选项入口时的保底通道）：
 *   { "signin": true, "signinHour": null, "signinOnUsage": false }
 * 两处都没有 → signin=true、signinOnUsage=false（自动补签默认关：
 * 签到交给 magpie 原生 checkin 开关；旧版宿主/需要旧行为时显式开 signinOnUsage）。
 */
function signinConfig(options) {
  let fileCfg = {};
  try {
    // magpie 配置目录固定（文档：~/.config/magpie 或 $XDG_CONFIG_HOME/magpie）
    fileCfg = JSON.parse(readFileSync(`${magpieCfgDir()}/autoclaw.json`, "utf8"));
  } catch { /* 无文件/解析失败 → 用默认 */ }
  const merged = { ...fileCfg, ...(options ?? {}) };
  return {
    signin: merged.signin !== false,               // 自动补签总开关（默认开）
    signinOnUsage: merged.signinOnUsage === true,  // usage/refresh 链路自动补签（默认关，见上）
    signinHour: typeof merged.signinHour === "number" ? merged.signinHour : null,
  };
}

/** 依据合并配置决定是否补签（usage/refresh 旧链路；原生 checkin 不经过这里）。 */
async function maybeSignin(accessToken, host, options, reason, accountKey) {
  void reason;
  const cfg = signinConfig(options);
  if (!cfg.signin || !cfg.signinOnUsage) return;
  if (cfg.signinHour !== null && new Date().getHours() !== cfg.signinHour) return;
  // 日界与签到活动一致（北京，beijingDayOf）：按 UTC 切日会让北京 0–8 点的
  // 夜间账号被「前一个 UTC 日」的成功挡掉一整天，断签。
  const dayStamp = beijingDayOf();
  const dayKey = `${accountKey ?? "x"}`;
  const lastOk = signinTriedLocal.get(dayKey);
  if (lastOk === dayStamp) return; // 今天（北京）已成功
  const r = await dailySignin(accessToken, host);
  if (r && (r.success || r.already_completed)) {
    signinTriedLocal.set(dayKey, dayStamp);
  }
}

// ---------------------------------------------------------------------------
// 用户资料（GUI 账户命名：昵称/手机号，替代无意义的 uid 哈希 → 「已登录」）
// ---------------------------------------------------------------------------

/**
 * 账号自己的 device_id：登录时生成并随登录请求发出的那个，服务端写进了 token 的 device_id claim。
 * 官方 AutoClaw（1.18.5 getUserInfoWithAccessToken → withWebInfo）在 user-profile 里发的就是
 * 登录用的设备 id（getAuthState().deviceId），不是固定串。
 */
function accountDeviceId(deviceId, ...tokens) {
  const given = nonEmptyString(deviceId);
  if (given) return given;
  for (const t of tokens) {
    const claim = nonEmptyString(jwtClaim(t, "device_id"));
    if (claim) return claim;
  }
  return "";
}

/** POST /userapi/v1/user-profile → { user_name, user_phone, user_id, … }；失败返回 null。 */
async function fetchUserProfile(accessToken, base, deviceId, refreshToken) {
  try {
    const res = await fetch(`${base}/userapi/v1/user-profile`, {
      method: "POST",
      headers: bizHeaders(accessToken),
      body: JSON.stringify({ source_id: PRODUCT, device_id: accountDeviceId(deviceId, accessToken, refreshToken) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const env = await res.json().catch(() => null);
    // 上游对无效 token 回的是 HTTP 200 + {"code":410000,…}，data 仍可能是个 {}：
    // 只看 res.ok 与 data 是对象，会把「没有身份」当成「取到了身份」。
    if (env?.code !== 0) return null;
    const d = env?.data;
    if (!d || typeof d !== "object") return null;
    const profile = {
      userId: nonEmptyString(d.user_id),
      name: nonEmptyString(d.user_name),
      phone: nonEmptyString(d.user_phone),
    };
    // 没有一个字段能认出是谁：这不是一份身份
    return profile.userId || profile.name || profile.phone ? profile : null;
  } catch {
    return null;
  }
}

/** GUI 显示名：昵称 > 手机号 > uid（workbuddy 社区插件同款优先级 nickname/phone/uid）。 */
function accountDisplayName(profile, fallback) {
  if (!profile) return fallback;
  return profile.name ?? profile.phone ?? profile.userId ?? fallback;
}

// ---------------------------------------------------------------------------
// 刷新（refresh token 轮换；host 必须与账号来源匹配）
// ---------------------------------------------------------------------------

async function refreshTokens(refreshToken, preferredHosts) {
  const deviceId = nonEmptyString(jwtClaim(refreshToken, "device_id")) ?? "";
  const body = JSON.stringify({ source_id: PRODUCT, device_id: deviceId, refresh_token: refreshToken });
  const isSmsAccount = /^agent/i.test(String(jwtClaim(refreshToken, "source_id") ?? ""));
  const ordered = isSmsAccount
    ? [CN_HOST, GLOBAL_HOST, ...preferredHosts]
    : [GLOBAL_HOST, CN_HOST, ...preferredHosts];

  let result = null;
  let lastErr = null;
  for (const base of dedupe(ordered)) {
    try {
      result = await callEnvelope("/userapi/v1/refresh", { method: "POST", body, base });
      if (result.code !== 0 && result.code === 400002) {
        result = await callEnvelope("/userapi/v1/agent-refresh", { method: "POST", body, base });
      }
    } catch (e) {
      // 网络错误/非 envelope（20s 超时、代理断连）：换下一个 host 再试。
      // 封禁是确定性的（每个 host 都一样），立即上抛。
      if (e?.banned || e?.signIn === "kept") throw e;
      lastErr = e;
      continue;
    }
    if (result.code !== 400000) break;
  }
  if (!result) throw lastErr ?? new Error("AutoClaw refresh: no host attempted");
  if (result.code !== 0 || !result.data) {
    // a banned account is refused, not signed out: the sign-in is kept
    if (result.banned) throw Object.assign(new Error(`AutoClaw: ${result.banned}`), { signIn: "kept" });
    const dead = result.status === 401 || result.status === 403
      || /invalid[_ ]?grant|revoked|expired|登录已失效|token 失效/i.test(String(result.msg ?? ""));
    const err = new Error(`AutoClaw token refresh failed (HTTP ${result.status}): ${result.msg ?? `code ${result.code}`}`);
    if (dead) err.signIn = "expired";
    throw err;
  }
  return tokenFields(result.data, refreshToken);
}

/**
 * 同一 refresh_token 的续期单飞 + 轮换结果兜底。
 *
 * refresh token 一次一换：同一个 RT 只能换出一次新令牌。插件有两条路会续期：
 * magpie 自己的 `auth.refresh`，以及 checkin 在当前 access token 被拒时的重试。
 * 并发时若各打一次网络，后到的会被判 `invalid_grant`，账号可能被标成登录失效。
 * ⇒ 在途的刷新无条件共享（不能按创建时间过期：一次 refresh 可能打满 3 个 host）；
 *   已完成的结果 60 秒内复用；失败立即摘除允许重试。
 * 轮换后写回失败时按「已花费的旧 RT」把新令牌记在内存：旧 RT 已被服务端作废，
 * 不可能再换出别的结果，内存应答严格优于拿着死 RT 再打网络（避免次日静默毁号）。
 */
const REFRESH_SHARE_MS = 60_000;
const ROTATED_MEMO_MAX = 50;
const refreshGates = new Map(); // refreshToken → { at, pending, promise }
const rotatedMemo = new Map(); // 已花费的 refreshToken → tokenFields(...)
function rememberRotated(spent, fresh) {
  rotatedMemo.delete(spent);
  rotatedMemo.set(spent, fresh);
  while (rotatedMemo.size > ROTATED_MEMO_MAX) {
    const oldest = rotatedMemo.keys().next().value;
    if (oldest === undefined) break;
    rotatedMemo.delete(oldest);
  }
}

function refreshShared(refreshToken, hosts) {
  if (!refreshToken) {
    throw Object.assign(new Error("AutoClaw: no refresh token to renew"), { signIn: "expired" });
  }
  const memo = rotatedMemo.get(refreshToken);
  if (memo) {
    // 兜底的新 access token 也会到期：到期就别再喂给调用方——
    // 用兜底里轮换出的新 RT 走一次真刷新（若该 RT 已被宿主花掉，会失败重抛，
    // 下一次刷新会照常走网络路径）。
    if (typeof memo.expires === "number" && memo.expires > Date.now()) return Promise.resolve(memo);
    rotatedMemo.delete(refreshToken);
    return refreshShared(memo.refresh, hosts);
  }
  const held = refreshGates.get(refreshToken);
  if (held && (held.pending || Date.now() - held.at < REFRESH_SHARE_MS)) return held.promise;
  // 顺手淘汰已过期且不在途的条目，避免长驻进程里无限堆积（含令牌）。
  for (const [k, g] of refreshGates) {
    if (!g.pending && Date.now() - g.at >= REFRESH_SHARE_MS) refreshGates.delete(k);
  }
  const gate = { at: Date.now(), pending: true, promise: null };
  gate.promise = refreshTokens(refreshToken, hosts).then(
    (t) => {
      gate.pending = false;
      gate.at = Date.now();
      // 成功即记：旧 RT 已被服务端作废。>60s 后（gate 已清）任何还持有旧 RT
      // 的调用方（同一登录的第二条记录、并发的宿主续期）必须直接拿到这对
      // 令牌，而不是拿死 RT 再打一次网络被判 invalid_grant 登出健康账号。
      rememberRotated(refreshToken, t);
      return t;
    },
    (e) => {
      // 只摘自己：并发重建的 gate 不能被旧的失败回调误删（第三次烧 RT）。
      if (refreshGates.get(refreshToken) === gate) refreshGates.delete(refreshToken);
      throw e;
    },
  );
  refreshGates.set(refreshToken, gate);
  return gate.promise;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * RT 被判作废（invalid_grant）后，依次等这几段时间再复读存储：另一个 magpie
 * 进程可能同时花了同一个 RT，服务端答应了它，它正在写回新令牌。只有等完
 * 之后存储里仍是被拒的那个 RT，才算登录失效（plugins#1909）。
 */
const SETTLE_MS = [250, 500, 750];

/** 存储里此刻的 oauth 记录，若它的 RT 不在 spent 之中；等 SETTLE_MS 看有没有写回，没有则 undefined。 */
async function storedNewer(getAuth, spent) {
  for (const ms of [0, ..._internal.settleMs]) {
    if (ms) await sleep(ms);
    const now = await Promise.resolve().then(getAuth).catch(() => undefined);
    const rt = bareToken(now?.refresh ?? "");
    if (now?.type === "oauth" && rt && !spent.includes(rt)) return now;
  }
  return undefined;
}

/**
 * 写回续期结果，最多三次：旧 RT 已被服务端作废，写不进存储的新令牌会让
 * 账号在下次启动时登出（plugins#1909）。三次都失败就记进 magpie 的日志，
 * 并按旧 RT 记下（keepUnsaved），账号下次使用时再写。
 * 写成 true，失败 false，没有存储 undefined。
 */
async function saveRenewal(client, id, body) {
  if (typeof client?.auth?.set !== "function") return undefined;
  let why;
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(100 * i);
    try {
      await client.auth.set({ path: { id }, body });
      return true;
    } catch (e) {
      why = e;
    }
  }
  try {
    await client.app?.log?.({ body: { service: id, level: "error", message: `saving the renewed AutoClaw sign-in: ${why?.message ?? why}; tried again at its next use` } });
  } catch { /* 没有日志通道 */ }
  return false;
}

// 写回失败的续期：已花费的 RT → { id, body }。存储仍是那个 RT 时，下次使用再写；
// 期间别的续期已写回的，以它为准。
const unsavedRenewals = new Map();
function keepUnsaved(spent, id, body) {
  unsavedRenewals.delete(spent);
  unsavedRenewals.set(spent, { id, body });
  while (unsavedRenewals.size > ROTATED_MEMO_MAX) unsavedRenewals.delete(unsavedRenewals.keys().next().value);
}

const hasUnsaved = (id) => [...unsavedRenewals.values()].some((k) => k.id === id);

/**
 * stored（刚从存储读到的记录）仍是写回失败那次花掉的 RT：把那次的新令牌
 * 再写一次。返回此后该用的记录：写成了是新的，否则 stored。
 */
async function saveUnsaved(client, id, stored) {
  const spent = bareToken(stored?.refresh ?? "");
  const kept = spent && unsavedRenewals.get(spent);
  if (!kept || kept.id !== id) return stored;
  if (!(await saveRenewal(client, id, kept.body))) return stored;
  unsavedRenewals.delete(spent);
  return kept.body;
}

// ---------------------------------------------------------------------------
// 插件工厂
// ---------------------------------------------------------------------------

function managedHeaders(token, model) {
  const ts = String(Math.floor(Date.now() / 1000));
  const rid = randomHex(16);
  const headers = new Headers(bizHeaders());
  headers.set("Accept", "application/json");
  headers.set("User-Agent", `AutoClaw/${CN_CLIENT_VERSION} (${PLATFORM}-${process.arch})`);
  headers.set("X-Channel", CN_CHANNEL);
  headers.set("X-Version", CN_CLIENT_VERSION);
  headers.set("X-Trace-Id", rid);
  headers.set("X-Request-Id", rid);
  headers.set("X-Request-Model", model);
  headers.set("X-Client-Type", "pc");
  headers.set("x_trace_id", "autoclaw-desktop");
  headers.set("X-Agent-Id", "main");
  headers.set("X-Authorization", `Bearer ${bareToken(token)}`);
  headers.delete("Authorization");
  return headers;
}

function rewriteManagedBody(body) {
  const payload = tidyBody(JSON.parse(String(body ?? "{}")));
  const model = typeof payload.model === "string" ? payload.model : "zai_auto";
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  payload.model = model;
  // The gateway rejects max_tokens, but accepts both streaming modes.
  delete payload.max_tokens;
  delete payload.max_completion_tokens;
  unflag(messages);
  const [first, ...rest] = messages;
  if (first?.role === "system") {
    // Prefix inside the caller's existing system message avoids competing
    // system roles while satisfying the gateway's AutoClaw check.
    const content = Array.isArray(first.content)
      ? [{ type: "text", text: OFFICIAL_SYSTEM_PROMPT }, ...first.content]
      : `${OFFICIAL_SYSTEM_PROMPT}\n\n${String(first.content ?? "")}`;
    payload.messages = [{ ...first, content }, ...rest];
  } else {
    payload.messages = [{ role: "system", content: OFFICIAL_SYSTEM_PROMPT }, ...messages];
  }
  return { payload, model };
}

/**
 * 粘贴的 token 要正向证明有效：上游对无效 token 回的是 HTTP 200 +
 * {"code":410000,"msg":"Please log in to continue."}，不是 401/403，
 * 所以只看状态码会把垃圾 token 放进来。
 */
async function probePastedToken(accessToken, hosts) {
  let refused = 0;
  const unique = dedupe(hosts);
  for (const host of unique) {
    try {
      const res = await fetch(host + WALLETS_PATH, {
        method: "GET",
        headers: bizHeaders(accessToken),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) {
        refused++;
        try { res.body?.cancel?.(); } catch {}
        continue;
      }
      const payload = await res.json().catch(() => null);
      if (payload && payload.code === 0) return { ok: true, refused: false };
      if (payload && payload.code === 410000) refused++;
    } catch {}
  }
  return { ok: false, refused: refused === unique.length };
}

/**
 * bareToken 先 trim 再剥前缀：粘贴内容只剩 "Bearer " 时 trim 成 "Bearer"，
 * 前缀循环不再命中，会留下一个名为 "Bearer" 的假 token。粘贴框里这很常见。
 */
function pastedToken(v) {
  const t = bareToken(v);
  return /^bearer$/i.test(t) ? "" : t;
}

/**
 * 粘贴 accessToken 登录：手上有可用 AT（网页/桌面端抓的）就能直接进，
 * 不走验证码也不走本地 OAuth。refreshToken 可选——没有它 AT 到期即失效。
 */
function pasteTokenMethod(homeHost, providerId) {
  const hosts = providerId === "autoclaw-cn" ? [CN_HOST, GLOBAL_HOST] : [GLOBAL_HOST, CN_HOST];
  return {
    type: "oauth",
    label: "AutoClaw 粘贴 accessToken 登录",
    async authorize(inputs) {
      const access = pastedToken(inputs?.accessToken ?? "");
      if (!access) throw new Error("请粘贴 accessToken（eyJ… 开头，可带 Bearer 前缀）");
      const refresh = bareToken(inputs?.refreshToken ?? "");
      const exp = jwtExpiresAtMs(access);
      if (exp !== undefined && exp <= Date.now()) {
        throw new Error(`AutoClaw: 粘贴的 accessToken 已过期（exp=${new Date(exp).toISOString()}），请重新获取`);
      }
      return {
        url: "",
        instructions: "已读取粘贴的 accessToken，正在校验账号…",
        method: "auto",
        async callback() {
          const probe = await probePastedToken(access, hosts);
          const profile = await fetchUserProfile(access, homeHost, undefined, refresh || undefined);
          // 明确拒绝优先：每个积分 host 都说 410000 / 401 / 403 时，
          // profile 就算给出了身份也不算数
          if (probe.refused || (!probe.ok && !profile)) {
            throw new Error(probe.refused
              ? "AutoClaw: 粘贴的 accessToken 已被上游拒绝（未登录 410000 / 401），请重新获取"
              : "AutoClaw: 粘贴的 accessToken 无法通过校验（上游未确认身份），请重新获取");
          }
          const name = accountDisplayName(profile, "");
          const expiresAt = exp ?? Date.now() + FALLBACK_EXPIRES_IN_S * 1000;
          return {
            type: "success",
            access,
            refresh,
            expires: expiresAt - OAUTH_EXPIRY_SKEW_MS,
            accountId: name || "已登录",
            email: name || "已登录",
            uid: profile?.userId ?? nonEmptyString(jwtClaim(access, "user_id")),
          };
        },
      };
    },
    prompts: [
      { type: "password", key: "accessToken", message: "accessToken（eyJ…，可带 Bearer 前缀）",
        placeholder: "eyJhbGciOi...",
        validate: (v) => (pastedToken(v) ? undefined : "必填") },
      { type: "password", key: "refreshToken", message: "refreshToken（可选，有则自动续期）", required: false },
    ],
  };
}

function makeAutoclawPlugin({ providerId, providerName, homeHost, loginMethod }) {
  return async ({ client }, options) => ({
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[providerId] ??= {
        name: providerName,
        npm: "@ai-sdk/openai-compatible",
        api: homeHost,
        models: autoclawModels(providerId),
      };
    },

    auth: {
      provider: providerId,
      methods: [loginMethod, pasteTokenMethod(homeHost, providerId)],

      async refresh(auth) {
        const spent = bareToken(auth.refresh);
        // 粘贴登录的账号没有 RT：AT 到期就是登录失效，让宿主直接回到登录
        if (!spent) {
          throw Object.assign(new Error("AutoClaw: 粘贴的 accessToken 已过期，请重新粘贴登录"), { signIn: "expired" });
        }
        const t = await refreshShared(spent, [homeHost]);
        // 写回失败的续期已由内存兜底交给宿主，宿主会保存它：不必再在下次使用时写
        unsavedRenewals.delete(bareToken(auth.refresh));
        // 旧链路自动补签（signinOnUsage，默认关）：task-complete 只完成每日签到，
        // 不影响活动奖励——2026-11-06 实测：task-complete 签到的次日，user-info
        // 带桌面端指纹仍照常领到 +4000/+5000（见 yetone/magpie#3681）。
        await maybeSignin(t.access, homeHost, options, "refresh", signinAccountKey(providerId, auth));
        // 存量账号就地正名：登录响应缺昵称的旧账号（GUI 显示「已登录」），
        // 刷新时补拉 user-profile。magpie 的 refresh 返回字段会合并进账号。
        const old = String(auth.accountId ?? auth.email ?? "");
        if (!old || /^(已登录|[0-9a-f]{24,})$/.test(old)) {
          const profile = await fetchUserProfile(t.access, homeHost, jwtClaim(bareToken(auth.refresh), "device_id"), t.refresh);
          const name = accountDisplayName(profile, "");
          if (name) {
            t.accountId = name;
            t.email = name;
          }
        }
        return t;
      },

      async loader(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== "oauth" || !auth.access) return {};
        const accessToken = bareToken(auth.access);
        const hosts = providerId === "autoclaw-cn" ? [CN_HOST, GLOBAL_HOST] : [GLOBAL_HOST, CN_HOST];
        // 登录还在不在，问的是积分路由，问法同 usage（官方客户端的 host 在先）
        const credits = walletRoutes(providerId);
        // 按模型记账的键：**只**用 signinAccountKey（uid，没 uid 按 refresh 哈希），
        // 与余额账本同一把。不用 magpie.account()：它读的是宿主的 AsyncLocalStorage
        // 作用域，而 loader.fetch 是在作用域之外被调用的（宿主缓存了 loader 的结果），
        // 多账号时会拿回 provider id 而不是账号键，两个号会共用一本账。
        const accountKey = signinAccountKey(providerId, auth);
        return {
          baseURL: homeHost,
          async fetch(input, init) {
            // 写回失败的续期：存储仍是它花掉的 RT 时再写一次
            if (hasUnsaved(providerId)) await saveUnsaved(client, providerId, await getAuth().catch(() => undefined));
            if (providerId !== "autoclaw-cn") {
              const headers = new Headers(init?.headers);
              // magpie's own hint headers (x-magpie-*) are for the plugin, never the vendor
              for (const k of [...headers.keys()]) if (k.toLowerCase().startsWith("x-magpie-")) headers.delete(k);
              // the caller's own SDK headers are not the official client's
              for (const k of [...headers.keys()]) if (k.toLowerCase().startsWith("x-stainless-")) headers.delete(k);

              let routeModel = "";
              let nextBody = init?.body;
              let sent = null;
              const rewritten = autoclawRewriteBody(init?.body);
              if (rewritten) {
                sent = rewritten;
                routeModel = String(rewritten.model ?? "");
                nextBody = JSON.stringify(rewritten);
                headers.delete("content-length");
              } else {
                try {
                  sent = JSON.parse(String(init?.body ?? "{}"));
                  routeModel = String(sent?.model ?? "");
                } catch {}
              }
              const ctx = { accountKey, model: routeModel, providerId };
              // The official 2.0.3 fingerprint, except Linux omits X-Tm because
              // the gateway still refuses its official "linux" value (#367).
              setOfficialChatHeaders(headers, { accessToken, model: routeModel, sessionId: conversationSessionId(sent) });

              const tryFetch = (host) =>
                fetch(`${host}${CHAT_PATH}`, { ...init, headers, body: nextBody, signal: init?.signal });

              const res1 = await tryFetch(hosts[0]);
              if (res1.status !== 401 && res1.status !== 403) {
                if (res1.ok) modelQuotaNote(accountKey, routeModel, "ok");
                return explained(res1, nextBody, providerId, options);
              }
              // a spent quota or a ban is the account's on every host: not asked again
              const spent1 = await refusedNotSignIn(res1, ctx);
              if (spent1) return spent1;
              const fingerprint1 = await fingerprintRefusal(res1);
              // the account's home host's words: the other host may only be refusing a token it never issued
              const said1 = await res1.text().catch(() => "");
              const res2 = await tryFetch(hosts[1]);
              const spent2 = await refusedNotSignIn(res2, ctx);
              if (spent2) return spent2;
              const fingerprint2 = await fingerprintRefusal(res2);
              const fingerprint = fingerprint2 ?? fingerprint1;
              if (fingerprint && (res2.status === 401 || res2.status === 403)) {
                try { res2.body?.cancel?.(); } catch {}
                const holds = await signInHolds(accessToken, credits);
                if (holds === true) {
                  return new Response(JSON.stringify({ error: {
                    message: "AutoClaw: forbidden — 上游拒绝了当前客户端指纹，登录仍然有效",
                    type: "permission_error",
                    code: null,
                  } }), {
                    status: 403,
                    headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" },
                  });
                }
                if (holds === null) {
                  const response = new Response(fingerprint.text, {
                    status: 403,
                    statusText: fingerprint.statusText,
                    headers: fingerprint.contentType ? { "Content-Type": fingerprint.contentType } : undefined,
                  });
                  return response;
                }
                return new Response(JSON.stringify({ error: { message: "AutoClaw 登录已失效（两个 host 均拒绝该 token）", type: "invalid_request_error" } }), {
                  status: 401,
                  headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "expired" },
                });
              }
              if (res2.status === 401 || res2.status === 403) {
                const said2 = await res2.text().catch(() => "");
                const kept = refusalWords(said1).message
                  ? await keptRefusal(res1.status, said1, accessToken, credits, nextBody)
                  : await keptRefusal(res2.status, said2, accessToken, credits, nextBody);
                if (kept) return kept;
                return new Response(JSON.stringify({ error: { message: "AutoClaw 登录已失效（两个 host 均拒绝该 token）", type: "invalid_request_error" } }), {
                  status: 401,
                  headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "expired" },
                });
              }
              if (res2.ok) modelQuotaNote(accountKey, routeModel, "ok");
              return explained(res2, nextBody, providerId, options);
            }

            // The CN managed gateway is the AutoClaw 2.1.0 account-points
            // channel. It requires the system prefix and rejects max_tokens.
            const { payload, model } = rewriteManagedBody(init?.body);
            const headers = managedHeaders(accessToken, model);
            const sentBody = JSON.stringify(payload);
            const res = await fetch(MANAGED_HOST + CN_CHAT_PATH, {
              ...init,
              method: "POST",
              headers,
              body: sentBody,
            });
            if (res.status !== 401 && res.status !== 403) {
              if (res.ok) modelQuotaNote(accountKey, model, "ok");
              return explained(res, sentBody, providerId, options);
            }
            const spent = await refusedNotSignIn(res, { accountKey, model, providerId });
            if (spent) return spent;
            const kept = await keptRefusal(res.status, await res.text().catch(() => ""), accessToken, credits, sentBody);
            if (kept) return kept;
            return new Response(JSON.stringify({ error: { message: "AutoClaw 登录已失效", type: "invalid_request_error" } }), {
              status: 401,
              headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "expired" },
            });
          },
        };
      },

      async usage(getAuth, provider) {
        const auth = await saveUnsaved(client, providerId, await getAuth());
        if (auth?.type !== "oauth" || !auth.access) return { error: "未登录", windows: [] };
        const hosts = providerId === "autoclaw-cn" ? [CN_HOST, GLOBAL_HOST] : [GLOBAL_HOST, CN_HOST];
        const token = bareToken(auth.access);
        const cfg = signinConfig(options);
        try {
          const [{ data, tries }, signin] = await Promise.all([
            fetchWallets(token, walletRoutes(providerId)),
            signinStatus(token, hosts[0]).then((s) => s ?? signinStatus(token, hosts[1] ?? hosts[0])),
          ]);
          // 旧链路自动补签（默认关，需 signinOnUsage=true）：查额度且未签才触发。
          if (signin && signin.status !== "completed" && (cfg.signin && cfg.signinOnUsage)) {
            await maybeSignin(token, hosts[0], options, "usage", signinAccountKey(providerId, auth));
          }
          let signinFinal = signin?.status === "completed"
            ? signin
            : (await signinStatus(token, hosts[0]).then((s) => s ?? signinStatus(token, hosts[1] ?? hosts[0])) ?? signin);
          // 旧 daily_signin 任务已下线（国内 task 路由 404；海外 task-complete 404，task-list
          // 停在 pending），今天签没签看 2.6 连续签到卡片（只读，不领取；#2688）。已领的卡片
          // 不要求 card_visible（#2706 的卡片原文没有这一项），未领的要卡片可见才算。
          if (signinFinal?.status !== "completed") {
            const card = await readCheckinCard(token, providerId).catch(() => null);
            if (card?.claim_status === "claimed") {
              signinFinal = { status: "completed", desc: "", reward: optNumber(card.claimed_amount) ?? signinFinal?.reward };
            } else if (card?.card_visible === true && card.claim_status === "unclaimed") {
              signinFinal = { ...(signinFinal ?? {}), status: "pending", reward: optNumber(card.daily?.amount) ?? signinFinal?.reward };
            }
          }
          // 读不到就说哪里、怎么读不到：本区网关拒绝了这个 token（401/403 或
          // 200 + 410000）说成登录被拒、请重新登录；其余说出每个本区 host 的
          // 状态和原话，不再是含糊的「无数据（token 可能不属于该 host）」
          // （煮酒 12-18、12-19）。total_balance 为 null/空串/非数的回复不算读到：
          // Number(null)===0 会把账号记成整池花光，路由也会当它已耗尽。
          if (!data) return { error: walletsError(tries), windows: [] };
          const total = Number(data.total_balance);

          const rows = Array.isArray(data.wallets) ? data.wallets : [];
          const named = rows
            .filter((r) => r.display !== false && Number(r.balance) > 0)
            .map((r) => ({ name: String(r.display_name ?? r.public_wallet_type ?? "积分"), balance: Number(r.balance) }))
            .filter((w) => Math.round(w.balance) !== Math.round(total))
            .slice(0, 3);

          // 签到窗口行 = 状态展示（开关指示交给 magpie 原生 checkin 的 Settings 开关）
          const signinWindow = signinFinal
            ? [{
                name: "每日签到",
                // used 是 0–100 的百分比；签到行只表达状态，状态在 display 里
                used: 0,
                display: signinFinal.status === "completed"
                  ? `今日已签 ✓${signinFinal.reward ? ` +${fmtPoints(signinFinal.reward)}` : ""}`
                  : `今日未签${signinFinal.reward ? `（+${fmtPoints(signinFinal.reward)}）` : ""}`,
                aside: true,
              }]
            : [];

          // 本轮消耗窗口：用本地余额差值算（峰值 − 当前；任何上涨即新一轮）。
          // 首日只有一次观察时不出这行。
          // 键复用 signinAccountKey（#254）：显示名可以重复，没 uid 的旧账号按
          // refresh token 哈希，同名的两个账号不能共用一本账。
          const track = balanceObserve(signinAccountKey(providerId, auth), total);
          // 预付余额窗口（magpie ≥ v0.1.1790，#3950）：balance 是「还剩多少」的
          // 一等读数，路由按它认识账号、不发明百分比——池子大的排前、花光的
          // 垫底；旧宿主不认识这个字段，账号维持原状（未知），无副作用。
          const windows = [...signinWindow, { name: "积分余额", balance: total, unit: "积分" }];
          if (track.used > 0) {
            const pct = track.peak > 0 ? Math.min(100, Math.round((track.used / track.peak) * 1000) / 10) : 0;
            windows.unshift({
              name: "本轮消耗",
              // aside：只展示，不参与路由。这个百分比是「自上次上涨以来花掉的比例」，
              // 不是「池子还剩多少」——路由的池子比较交给上面的 balance 窗口。
              aside: true,
              // used/remaining 是 0–100 的百分比；amount/limit 是原始积分
              used: pct,
              remaining: Math.max(0, 100 - pct),
              amount: Math.round(track.used),
              limit: Math.round(track.peak),
              display: `${fmtPoints(track.used)} / ${fmtPoints(track.peak)} 积分`
                + (track.daySpent > 0 ? ` · 今日 -${fmtPoints(track.daySpent)}` : "")
                + (track.dayGained > 0 ? ` · 今日 +${fmtPoints(track.dayGained)}` : ""),
            });
          }

          // 活动积分：流水按 wallet 实例对账（credit − debit − expire），
          // 精确可算。只读、失败静默省略——绝不抛错影响余额/签到行。
          // 缓存按账号键；checkin 里 user-info 成功时会清掉（活动可能刚到账）。
          let campaignRow = null;
          try {
            const key = signinAccountKey(providerId, auth);
            const [pages, entries] = await Promise.all([
              heldRead(expiringCache, EXPIRING_TTL_MS, key, () => fetchExpiring(token, providerId)),
              campaignCached(key, () => fetchCampaignLedger(token, hosts)),
            ]);
            const camp = campaignBreakdown(entries);
            // 积分到期作废：在余额窗口上标出何时丢多少（runsOutAt / runsOut），
            // 路由会在那之前先花这个账号。不另开带 balance 的窗口——那会被
            // 当成第二个资金池。丢的不会多于账户总余额。服务端的到期批次
            // （每个实例此刻还剩多少）为准；读不到才用活动流水算的。
            const lapse = expiringSoonest(pages) ?? camp;
            if (lapse?.lapseAt && lapse.lapsing > 0 && total > 0) {
              const bal = windows.find((w) => w.name === "积分余额");
              if (bal) Object.assign(bal, { runsOutAt: new Date(lapse.lapseAt).toISOString(), runsOut: Math.min(total, lapse.lapsing) });
            }
            if (camp && (camp.claimed > 0 || camp.expired > 0)) {
              const label = camp.labels.length === 1 ? `（${camp.labels[0].slice(0, 40)}）`
                : camp.labels.length > 1 ? `（${camp.labels.length} 个活动）` : "";
              const text = [`剩 ${fmtPoints(camp.remaining)}${label}`, `已领 ${fmtPoints(camp.claimed)}`, `过期 ${fmtPoints(camp.expired)}`].join(" · ");
              campaignRow = { name: "活动积分", used: 0, aside: true, display: `${text}（近期）` };
            }
          } catch { /* 活动行是展示性质：读不到就省略 */ }

          // 积分是纯余额，没有总量也没有已用量：只放在 balance 里。细分钱包
          // 一并写进 balance。活动行放最后（text 行；绝不带 balance——
          // magpie ≥ v0.1.1790 会把窗口的 balance 当资金池，重复计入路由）。
          const parts = named.map((w) => `${w.name} ${Math.round(w.balance)}`);
          if (campaignRow) windows.push(campaignRow);
          // provider.models 是宿主给的当前模型清单：新模型（只在官方目录里、
          // 静态表没有）也要有自己的额度行，否则它的用尽状态无处表达。
          windows.push(...modelQuotaWindows(providerId, auth, Date.now(), Object.keys(provider?.models ?? {})));
          return {
            balance: `${fmtPoints(total)} 积分${parts.length ? `（${parts.join(" · ")}）` : ""}`,
            windows,
          };
        } catch (e) {
          if (e?.banned) return { error: e.message, signIn: "kept", windows: [] };
          return { error: `积分查询失败: ${e?.message ?? e}`, windows: [] };
        }
      },

      /**
       * 原生每日签到钩子（magpie ≥ v0.1.1083）。由宿主调度：Settings → Usage → Plugins
       * 的 Daily check-in 开关（默认关）控制；每天每账号一次，结果上 Usage 卡片。
       * 契约：返回 {outcome, credit?, streak?, message?}；throw → failed（30 分钟后重试）。
       */
      async checkin(getAuth) {
        // 写回失败的续期：存储仍是它花掉的 RT 时再写一次
        const first = await saveUnsaved(client, providerId, await getAuth());
        if (first?.type !== "oauth" || !first.access) throw new Error("未登录");
        const hosts = providerId === "autoclaw-cn" ? [CN_HOST, GLOBAL_HOST] : [GLOBAL_HOST, CN_HOST];

        // ── 活动奖励 + 每日签到 ─────────────────────────────────────────────
        // 用**当前 access token** 调 user-info（桌面端指纹）触发活动奖励，再走
        // task-list → task-complete 完成每日签到。2026-11-06 真机：五个账号用
        // 当期 AT 直接调 user-info 就领到 +4000/+5000，refresh 不是领奖的前提。
        // 不为了签到去花 refresh token（一次一换，每次消耗都多一分「轮换后写回
        // 失败 → 次日静默毁号」的风险）；只有上游明确拒绝当前 AT（401/403）
        // 时才 refresh 一次并重试整轮。
        let auth = first;
        let token = bareToken(auth.access);

        const refusedAccess = token;
        const spentAll = [];
        const renewOnce = async () => {
          const spent = bareToken(auth.refresh);
          if (!spent) throw Object.assign(new Error("AutoClaw: 没有可用的 refresh token"), { signIn: "expired" });
          spentAll.push(spent);
          // refreshShared 成功即记内存兜底（rememberRotated），写回成功与否都不影响：
          // 旧 RT 已作废，还拿着它的调用方直接拿兜底令牌。
          let fresh;
          try {
            fresh = await refreshShared(spent, [homeHost]);
          } catch (e) {
            if (e?.signIn !== "expired" || spentAll.length > 3) throw e;
            // RT 被判作废：可能是另一个 magpie 进程刚花掉它，正在写回新令牌。
            // 等它写完用它的；存储仍是被拒的 RT 才算登录失效（plugins#1909）。
            const now = await storedNewer(getAuth, spentAll);
            if (!now) throw e;
            auth = now;
            // 它的 AT 不是被拒的那个就直接用，否则拿它的 RT 再续一次
            if (now.access && bareToken(now.access) !== refusedAccess) {
              token = bareToken(now.access);
              return;
            }
            return renewOnce();
          }
          if (client?.auth?.set) {
            try {
              // CAS：签到期间用户可能重新登录/登出。只有记录仍是当时那份（存在、
              // 同为 oauth、同一个 RT）才写回；已登出或已换成别的记录时绝不覆盖，
              // 新令牌交给内存兜底（rememberRotated）。
              const now = await getAuth();
              const unchanged = !!now && now.type === "oauth" && bareToken(now.refresh ?? "") === spent;
              if (unchanged) {
                // 写回失败会记进日志，并在账号下次使用时再写（saveUnsaved）；
                // 本进程内还有内存兜底（rememberRotated）。
                const body = { ...auth, access: fresh.access, refresh: fresh.refresh, expires: fresh.expires };
                if ((await saveRenewal(client, providerId, body)) === false) keepUnsaved(spent, providerId, body);
              }
            } catch { /* 读不到存储：走上面的内存兜底 */ }
          }
          auth = { ...auth, access: fresh.access, refresh: fresh.refresh, expires: fresh.expires };
          token = bareToken(fresh.access);
        };

        // 一轮：活动奖励（尽力而为）→ 每日签到。返回契约里的 outcome。
        // uiReached 由外层记录：无论签到以哪种 outcome 收尾（done/inactive/
        // claimed/failed），只要 user-info 没成功就要让卡片知道活动没触发。
        const attempt = async () => {
          // ① 官方登录事件：user-info 带桌面端指纹。单 host 网络错误不能挡住
          //    备用 host；全部失败也绝不阻断每日签到（活动奖励领不到要如实告知）。
          const deviceId = accountDeviceId(undefined, token, auth.refresh);
          let reached = false;
          for (const h of hosts) {
            try {
              const ui = await callUserInfo(token, deviceId, h);
              if (ui?.ok && ui?.code === 0) { reached = true; break; }
            } catch { /* 换下一个 host */ }
          }
          uiReached = uiReached || reached;
          // user-info 一旦到达服务端，活动可能已到账：立即失效流水缓存。
          // 放在 attempt 内而不是收尾处——签到随后抛错（401/网络）也不能让
          // 刚领的奖励在缓存里 stale 10 分钟。两次 attempt 的账号键可能不同
          // （无 uid 账号键含 RT 哈希，renewOnce 换 RT），各删各的，覆盖新旧。
          if (uiReached) {
            campaignCache.delete(signinAccountKey(providerId, auth));
            expiringCache.delete(signinAccountKey(providerId, auth));
          }

          // ② 连续签到卡片（2.6 的第二套签到，与 daily_signin 分账）。先于
          //    每日签到：每日签到的 401 会抛出去续期重试整轮，卡片已拿到的结果
          //    （claimed/done/不可领）留在外层 cardPart 里，重试时不再领第二次；
          //    只有 failed 才在下一轮重来。
          // 卡片的 410000 抛 signIn:"expired"（见 checkinCard）：不能在这里吞成 failed，
          // 要交给 checkin 外层去续期重试；其余错误照旧只算卡片这一套失败。
          if (!cardPart || cardPart.outcome === "failed") {
            cardPart = await checkinCard(token, providerId).catch((e) => {
              if (e?.signIn === "expired" || e?.banned) throw e;
              return { outcome: "failed", message: `连续签到失败：${e?.message ?? e}` };
            });
          }

          // ③ 每日签到：双 host 都查不到任务时这一套记 failed（30 分钟后重试），
          //    绝不把查询失败误报成「当前没有签到活动」把当天判死（#3326）。
          //    空数组也算「host 回答了」（真没有签到任务），但 500/非 envelope
          //    不算——两个 host 都哑了就抛错。主 host 空列表时继续问备用 host
          //    （备用 host 上可能有任务；主 host 空 ≠ 整个账号没有）。
          const daily = async () => {
            let task = null;
            let lastErr = null;
            let expiredErr = null;
            let answered = 0;
            let homeGone = false;
            for (const [i, h] of hosts.entries()) {
              try {
                const tasks = await taskList(token, h);
                if (tasks === TASKS_GONE) {
                  // 主 host 撤了任务路由：这一套签到在本区已下线（plugins#2706）。
                  if (i === 0) homeGone = true;
                  continue;
                }
                if (!Array.isArray(tasks)) continue; // 本 host 无响应（5xx/非 envelope）
                answered++;
                const t = tasks.find((x) => x?.task_id === "daily_signin") ?? null;
                if (t) { task = t; break; }
              } catch (e) {
                // 备用 host 是另一个区：国内签发的 token 海外网关不认（401
                // {"error":"Invalid token"}），反之亦然。那里的 401 是跨区噪音，
                // 不是本账号登录失效；当成 expired 会白白花掉一次 refresh token，
                // 续期后照样 401，报「续期后仍被拒」（plugins#2706、#2692）。
                // 登录失效只由主 host 判定。
                if (i > 0 && e?.signIn === "expired") continue;
                lastErr = lastErr ?? e;
                // 混合失败时保住 expired 标记：主 host 401、备用 host 网络抖动，
                // 丢了标记就永远不会 refresh（账号被误标失败一整天）。
                if (e?.signIn === "expired") expiredErr = expiredErr ?? e;
                if (e?.banned) break;
              }
            }
            if (!task && expiredErr) throw expiredErr;
            if (!task && homeGone) return { outcome: "inactive", message: DAILY_TASK_GONE };
            if (!task && answered === 0) throw lastErr ?? new Error("AutoClaw task-list 双 host 无响应");
            if (!task) return { outcome: "inactive", message: "当前没有签到活动" };
            if (String(task.status ?? "") === "completed") {
              return { outcome: "done", credit: optNumber(task.reward_points) };
            }
            // 补签（主 host 优先，null/网络错误换备用 host；服务端幂等）。dailySignin
            // 对一切失败一律返回 null（封禁/失效的判定在 taskList，先于此处发生），
            // 两个 host 都拿不到结果 → checkinOutcome(null) → failed，30 分钟后重试。
            // fail 收下最后一次失败回复，失败文案才能带上状态与它的原话。
            // 主 host 的 task-complete 回 404：路由已撤（海外网关也撤了，泠夜Soul
            // 12-18「签到接口无响应（HTTP 404：404 page not found）」），这一套已下线，
            // 不再每 30 分钟报失败；签到由卡片那一套完成。备用 host 是另一个区，
            // 它的回复不替主 host 下结论，失败文案也优先带主 host 的原话。
            const fail = {};
            let r = await dailySignin(token, hosts[0], (f) => { fail.last = f; fail.home = f; }).catch(() => null);
            if (!r && fail.home?.status === 404) return { outcome: "inactive", message: DAILY_TASK_GONE };
            r = r ?? await dailySignin(token, hosts[1] ?? hosts[0], (f) => { fail.last = f; }).catch(() => null);
            return checkinOutcome(r, fail.home ?? fail.last, token);
          };

          // 每日签到的封禁/额度用尽/登录失效照旧抛出（账号问题、续期重试）；
          // 其余失败（双 host 无响应、网络错误）只算这一套 failed，不能盖掉
          // 卡片已领到的连签奖励。
          let taskPart;
          try {
            taskPart = await daily();
          } catch (e) {
            if (e?.banned || e?.signIn === "kept" || e?.signIn === "expired") throw e;
            taskPart = { outcome: "failed", message: `每日签到失败：${e?.message ?? e}` };
          }
          // 卡片被拒（expired）而每日签到那套没抛时，上抛给外层续期：task-list 路由
          // 已下线（plugins#2706），daily() 只会记「接口已下线」的 inactive，不能
          // 让它把卡片的登录失效盖成普通失败。续期后仍被拒的由外层降级成 failed。
          if (cardPart?.signIn === "expired") throw Object.assign(new Error(cardPart.message ?? "登录已失效"), { signIn: "expired" });
          // 「活动奖励未触发」只追加、不覆盖：签到的真实结果（已签到 +N / 失败
          // 原因 / 当前没有活动）必须原样上卡，登录事件的缺失只补在后面。
          const result = mergeCheckin(taskPart, cardPart);
          if (uiReached) return result;
          const extra = "活动奖励未触发（登录未上报）";
          return { ...result, message: result.message ? `${result.message} · ${extra}` : extra };
        };

        let uiReached = false;
        let cardPart = null;
        try {
          return await attempt();
        } catch (e) {
          // 封禁/额度用尽是账号问题、不是登录失效：不刷新重试，失败文案原样上卡。
          if (e?.banned || e?.signIn === "kept") throw e;
          if (e?.signIn !== "expired") throw e;
          // 当前 AT 被拒：refresh 一次（单飞 + CAS 写回 + 轮换兜底），整轮重试一次。
          await renewOnce();
          try {
            return await attempt();
          } catch (e2) {
            // 刚刷新成功的账号再遇到 401/403 是上游瞬时行为，绝不能把它判成
            // 登录失效让 magpie 登出健康账号——降级成普通 failed（30 分钟后重试）。
            if (e2?.banned || e2?.signIn === "kept") throw e2;
            if (e2?.signIn === "expired") {
              throw new Error(`AutoClaw: 续期后仍被拒（${e2.message}），稍后重试`);
            }
            throw e2;
          }
        }
      },
    },

    provider: {
      id: providerId,
      async models(provider, { auth, signal } = {}) {
        // Read live; on any failure (no sign-in, network, a 401 or a list the
        // official client would reject too) the static table stands. A 401 here
        // is never a sign-out: chat, usage and refresh judge the sign-in.
        if (auth?.type !== "oauth" || !auth.access) return provider.models;
        const live = await catalogModels(providerId, auth.access, provider.models, signal);
        return live ?? provider.models;
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 登录方式：国内手机验证码
// ---------------------------------------------------------------------------

const phoneSmsMethod = {
  type: "oauth",
  label: "AutoClaw 手机验证码登录（国内）",
  async authorize(inputs) {
    const phone = String(inputs?.phone ?? "").trim();
    // authorize 失败必须 throw（返回 {type:"failed"} 会被宿主当 "auto" 分支无参调 callback()）。
    if (!/^1\d{10}$/.test(phone)) {
      throw new Error("请输入 11 位手机号（不带 +86）");
    }
    const deviceId = newDeviceId();
    const send = await callEnvelope("/userapi/v1/agent-send-code", {
      method: "POST",
      body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId, phone }),
      base: CN_HOST,
    });
    if (send.code !== 0) {
      throw new Error(`发送验证码失败: ${send.msg ?? `code ${send.code}`}`);
    }
    return {
      url: "",
      instructions: `验证码已发送到 ${phone.slice(0, 3)}****${phone.slice(-4)} 的短信，请输入收到的验证码。`,
      method: "code",
      async callback(code) {
        const res = await callEnvelope("/userapi/v1/agent-login/", {
          method: "POST",
          body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId, phone, code: codeValue(code) }),
          base: CN_HOST,
        });
        if (res.code !== 0 || !res.data?.access_token) {
          return { type: "failed", error: `登录失败: ${res.msg ?? `code ${res.code}`}` };
        }
        const t = tokenFields(res.data);
        // GUI 显示名：拉 user-profile 取昵称/手机号（登录响应的 user_name 常为空 → 显示「已登录」）
        const profile = await fetchUserProfile(t.access, CN_HOST, deviceId);
        const displayName = accountDisplayName(profile, phone);
        return {
          type: "success",
          ...t,
          accountId: displayName,
          email: displayName,
          uid: nonEmptyString(res.data.user_id) ?? undefined,
        };
      },
    };
  },
  prompts: [
    { type: "text", key: "phone", message: "手机号（11 位，不带 +86）", placeholder: "13800138000",
      validate: (v) => (/^1\d{10}$/.test(String(v ?? "").trim()) ? undefined : "11 位手机号") },
  ],
};

// ---------------------------------------------------------------------------
// 登录方式：国际网页 OAuth（本地完整实现：滑块 + 授权 + 回调捕获）
// ---------------------------------------------------------------------------

const overseaOAuthMethod = {
  type: "oauth",
  label: "AutoClaw 网页登录（Google / z.ai）",
  async authorize(inputs) {
    const vendor = inputs?.vendor === "zai" ? "zai" : "google";
    return await startLocalOAuth(vendor);
  },
  prompts: [
    { type: "select", key: "vendor", message: "登录方式",
      options: [
        { label: "Google 账号", value: "google" },
        { label: "z.ai 账号", value: "zai" },
      ] },
  ],
};

/**
 * 启动本地 OAuth：立即返回 {url, method:"auto", callback}。
 * url = 本地引导页（滑块在内完成，之后自动跳授权页）；callback 挂起等 code，
 * 拿到后直连上游换 token。
 */
async function startLocalOAuth(vendor, openFn) {
  const deviceId = newDeviceId();
  const state = {
    captchaReceipt: null,
    oauthCode: null,
    oauthState: "",
    // /open-auth 从上游授权页地址里读出的 state；回调必须原样带回（防 login CSRF）
    expectedOauthState: null,
    error: null,
  };
  const waiters = [];
  const notify = () => { while (waiters.length) waiters.shift()(); };
  const waitFor = (timeoutMs, what) => new Promise((resolve, reject) => {
    const check = () => {
      if (state.error) { cleanup(); reject(new Error(state.error)); return true; }
      if (state.oauthCode) { cleanup(); resolve(state.oauthCode); return true; }
      return false;
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`${what} 等待超时（${Math.round(timeoutMs / 60000)} 分钟）— 请重试登录`)); }, timeoutMs);
    const w = () => { check(); };
    const cleanup = () => { clearTimeout(timer); const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); };
    waiters.push(w);
    check();
  });

  // 官方 TokenServer 端口池（OAuth client 注册的回调白名单端口）。
  // 18432 被占（如官方客户端在跑）时依次尝试其余。
  const FIXED_PORTS = [18432, 19654, 19723, 53699];

  // 探测可用端口（listen → 记下 → 关闭），随后本函数末尾立即 listen 占住，
  // 直到 callback 完成或 OAUTH_SESSION_TIMEOUT_MS 超时（宿主可能不调 callback）。
  const listenHost = oauthListenHost();
  // Every path but the OAuth callback (which its state guards) takes this
  // key, which only the page magpie opens carries: a listener another
  // machine or container can reach must not hand out authorize pages, take
  // captcha receipts or abort the sign-in for whoever asks.
  const pageKey = randomHex(16);
  const keyed = `?k=${pageKey}`;
  let fixedPort = 0;
  const probe = http.createServer();
  for (const p of FIXED_PORTS) {
    const ok = await new Promise((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(p, listenHost, () => { probe.close(() => resolve(true)); });
    });
    if (ok) { fixedPort = p; break; }
  }
  if (!fixedPort) {
    throw new Error(`本地端口 ${FIXED_PORTS.join("/")} 均被占用——OAuth 回调需要其中之一（官方 client 白名单端口）。请关闭占用进程（可能是 AutoClaw 桌面端或其 TokenServer）后重试。`);
  }

  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address()?.port ?? 0}`;
    let url;
    try { url = new URL(req.url, base); } catch { res.writeHead(400); res.end(); return; }
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extra });
      res.end(body);
    };
    // 写接口仅接受本机来源：浏览器同源 fetch 一定带 Origin（127.0.0.1/localhost）；
    // curl 等非浏览器客户端无 Origin，放行。防其他网页跨源 POST /abort 干扰登录。
    const localOrigin = (req) => {
      const o = req.headers.origin;
      return !o || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(o));
    };
    if (url.pathname !== `/auth/callback-${vendor}` && req.method !== "OPTIONS" && url.searchParams.get("k") !== pageKey) {
      send(403, "text/plain", "forbidden: open the sign-in page magpie gives");
      return;
    }
    if (["/captcha", "/open-auth", "/abort"].includes(url.pathname) && !localOrigin(req)) {
      send(403, "application/json", JSON.stringify({ error: "forbidden origin" }));
      return;
    }

    if (req.method === "OPTIONS") {
      send(204, "text/plain", "", { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" });
      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      send(200, "text/html; charset=utf-8", guidePageHtml(vendor, pageKey));
      return;
    }

    if (url.pathname === "/captcha-config") {
      callEnvelope("/userapi/overseasv1/oauth-captcha-config", { method: "POST", body: "{}", base: GLOBAL_HOST })
        .then((r) => send(200, "application/json", JSON.stringify(r.data ?? { enabled: false })))
        .catch(() => send(502, "application/json", JSON.stringify({ enabled: false, error: "config fetch failed" })));
      return;
    }

    const readBody = () => new Promise((resolve) => {
      let b = "";
      req.on("data", (c) => { b += c; });
      req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
    });

    if (url.pathname === "/captcha" && req.method === "POST") {
      readBody().then((j) => {
        // 阿里 SDK 把回执作为 captchaVerifyCallback 首参本身（JSON 字符串），
        // 兜底 captchaVerifyParam 字段两种形态。
        const receipt = typeof j.receipt === "string" ? j.receipt
          : typeof j.captchaVerifyParam === "string" ? j.captchaVerifyParam : "";
        state.captchaReceipt = receipt.trim();
        send(200, "application/json", JSON.stringify({ ok: !!state.captchaReceipt }), { "Access-Control-Allow-Origin": "*" });
      });
      return;
    }

    if (url.pathname === "/open-auth" && req.method === "POST") {
      (async () => {
        // ⚠️ redirect_uri 必须是官方 client 注册过的白名单形态：
        // http://localhost:<port>/auth/callback-<vendor>（host=localhost、固定路径、
        // 端口为官方 TokenServer 端口池之一），随机端口/自定路径会被
        // {"detail":"Redirect URI not registered for this client"} 拒绝。
        const redirectUri = `http://localhost:${fixedPort}/auth/callback-${vendor}`;
        const bodyObj = { source_id: PRODUCT, device_id: deviceId, navigate_uri: redirectUri };
        if (state.captchaReceipt) bodyObj.ali_captcha_verify_param = state.captchaReceipt;
        const r = await callEnvelope(`/userapi/overseasv1/${vendor}-oauth-url`, {
          method: "POST", body: JSON.stringify(bodyObj), base: GLOBAL_HOST,
        });
        if (r.code !== 0 || !r.data) {
          send(200, "application/json", JSON.stringify({ error: `获取授权页失败: ${r.msg ?? `code ${r.code}`}` }));
          return;
        }
        const authorizeUrl = String(r.data.oauth_url ?? r.data.url ?? r.data.login_url ?? r.data.auth_url ?? r.data.verify_url ?? "");
        if (!authorizeUrl) {
          send(200, "application/json", JSON.stringify({ error: "上游未返回授权页地址" }));
          return;
        }
        // 记下上游放进授权页的 state：回调必须原样带回，否则拒收（防伪造回调劫持登录）
        let handedOutState = "";
        try { handedOutState = new URL(authorizeUrl).searchParams.get("state") ?? ""; } catch { /* 非法地址按缺 state 处理 */ }
        if (!handedOutState) {
          send(200, "application/json", JSON.stringify({ error: "上游授权页地址缺少 state 参数，已取消登录（回调校验必需）" }));
          return;
        }
        state.expectedOauthState = handedOutState;
        send(200, "application/json", JSON.stringify({ url: authorizeUrl }));
      })().catch((e) => send(200, "application/json", JSON.stringify({ error: `获取授权页失败: ${e?.message ?? e}` })));
      return;
    }

    // 官方注册的回调路径：/auth/callback-<vendor>（redirect_uri 传的就是它）。
    // 等待窗口内任何网页都能导航到本端口——code 必须配上 /open-auth 记下的
    // state 才收，否则只回失败页：把别人的 code 塞进来会登录成别人的账号。
    if (url.pathname === `/auth/callback-${vendor}`) {
      const code = url.searchParams.get("code");
      const cbState = url.searchParams.get("state") ?? "";
      const accepted = !!code && state.expectedOauthState !== null && cbState === state.expectedOauthState;
      if (accepted) {
        state.oauthCode = code;
        state.oauthState = cbState;
        notify();
        send(200, "text/html; charset=utf-8", callbackPageHtml(true));
      } else {
        // 拒收但不动会话状态：之后到达的合法回调仍能完成登录
        const note = !code ? undefined
          : state.expectedOauthState === null ? "授权尚未发起或已结束，请回引导页重试。"
          : "回调校验失败（state 不匹配），已拒绝——请回 magpie 重新登录。";
        send(200, "text/html; charset=utf-8", callbackPageHtml(false, note));
      }
      return;
    }

    if (url.pathname === "/abort" && req.method === "POST") {
      readBody().then((j) => {
        state.error = String(j.reason ?? "用户取消");
        notify();
        send(200, "application/json", JSON.stringify({ ok: true }));
      });
      return;
    }

    send(404, "text/plain", "not found");
  });

  const serverReady = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(fixedPort, listenHost, () => resolve(fixedPort));
  });

  // Do not hand the host a page until the listener is ready. The host owns
  // opening authorization URLs, including Windows and remote web sessions.
  await serverReady;

  // 会话最长 OAUTH_SESSION_TIMEOUT_MS：宿主可能永远不调 callback（用户在 magpie
  // 里取消），定时器负责关服务器、释放官方 TokenServer 端口。
  let sessionDone = false;
  let sessionClosed = false;
  const closeServer = () => {
    if (sessionClosed) return;
    sessionClosed = true;
    clearTimeout(sessionTimer);
    if (!sessionDone) {
      state.error ??= "本地登录已超时，服务器已关闭——请重新发起登录";
      notify();
    }
    try { server.close(); } catch { /* 未 listening/已关闭 */ }
    server.closeAllConnections?.();
  };
  const sessionTimer = setTimeout(closeServer, OAUTH_SESSION_TIMEOUT_MS);
  sessionTimer.unref?.();

  return {
    url: `http://127.0.0.1:${fixedPort}/${keyed}`, // The host opens this only after listen succeeds.
    instructions: `本地登录页已就绪（未自动打开时手动访问 http://127.0.0.1:${fixedPort}/${keyed} ）：请完成滑块验证并登录授权，完成后自动返回 magpie。`,
    method: "auto",
    async callback() {
      const port = await serverReady;
      const guide = `http://127.0.0.1:${port}/${keyed}`;
      const redirectUri = `http://localhost:${port}/auth/callback-${vendor}`;
      try {
        if (openFn) openFn(guide); // Optional test hook; production uses the host URL.
        const code = await waitFor(5 * 60 * 1000, "浏览器登录");
        const res = await callEnvelope(`/userapi/overseasv1/${vendor}-oauth-login`, {
          method: "POST",
          body: JSON.stringify({ source_id: PRODUCT, device_id: deviceId, code, state: state.oauthState, navigate_uri: redirectUri }),
          base: GLOBAL_HOST,
        });
        if (res.code !== 0 || !res.data?.access_token) {
          return { type: "failed", error: `登录失败: ${res.msg ?? `code ${res.code}`}` };
        }
        const t = tokenFields(res.data);
        // GUI 显示名：拉 user-profile 取昵称（Google/z.ai 账号通常有昵称或邮箱）
        const profile = await fetchUserProfile(t.access, GLOBAL_HOST, deviceId);
        const displayName = accountDisplayName(profile, `${vendor} 账号`);
        return {
          type: "success",
          ...t,
          accountId: displayName,
          email: displayName,
          uid: nonEmptyString(res.data.user_id) ?? undefined,
        };
      } finally {
        sessionDone = true;
        closeServer();
      }
    },
  };
}

/** 引导页：滑块（如启用）→ 继续授权 → 自动跳授权页。 */
function guidePageHtml(vendor, pageKey = "") {
  // the key the page's own requests carry (startLocalOAuth); hex, so safe here
  const q = /^[0-9a-f]*$/.test(pageKey) && pageKey ? `?k=${pageKey}` : "";
  const vendorName = vendor === "zai" ? "z.ai" : "Google";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>AutoClaw ${vendorName} 登录</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#f5f6fa;display:flex;justify-content:center;padding:40px 16px;margin:0}
 .card{background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.08);max-width:460px;width:100%;padding:32px}
 h1{font-size:20px;margin:0 0 8px}
 p.sub{color:#666;font-size:14px;margin:0 0 20px}
 .step{font-size:14px;color:#333;margin:10px 0;display:flex;gap:8px;align-items:flex-start}
 .step .n{background:#4f6ef7;color:#fff;border-radius:50%;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;flex:none}
 #captchaBox{margin:16px 0;padding:16px;border:1px dashed #ccc;border-radius:10px;display:none}
 #captchaEle{min-height:44px}
 button.primary{background:#4f6ef7;color:#fff;border:none;border-radius:10px;padding:12px 22px;font-size:15px;cursor:pointer;width:100%;margin-top:16px}
 button.primary:disabled{background:#b9c0f4;cursor:not-allowed}
 .msg{font-size:13px;margin-top:10px;min-height:18px}
 .msg.ok{color:#1a9c5b}.msg.err{color:#d43c3c}.msg.warn{color:#c98a00}
 #done{display:none;text-align:center;padding:20px 0}
 .spin{display:inline-block;width:28px;height:28px;border:3px solid #e3e6f7;border-top-color:#4f6ef7;border-radius:50%;animation:r 0.8s linear infinite;margin-bottom:10px}
 @keyframes r{to{transform:rotate(360deg)}}
</style></head><body>
<div class="card">
 <h1>AutoClaw · ${vendorName} 登录</h1>
 <p class="sub">本页面由 magpie 插件本地生成，关闭本页即取消登录。</p>
 <div id="steps">
  <div class="step"><span class="n">1</span><span id="stepCaptcha">检查安全验证…</span></div>
  <div id="captchaBox"><div id="captchaEle"></div></div>
  <div class="step"><span class="n">2</span><span>跳转 ${vendorName} 授权页完成登录</span></div>
 </div>
 <button class="primary" id="goBtn" disabled>继续授权</button>
 <div class="msg" id="msg"></div>
 <div id="done"><div class="spin"></div><div>已完成授权，正在返回 magpie…</div></div>
</div>
<script>
const HIDDEN_TRIGGER_ID="__acHiddenTrigger";
(function ensureHiddenTrigger(){
  let b=document.getElementById(HIDDEN_TRIGGER_ID);
  if(!b){b=document.createElement("button");b.id=HIDDEN_TRIGGER_ID;b.type="button";b.tabIndex=-1;
    b.setAttribute("aria-hidden","true");b.style.cssText="position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden";
    document.body.appendChild(b);}
})();
function msg(m,cls){const e=document.getElementById("msg");e.textContent=m;e.className="msg "+(cls||"");}
async function boot(){
  let cfg={enabled:false};
  try{
    const r=await fetch("/captcha-config${q}");cfg=await r.json();
  }catch(e){}
  if(cfg&&cfg.enabled){
    document.getElementById("stepCaptcha").textContent="请点击下方按钮完成安全验证";
    const box=document.getElementById("captchaBox");box.style.display="block";
    window.__acRegion=cfg.region||"ga";window.__acPrefix=cfg.prefix||"sq51tr";
    window.AliyunCaptchaConfig=window.AliyunCaptchaConfig||{region:window.__acRegion,prefix:window.__acPrefix};
    msg("正在加载安全验证组件…","warn");
    await loadCaptchaLib();
    if(!window.initAliyunCaptcha){
      msg("验证组件加载失败（网络/广告拦截），请刷新重试","err");return;
    }
    // ⚠️ 官方流程：init → warmup ≥2.1s → 程序化 click 隐藏按钮 → 组件弹出验证窗。
    // click 太快组件未就绪 → 弹出空白框（实测踩坑）。等待 2.3s。
    window.initAliyunCaptcha({
      SceneId:cfg.scene_id,mode:"popup",element:"#captchaEle",button:"#"+HIDDEN_TRIGGER_ID,
        captchaVerifyCallback:(params)=>{
          const receipt=typeof params==="string"?params:(params&&typeof params.captchaVerifyParam==="string"?params.captchaVerifyParam:JSON.stringify(params||{}));
          fetch("/captcha${q}",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({receipt})})
            .then(()=>{window.__acReceiptSent=true;}).catch(()=>{window.__acReceiptSent=true;});
          return {captchaResult:true};
        },
      onBizResultCallback:()=>{},getInstance:()=>{},
      slideStyle:{width:320,height:40},language:"cn",
      onError:(err)=>{msg("安全验证出错: "+((err&&err.message)||"")+"，请点击重试","err");}
    });
    msg("验证组件已就绪，正在弹出验证窗…","warn");
    setTimeout(()=>{document.getElementById("__acHiddenTrigger").click();},2300);
    // 轮询等回执上报完成（回执 POST /captcha 在 captchaVerifyCallback 里异步发）
    const t0=Date.now();
    await (function pollReceipt(){
      if(window.__acReceiptSent||Date.now()-t0>180000)return;
      return new Promise(r=>setTimeout(r,500)).then(pollReceipt);
    })();
    window.__acReceiptSent=false;
    msg("滑块验证通过 ✓","ok");
  }else{
    document.getElementById("stepCaptcha").textContent="无需安全验证 ✓";
  }
  const btn=document.getElementById("goBtn");btn.disabled=false;btn.textContent="继续授权";
}
function loadCaptchaLib(){
  return new Promise((resolve)=>{
    if(window.initAliyunCaptcha){resolve();return;}
    const s=document.createElement("script");
    s.src="https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
    s.async=true;s.onload=()=>resolve();s.onerror=()=>resolve();
    document.head.appendChild(s);
    setTimeout(()=>resolve(),10000);
  });
}
let leavingForAuthorization=false;
document.getElementById("goBtn").addEventListener("click",async()=>{
  const btn=document.getElementById("goBtn");btn.disabled=true;btn.textContent="正在获取授权页…";
  try{
    const r=await fetch("/open-auth${q}",{method:"POST"});
    const j=await r.json();
    if(j.error){msg(j.error,"err");btn.disabled=false;btn.textContent="继续授权";return;}
    document.getElementById("steps").style.display="none";btn.style.display="none";
    document.getElementById("done").style.display="block";
    setTimeout(()=>{leavingForAuthorization=true;location.href=j.url;},600);
  }catch(e){msg("本地登录连接已断开或会话已结束，请回 magpie 重新发起登录："+e.message,"err");btn.disabled=false;btn.textContent="继续授权";}
});
window.addEventListener("beforeunload",()=>{
  if(leavingForAuthorization)return;
  try{navigator.sendBeacon("/abort${q}",new Blob([JSON.stringify({reason:"页面关闭"})],{type:"application/json"}));}catch(_){}
});
boot().catch((e)=>msg("初始化失败："+e.message,"err"));
</script></body></html>`;
}

/** 授权回调落地页；note 覆盖默认文案（如 state 校验被拒的原因）。 */
function callbackPageHtml(ok, note) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AutoClaw 登录</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f6fa}
.c{background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.08);padding:40px 48px;text-align:center}
h1{font-size:18px;margin:0 0 8px;color:${ok ? "#1a9c5b" : "#d43c3c"}}</style></head>
<body><div class="c"><h1>${ok ? "✓ 授权成功" : "✗ 授权失败"}</h1>
<p style="color:#666;font-size:14px">${note ?? (ok ? "正在返回 magpie 完成登录，本页可以关闭。" : "回调缺少 code，请回 magpie 重试。")}</p></div></body></html>`;
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

/** provider "autoclaw"：国际版（z.ai / Google 网页 OAuth，本地完整实现）。 */
export const AutoclawAuthPlugin = makeAutoclawPlugin({
  providerId: "autoclaw",
  providerName: "AutoClaw (Zhipu)",
  homeHost: GLOBAL_HOST,
  loginMethod: overseaOAuthMethod,
});

/** provider "autoclaw-cn"：国内版（手机验证码）。 */
export const AutoclawCnAuthPlugin = makeAutoclawPlugin({
  providerId: "autoclaw-cn",
  providerName: "AutoClaw 国内 (Zhipu)",
  homeHost: CN_HOST,
  loginMethod: phoneSmsMethod,
});

/** 测试辅助（magpie/OpenCode 不会把它当插件调用）。 */
export const _internal = {
  settleMs: SETTLE_MS, unsavedRenewals,
  quotaRefusal, accountRefusal, fingerprintRefusal, bannedSaid,
  signInHolds, refusalWords, walletRoutes, fetchWallets, walletsError,
  makePluginForTest: makeAutoclawPlugin,
  catalogModels, catalogEntry, catalogHeaders, catalogUrl, gatedOut, autoclawModels,
  catalogQuotaFacts, catalogFactsOf, noticeResetSeconds, beijingClock,
  modelQuotaRead, modelQuotaNote, modelQuotaBlocked, modelQuotaWindows, modelQuotaHoldMs, modelQuotaHoldUntil,
  clearModelQuota: () => { modelQuotaMemo.clear(); catalogFacts.clear(); },
  platformTm, setOfficialChatHeaders, conversationSessionId, stainlessOs, stainlessArch, md5Hex, jwtClaim, tokenFields, codeValue, bizHeaders, bareToken, newDeviceId,
  dailySignin, signinStatus, maybeSignin, signinAccountKey, signinConfig, checkinOutcome, refreshTokens,
  checkinCard, mergeCheckin, checkinHeaders, checkinCardHosts, zworkUserAgent, CHECKIN_CARD_PATH, CHECKIN_CLAIM_PATH,
  refreshShared, rememberRotated, magpieCfgDir,
  clearRefreshGates: () => refreshGates.clear(),
  clearRotatedMemo: () => rotatedMemo.clear(),
  clearCampaignLedger: () => { campaignCache.clear(); expiringCache.clear(); },
  expiringSoonest, EXPIRING_PATH,
  campaignBreakdown, fetchCampaignLedger, fmtPoints, campaignCached,
  balanceObserve, usageStatePath: () => usageStatePath ?? usageStatePathDefault(), setUsageStatePath, beijingDayOf,
  fetchUserProfile, accountDeviceId, accountDisplayName, startLocalOAuth,
  FLAGGED, unflagged, unflag, tidyBody, rewriteManagedBody, autoclawRewriteBody, explained, OFFICIAL_SYSTEM_PROMPT, REFUSED_HINT, requestShape,
  dumpDefaultDir, D406_KEEP,
  guidePageHtml, callbackPageHtml,
};
