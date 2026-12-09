// The one page the local service serves: the routing's last order, read from
// the log. Server-rendered and reloaded by itself, so the sandboxed settings
// page only has to link here — no script, no fetch, nothing to trust.

import { howLabel } from "./order.mjs"

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])

export function statusPage(order, lang) {
  const zh = lang === "zh"
  const t = (en, cn) => (zh ? cn : en)
  const title = t("Latency-Aware Pace: current order", "延迟感知额度路由：当前排序")
  const rows = order
    ? order.seats
        .map(
          (s, i) =>
            `<tr${s.slow ? ' class="slow"' : ""}><td class="n">${i + 1}</td><td class="k">${esc(s.key)}</td><td class="h">${esc(howLabel(s.how, zh ? "zh" : "en"))}</td></tr>`,
        )
        .join("")
    : ""
  const empty = t(
    "No order line yet. The plugin writes one every 15 minutes once it has measured a seat.",
    "还没有排序记录。插件在测到第一个结果后，每 15 分钟写一行。",
  )
  const mode = order ? (order.pace ? t("speed is off: allowance only", "速度优先已关：只按额度") : t("speed first", "速度优先")) : ""
  const when = order && order.at ? `<span class="at">${esc(order.at)}</span>` : ""
  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="5">
<title>${esc(title)}</title>
<style>
:root { color-scheme: light dark; --bg:#f4f6f8; --card:#fff; --ink:#1b2330; --muted:#5b6776; --line:#d9dfe8; --accent:#2f6fed; }
@media (prefers-color-scheme: dark) { :root { --bg:#16181d; --card:#1e2128; --ink:#e7eaf0; --muted:#9aa4b2; --line:#2c313a; --accent:#7aa2ff; } }
* { box-sizing: border-box; }
body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font:14px/1.55 ui-sans-serif,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
main { max-width:640px; margin:0 auto; }
h1 { margin:0 0 4px; font-size:18px; letter-spacing:-.01em; }
.sub { margin:0 0 16px; color:var(--muted); font-size:12.5px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
table { width:100%; border-collapse:collapse; }
td { padding:10px 14px; border-top:1px solid var(--line); vertical-align:baseline; }
tr:first-child td { border-top:0; }
td.n { width:40px; color:var(--muted); font-variant-numeric:tabular-nums; }
td.k { font-weight:600; word-break:break-all; }
td.h { color:var(--muted); text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
tr.slow td.k { color:#b03a3a; }
@media (prefers-color-scheme: dark) { tr.slow td.k { color:#ff8f8f; } }
.aside { display:flex; justify-content:space-between; gap:12px; margin-top:12px; color:var(--muted); font-size:12.5px; }
a { color:var(--accent); }
p.empty { margin:0; padding:18px 14px; color:var(--muted); }
</style>
</head>
<body>
<main>
<h1>${esc(title)}</h1>
<p class="sub">${esc(mode)} ${when}</p>
<section class="card">${order ? `<table>${rows}</table>` : `<p class="empty">${esc(empty)}</p>`}</section>
<div class="aside"><span>${t("Reloads every 5 seconds.", "每 5 秒自动刷新。")}</span><a href="javascript:history.back()">${t("Back", "返回")}</a></div>
</main>
</body>
</html>`
}