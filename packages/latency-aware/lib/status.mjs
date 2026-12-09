// The one page the local service serves: the last few orders, newest first,
// read from magpie's log. Plain HTML with no script: it is a record, not a
// dashboard, and opening it again shows whatever has been written since.

import { howLabel } from "./order.mjs"

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])

export function statusPage(orders, lang) {
  const zh = lang === "zh"
  const t = (en, cn) => (zh ? cn : en)
  const blocks = orders
    .map((order) => {
      const rows = order.seats
        .map(
          (s, i) =>
            `<tr${s.slow ? ' class="slow"' : ""}><td class="n">${i + 1}</td><td class="k">${esc(s.key)}</td><td class="h">${esc(howLabel(s.how, zh ? "zh" : "en"))}</td></tr>`,
        )
        .join("")
      return `<section class="card"><p class="when">${esc(order.at)}<span>${order.pace ? t("speed off, allowance only", "速度已关，只按额度") : t("speed first", "速度优先")}</span></p><table>${rows}</table></section>`
    })
    .join("")
  const empty = t(
    "No order recorded yet. The plugin writes one every 15 minutes once it has measured a seat.",
    "还没有记录。插件测到第一个结果后，每 15 分钟写一条。",
  )
  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t("Latency-Aware Pace: recent orders", "延迟感知额度路由：最近的排序"))}</title>
<style>
:root { color-scheme: light dark; --bg:#f4f6f8; --card:#fff; --ink:#1b2330; --muted:#5b6776; --line:#d9dfe8; }
@media (prefers-color-scheme: dark) { :root { --bg:#16181d; --card:#1e2128; --ink:#e7eaf0; --muted:#9aa4b2; --line:#2c313a; } }
* { box-sizing: border-box; }
body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font:14px/1.55 ui-sans-serif,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
main { max-width:640px; margin:0 auto; }
h1 { margin:0 0 14px; font-size:17px; letter-spacing:-.01em; }
.card { margin-bottom:14px; background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
.when { display:flex; justify-content:space-between; gap:12px; margin:0; padding:9px 14px; color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums; }
table { width:100%; border-collapse:collapse; }
td { padding:8px 14px; border-top:1px solid var(--line); vertical-align:baseline; }
td.n { width:36px; color:var(--muted); font-variant-numeric:tabular-nums; }
td.k { font-weight:600; word-break:break-all; }
td.h { color:var(--muted); text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
tr.slow td.k { color:#b03a3a; }
@media (prefers-color-scheme: dark) { tr.slow td.k { color:#ff8f8f; } }
p.empty { margin:0; padding:18px 14px; color:var(--muted); }
</style>
</head>
<body>
<main>
<h1>${esc(t("Latency-Aware Pace: recent orders", "延迟感知额度路由：最近的排序"))}</h1>
${orders.length ? blocks : `<section class="card"><p class="empty">${esc(empty)}</p></section>`}
</main>
</body>
</html>`
}