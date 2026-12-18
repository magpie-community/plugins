const params = new URLSearchParams(location.search);
const tokens = new URLSearchParams(location.hash.slice(1));
const lang = (params.get("lang") || navigator.language || "zh").toLowerCase();
const en = lang.startsWith("en");

const HTML = document.documentElement;
if (params.get("theme") === "dark") HTML.dataset.theme = "dark";
for (const [key, value] of tokens) {
  if (/^[a-zA-Z]+$/.test(key) && typeof value === "string" && value.length < 200) {
    HTML.style.setProperty(`--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, value);
  }
}

const T = {
  tidy: en ? "Tidy" : "整理",
  tabFindings: en ? "Checkup" : "体检",
  tabCleanup: en ? "Clean up" : "清理",
  tabInventory: en ? "Inventory" : "清单",
  rescan: en ? "Run the checkup again" : "重新体检",
  justNow: en ? "checked just now" : "刚刚检查",
  free: en ? "local checks, no token spent" : "本地检查不花 token",
  scanning: en ? "Checking…" : "正在体检…",
  clean: en ? "All clean" : "很干净",
  problems: (n) => (en ? `${n} problem${n === 1 ? "" : "s"}` : `${n} 个问题`),
  suggestions: (n) => (en ? `${n} suggestion${n === 1 ? "" : "s"}` : `${n} 条建议`),
  catProblems: en ? "Needs a look" : "需要处理",
  catProblemsSub: (n) => (n ? (en ? "the first few:" : "") : en ? "nothing pending" : "没有待处理的"),
  catCleanup: en ? "Can be cleaned" : "可以清理",
  catCleanupSub: (n, size) => (n ? (en ? `${n} item(s) · ${size} to the trash` : `${n} 项 · ${size} 可移到回收站`) : en ? "nothing to clean up" : "没有可清理的"),
  catSuggestions: en ? "Small suggestions" : "建议",
  catSuggestionsSub: (n) => (n ? (en ? "low priority, safe to ignore" : "不影响使用，可以忽略") : en ? "no advice" : "没有建议"),
  writing: en ? "Findings" : "发现",
  cleanup: en ? "Clean up" : "清理",
  cleanupMeta: (n) => (en ? `${n} item(s) that an agent left behind` : `agent 留下的 ${n} 项东西`),
  cleanupNone: en ? "Nothing to clean up." : "没有可清理的东西。",
  inventory: en ? "Inventory" : "清单",
  inventoryMeta: (n) => (en ? `${n} thing(s) counted` : `共 ${n} 件在册`),
  kinds: { cache: en ? "cache" : "缓存", session: en ? "session" : "会话", version: en ? "old version" : "旧版本", worktree: "worktree", tool: en ? "unused tool" : "闲置工具" },
  all: en ? "All" : "全选",
  none: en ? "None" : "全不选",
  picked: (n, size) => (en ? `${n} item(s) · ${size}` : `已选 ${n} 项 · ${size}`),
  move: en ? "Move to the trash" : "移到回收站",
  askMove: (n, size) =>
    en
      ? `Move ${n} item(s) (${size}) into ~/.config/magpie/.tidy/trash/? Nothing is deleted; a move can be undone.`
      : `把 ${n} 项（${size}）挪进 ~/.config/magpie/.tidy/trash/？不会删除，想恢复可以搬回来。`,
  nothingPicked: en ? "Tick something first." : "先勾选要清的。",
  more: (n) => (en ? `show ${n} more` : `还有 ${n} 条`),
  less: en ? "show less" : "收起",
  plugins: en ? "Plugins" : "插件",
  providers: en ? "Providers" : "供应商",
  mcp: "MCP",
  skills: en ? "Skills" : "技能",
  disk: en ? "Disk" : "磁盘",
  working: en ? "Working…" : "处理中…",
  fixed: (n) => (en ? `${n} change(s) saved.` : `已改动 ${n} 处。`),
  failed: (m) => (en ? `Failed: ${m}` : `失败：${m}`),
  unreachable: en ? "Cannot reach the Tidy server." : "连不上整理的本地服务。",
  apply: en ? "Apply fix" : "应用修改",
  applied: en ? "Applied" : "已修改",
  ignore: en ? "Ignore" : "忽略",
  unignore: en ? "Undo ignore" : "不再忽略",
  backupHint: en ? "The file is backed up before the change; it can be undone." : "改之前会备份原文件，随时可以撤销。",
  items: (n) => (en ? `${n} item(s)` : `${n} 项`),
  noFindings: en ? "Checked and found nothing wrong." : "没有发现问题，这台机器挺干净。",
  gatewayLogs: en ? "Gateway conversations" : "网关对话记录",
  backups: en ? "Backup files" : "备份文件",
};

const $ = (id) => document.getElementById(id);
const pick = (value) => (value && typeof value === "object" ? value[lang] || value.zh || value.en || "" : String(value || ""));
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const mb = (bytes) => {
  if (!bytes) return "0 B";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
};

const api = (path) => new URL(`api/${path}`, location.href).href;
let report = globalThis.__TIDY__?.report ?? null;
let token = globalThis.__TIDY__?.token ?? "";
let busy = false;
const applied = new Set();
const dismissed = new Set();
const open = new Set();
const picked = new Set();

function toast(text) {
  const box = $("toast");
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, 3600);
}

function labels() {
  $("brand").textContent = T.tidy;
  $("rescan").title = T.rescan;
  $("writing-title").textContent = T.writing;
  $("none").textContent = T.noFindings;
  $("cleanup-head").textContent = T.cleanup;
  $("cleanup-none").textContent = T.cleanupNone;
  $("inv-head").textContent = T.inventory;
  $("inv-plugins").textContent = T.plugins;
  $("inv-providers").textContent = T.providers;
  $("inv-mcp").textContent = T.mcp;
  $("inv-skills").textContent = T.skills;
  $("inv-disk").textContent = T.disk;
  $("pick-go").textContent = T.move;
  document.title = T.tidy;
}

const severity = (f) => f.severity === "high" || f.severity === "medium";

function stats() {
  const findings = report?.findings ?? [];
  const problems = findings.filter(severity);
  const suggestions = findings.filter((f) => !severity(f));
  const items = report?.inventory?.cleanup?.items ?? [];
  const bytes = items.reduce((n, i) => n + i.size, 0);
  return { problems, suggestions, items, bytes };
}

function renderHero() {
  const { problems, suggestions } = stats();
  const visibleProblems = problems.filter((f) => !applied.has(f.id) && !dismissed.has(f.id)).length;
  $("headline").textContent = !problems.length && !suggestions.length
    ? T.clean
    : `${T.problems(visibleProblems)} · ${T.suggestions(suggestions.length - suggestions.filter((f) => dismissed.has(f.id)).length)}`;
  const when = report?.at ? new Date(report.at).toLocaleString(lang) : T.justNow;
  $("meta").textContent = `${when} · ${T.free}`;
}

const NS = "http://www.w3.org/2000/svg";
function icon(paths) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

function renderCategories() {
  const { problems, suggestions, items, bytes } = stats();
  const host = $("categories");
  const rows = [
    {
      glyph: icon(["M10 17s-5.5-3.3-5.5-7.8A5.5 5.5 0 0 1 10 3.7a5.5 5.5 0 0 1 5.5 5.5C15.5 13.7 10 17 10 17Z", "M7.6 9.6h4.8M10 7.2v4.8"]),
      title: T.catProblems,
      sub: problems.length ? problems.slice(0, 3).map((f) => pick(f.title)).join(en ? ", " : "、") : T.catProblemsSub(0),
      count: problems.filter((f) => !applied.has(f.id) && !dismissed.has(f.id)).length,
      go: "findings",
    },
    {
      glyph: icon(["M4 6h12l-1 10H5L4 6Z", "M3 6h14M8 6V4h4v2"]),
      title: T.catCleanup,
      sub: T.catCleanupSub(items.length, mb(bytes)),
      count: items.length,
      go: "cleanup",
    },
    {
      glyph: icon(["M10 3.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z", "M10 6.5v4l2.6 1.6"]),
      title: T.catSuggestions,
      sub: T.catSuggestionsSub(suggestions.length),
      count: suggestions.filter((f) => !dismissed.has(f.id)).length,
      go: "findings",
    },
  ];
  host.replaceChildren(
    ...rows.map((r) => {
      const btn = el("button", "group-row");
      btn.type = "button";
      const glyph = el("span", "glyph");
      glyph.append(r.glyph);
      const text = el("span", "gtext");
      text.append(el("span", "gtitle", r.title), el("span", "gsub", r.sub));
      const count = el("span", `gcount${r.count ? "" : " zero"}`, r.count ? String(r.count) : "—");
      btn.append(glyph, text, count, el("span", "chev", "›"));
      btn.addEventListener("click", () => show(r.go));
      return btn;
    }),
  );
}

function evidence(f) {
  const list = el("ul", "evidence");
  if (f.items?.length > 5) list.classList.add("more");
  for (const item of f.items ?? []) {
    const li = el("li");
    li.append(el("span", "gutter", "·"), el("span", "l", item.label || ""), el("span", "x", item.extra || ""));
    if (item.path) li.title = item.path;
    list.append(li);
  }
  const wrap = el("div");
  wrap.append(list);
  if ((f.items?.length ?? 0) > 5) {
    const toggle = el("button", null, T.more(f.items.length - 5));
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const opened = list.classList.toggle("open");
      toggle.textContent = opened ? T.less : T.more(f.items.length - 5);
    });
    const row = el("div", "more-row");
    row.append(toggle);
    wrap.append(row);
  }
  return wrap;
}

function findingRow(f) {
  const item = el("article", `finding ${severity(f) ? "problem" : "suggest"}`);
  if (applied.has(f.id)) item.classList.add("done");
  if (open.has(f.id)) item.classList.add("open");

  const row = el("button", "finding-row");
  row.type = "button";
  const main = el("span", "finding-main");
  const sub = f.items?.length ? `${T.items(f.items.length)} · ${f.items[0].label || ""}${f.items[0].extra ? ` ${f.items[0].extra}` : ""}` : "";
  main.append(el("span", "finding-title", pick(f.title)), el("span", "finding where", sub));
  row.append(el("span", "chev", "›"), el("span", "dot"), main);
  if (applied.has(f.id)) row.append(el("span", "finding-state", `✓ ${T.applied}`));
  row.addEventListener("click", () => {
    if (open.has(f.id)) open.delete(f.id);
    else open.add(f.id);
    renderFindings();
  });

  const body = el("div", "finding-body");
  body.append(el("p", "finding-detail", pick(f.detail)));
  if (f.items?.length) body.append(evidence(f));
  const actions = el("div", "actions");
  if (f.fix && !applied.has(f.id) && !dismissed.has(f.id)) {
    const apply = el("button", "btn primary", T.apply);
    apply.type = "button";
    apply.addEventListener("click", () => runFix(f, apply));
    actions.append(apply);
  }
  const ignore = el("button", "btn", dismissed.has(f.id) ? T.unignore : T.ignore);
  ignore.type = "button";
  ignore.addEventListener("click", () => {
    if (dismissed.has(f.id)) dismissed.delete(f.id);
    else dismissed.add(f.id);
    render();
  });
  actions.append(ignore);
  body.append(actions);
  if (f.fix && !applied.has(f.id) && !dismissed.has(f.id)) body.append(el("p", "hint", T.backupHint));

  item.append(row);
  if (open.has(f.id)) item.append(body);
  return item;
}

function renderFindings() {
  const findings = report?.findings ?? [];
  const order = [...findings].sort((a, b) => {
    const sa = severity(a) ? 0 : 1;
    const sb = severity(b) ? 0 : 1;
    if (sa !== sb) return sa - sb;
    const da = dismissed.has(a.id) ? 1 : 0;
    const db = dismissed.has(b.id) ? 1 : 0;
    return da - db;
  });
  $("none").hidden = order.length > 0;
  $("cards").replaceChildren(...order.map(findingRow));
  const { problems, suggestions } = stats();
  $("writing-count").textContent = `${T.problems(problems.filter((f) => !applied.has(f.id) && !dismissed.has(f.id)).length)} · ${T.suggestions(suggestions.filter((f) => !dismissed.has(f.id)).length)}`;
}

async function runFix(f, button) {
  if (busy) return;
  busy = true;
  button.disabled = true;
  const before = button.textContent;
  button.textContent = T.working;
  try {
    const res = await fetch(api("fix"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-tidy-token": token },
      body: JSON.stringify({
        kind: f.fix.kind,
        items: f.items,
        name: f.id === "log-bloat" ? "gateway-conversations" : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(pick(data.message) || res.statusText);
    if (data.ok === false) toast(pick(data.message) || T.failed(""));
    else {
      applied.add(f.id);
      toast(T.fixed(data.changed?.length || 0));
    }
    if (data.report) {
      report = data.report;
      render();
    }
  } catch (error) {
    toast(T.failed(error.message));
  } finally {
    busy = false;
    button.disabled = false;
    button.textContent = before;
  }
}

function cleanupRow(item) {
  const row = el("label", "pick-row");
  const box = el("input");
  box.type = "checkbox";
  box.checked = picked.has(item.path);
  box.addEventListener("change", () => {
    if (box.checked) picked.add(item.path);
    else picked.delete(item.path);
    pickBar();
  });
  const main = el("div", "pick-main");
  const title = el("div", "pick-title");
  title.append(el("span", "label", item.label), el("span", "chip", T.kinds[item.kind] || item.kind));
  const ctx = [item.where, item.when].filter(Boolean).join(" · ");
  if (ctx) main.append(title, el("p", "pick-where", ctx), el("p", "pick-why", pick(item.why)));
  else main.append(title, el("p", "pick-why", pick(item.why)));
  const meta = el("div", "pick-meta");
  meta.append(el("span", null, mb(item.size)));
  if (item.ageDays != null) meta.append(el("span", null, en ? `${item.ageDays} days` : `${item.ageDays} 天`));
  row.append(box, main, meta);
  row.title = item.path || "";
  return row;
}

function pickBar() {
  const rows = (report?.inventory?.cleanup?.items || []).filter((i) => picked.has(i.path));
  const bar = $("pick-bar");
  bar.hidden = rows.length === 0;
  $("pick-text").textContent = T.picked(rows.length, mb(rows.reduce((n, i) => n + i.size, 0)));
}

function renderCleanup() {
  const items = report?.inventory?.cleanup?.items ?? [];
  const host = $("cleanup-list");
  host.replaceChildren();
  $("cleanup-none").hidden = items.length > 0;
  $("cleanup-meta").textContent = `${T.cleanupMeta(items.length)} · ${mb(items.reduce((n, i) => n + i.size, 0))}`;
  $("badge-cleanup").hidden = !items.length;
  $("badge-cleanup").textContent = String(items.length);
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.tool)) groups.set(item.tool, []);
    groups.get(item.tool).push(item);
  }
  for (const [tool, list] of groups) {
    const block = el("section", "tool-group");
    const head = el("div", "group-head");
    const bytes = list.reduce((n, i) => n + i.size, 0);
    head.append(el("h2", null, tool), el("span", "count", `${list.length} · ${mb(bytes)}`));
    const all = el("button", "btn", list.every((i) => picked.has(i.path)) ? T.none : T.all);
    all.type = "button";
    all.addEventListener("click", () => {
      const on = !list.every((i) => picked.has(i.path));
      for (const i of list) {
        if (on) picked.add(i.path);
        else picked.delete(i.path);
      }
      renderCleanup();
    });
    head.append(all);
    const box = el("div", "picks");
    for (const item of list.slice().sort((a, b) => b.size - a.size)) box.append(cleanupRow(item));
    block.append(head, box);
    host.append(block);
  }
  pickBar();
}

function rows(target, entries) {
  target.replaceChildren(
    ...entries.map(([key, ...rest]) => {
      const li = el("li");
      li.append(el("span", "k", key));
      for (const [i, value] of rest.entries()) {
        if (i === rest.length - 1 && rest.length > 1) li.append(el("span", "tag", value));
        else if (i === 0) li.append(el("span", "v", value));
      }
      return li;
    }),
  );
}

function renderInventory() {
  const inv = report.inventory;
  renderHero();
  $("inv-meta").textContent = T.inventoryMeta(inv.plugins.total + inv.providers.length + inv.mcp.length + inv.skills.library);

  const plugins = inv.plugins.rows
    .slice()
    .sort((a, b) => Number(b.size) - Number(a.size))
    .map((r) => [r.name, `${r.version || "—"}${r.off ? " · off" : ""}`, r.size ? `${Math.round(r.size / 1e6)} MB` : ""]);
  $("count-plugins").textContent = `${inv.plugins.total}`;
  rows($("rows-plugins"), plugins);

  const providers = inv.providers
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => [p.id, `${p.keys} key${p.keys === 1 ? "" : "s"}${p.off ? " · off" : ""}`, p.models ? `${p.models} models` : ""]);
  $("count-providers").textContent = `${inv.providers.length}`;
  rows($("rows-providers"), providers);

  const mcp = inv.mcp.map((m) => [m.name, m.transport, m.plugin ? m.plugin.split("/").pop() : m.agents.join(", ")]);
  $("count-mcp").textContent = `${inv.mcp.length}`;
  rows($("rows-mcp"), mcp);

  const skills = inv.skills.dirs.map((d) => [d.agent, `${d.count} ${en ? "dirs" : "个目录"}`, d.dir]);
  $("count-skills").textContent = `${inv.skills.library}`;
  rows($("rows-skills"), [["magpie library", `${inv.skills.library}`, ""], ...skills].filter((r) => r[0]));

  rows($("rows-disk"), [
    [T.gatewayLogs, `${inv.disk.conversationsMB} MB`, `${inv.disk.conversationFiles} ${en ? "files" : "个文件"}`],
    [T.backups, `${inv.disk.backups.length} ${en ? "files" : "份"}`],
  ]);
}

function render() {
  if (!report) return;
  renderHero();
  renderCategories();
  renderFindings();
  renderCleanup();
  renderInventory();
}

function show(tab) {
  for (const button of document.querySelectorAll("[data-tab]")) button.classList.toggle("on", button.dataset.tab === tab);
  $("findings").hidden = tab !== "findings";
  $("cleanup").hidden = tab !== "cleanup";
  $("inventory").hidden = tab !== "inventory";
}

async function load() {
  const button = $("rescan");
  button.classList.add("spin");
  try {
    const res = await fetch(api("report"), { headers: { "x-tidy-token": token } });
    if (!res.ok) throw new Error(res.statusText);
    report = await res.json();
    render();
  } catch (error) {
    toast(`${T.unreachable} ${error.message}`);
  } finally {
    button.classList.remove("spin");
  }
}

for (const button of document.querySelectorAll("[data-tab]")) {
  button.addEventListener("click", () => show(button.dataset.tab));
}

$("pick-go").addEventListener("click", async () => {
  const rowsToMove = (report?.inventory?.cleanup?.items || []).filter((i) => picked.has(i.path));
  if (!rowsToMove.length) return toast(T.nothingPicked);
  const size = mb(rowsToMove.reduce((n, i) => n + i.size, 0));
  if (!confirm(T.askMove(rowsToMove.length, size))) return;
  $("pick-go").disabled = true;
  try {
    const res = await fetch(api("fix"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-tidy-token": token },
      body: JSON.stringify({ kind: "trash-files", items: rowsToMove.map((i) => ({ path: i.path })) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(pick(data.message) || res.statusText);
    toast(T.fixed(data.changed?.length || 0));
    picked.clear();
    if (data.report) {
      report = data.report;
      render();
    } else await load();
  } catch (error) {
    toast(T.failed(error.message));
  } finally {
    $("pick-go").disabled = false;
  }
});

$("rescan").addEventListener("click", load);
labels();
if (report) render();
else load();
