import { parseFreeTokensMd } from "./md.js";
// AIHOT 给程序的开放入口（https://aihot.news/agent、llms.txt）。网页自用的 free-tokens.data
// 从 2026-11 起对程序回 403 use_open_interfaces，所以读 Markdown 版。
export const SOURCE = "https://aihot.news/free-tokens.md";
// AIHOT 的 566/567 拦截按产品名生效，且官方明确要求「不要改 User-Agent、不要伪装浏览器」。
// 所以 UA 保持诚实的产品名；被拦时按"数据源不可用"处理，等 AIHOT 明确答复再动接口/UA。
// fetchImpl 可注入，方便离线单测
export async function fetchFreeTokens(fetchImpl) {
  const f = fetchImpl || globalThis.fetch;
  const signal = (typeof AbortSignal !== "undefined" && AbortSignal.timeout) ? AbortSignal.timeout(15000) : undefined;
  const res = await f(SOURCE, {
    signal,
    headers: {
      "User-Agent": "magpie-free-tokens/0.1 (+local-desktop-plugin)",
      "Accept": "text/markdown, text/plain",
      "Accept-Encoding": "gzip, br",
    },
  });
  if (!res.ok) {
    let why = "", requestId = "";
    try {
      const j = JSON.parse(await res.text());
      if (j && typeof j.error === "string") why = " " + j.error;
      if (j && typeof j.requestId === "string" && j.requestId) requestId = j.requestId;
    } catch {}
    // Bun 对非标准状态码 567 给 statusText "Unknown Status"，滤掉以免日志出现噪声
    const st = res.statusText && res.statusText !== "Unknown Status" ? " " + res.statusText : "";
    const err = new Error(`AIHOT ${res.status}${st}` + why + (requestId ? ` (requestId ${requestId})` : ""));
    // 页面要分清"拦下了"和"连不上"：566/567 是 AIHOT 按产品名拦本插件，稍后重试也读不到
    err.status = res.status;
    if (requestId) err.requestId = requestId;
    throw err;
  }
  return parseFreeTokensMd(await res.text());
}
