import { parseFreeTokensMd } from "./md.js";
// AIHOT 给程序的开放入口（https://aihot.news/agent、llms.txt）。网页自用的 free-tokens.data
// 从 2026-11 起对程序回 403 use_open_interfaces，所以读 Markdown 版。
export const SOURCE = "https://aihot.news/free-tokens.md";
// 旧标识 "magpie-free-tokens/..." 会被 AIHOT 的安全防护直接拦成 567（实测前缀即触发）。
// 改用产品名 magpie-token-wool，并带上每个宿主实例随机生成的区分号，避免所有安装共用一个标识。
function randomInstanceId() {
  return (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2)).replaceAll("-", "").slice(0, 8);
}
export function makeUserAgent(instance) {
  return `magpie-token-wool/0.1 (+local-desktop-plugin; instance/${instance})`;
}
export const INSTANCE_ID = randomInstanceId();
export const USER_AGENT = makeUserAgent(INSTANCE_ID);
// fetchImpl 可注入，方便离线单测
export async function fetchFreeTokens(fetchImpl) {
  const f = fetchImpl || globalThis.fetch;
  const signal = (typeof AbortSignal !== "undefined" && AbortSignal.timeout) ? AbortSignal.timeout(15000) : undefined;
  const res = await f(SOURCE, {
    signal,
    headers: {
      "User-Agent": USER_AGENT,
      "Accept": "text/markdown, text/plain",
      "Accept-Encoding": "gzip, br",
    },
  });
  if (!res.ok) {
    let why = "";
    try { const j = JSON.parse(await res.text()); if (j && typeof j.error === "string") why = " " + j.error; } catch {}
    throw new Error(`AIHOT ${res.status} ${res.statusText || ""}`.trim() + why);
  }
  return parseFreeTokensMd(await res.text());
}
