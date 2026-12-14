"use strict";

const statusNames = { "进行中": "working", "待验证": "pending", "已完成": "done", "持续优化": "ongoing" };
const agentNames = new Map([
  ["codex", "Codex"], ["claude", "Claude"], ["claude-code", "Claude Code"], ["opencode", "OpenCode"],
  ["gemini", "Gemini"], ["cursor", "Cursor"], ["dsh", "DSH"], ["pi", "Pi"], ["aider", "Aider"],
]);
const batchSize = 40;
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function sessionsFrom(data) {
  const rows = [];
  for (const item of Array.isArray(data) ? data : []) {
    if (typeof item?.title !== "string" || !item.title || typeof item.agent !== "string" || !item.agent
      || typeof item.key !== "string" || !item.key || !Number.isFinite(item.updatedAt)) continue;
    const time = new Date(item.updatedAt);
    if (Number.isNaN(time.getTime())) continue;
    const kind = item.kind === "subagent" ? "subagent" : "main";
    const label = kind === "subagent" && typeof item.label === "string" ? item.label.trim() : "";
    const status = Object.hasOwn(statusNames, item.status) ? item.status : "未分类";
    const prefix = "(" + status + ") ";
    const title = item.title.startsWith(prefix) ? item.title.slice(prefix.length) || item.title : item.title;
    const agentName = agentNames.get(item.agent) || item.agent;
    const id = item.key.slice(0, 8);
    const search = [title, item.agent, agentName, id, label, status, kind === "subagent" ? "子任务" : "主任务"]
      .join(" ").toLowerCase();
    rows.push({ key: item.key, agent: item.agent, agentName, id, title, label, status, kind, time, search });
  }
  return rows.sort((a, b) => b.time - a.time);
}

function filterSessions(rows, { agent, kind, query, status }) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const counts = new Map();
  const matches = [];
  for (const row of rows) {
    if ((agent && agent !== row.agent) || (kind && kind !== row.kind)
      || !words.every((word) => row.search.includes(word))) continue;
    counts.set("", (counts.get("") || 0) + 1);
    counts.set(row.status, (counts.get(row.status) || 0) + 1);
    if (!status || status === row.status) matches.push(row);
  }
  return { counts, matches };
}

function mount() {
  const get = (id) => document.getElementById(id);
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const agent = get("agent"), kind = get("kind"), search = get("search"), list = get("sessions");
  const tabs = new Map();
  let sessions = [], selected = "", limit = batchSize;
  let snapshot, agentSignature, loading = false, timer;
  let visible = globalThis.magpie?.visible !== false;

  function showRow(row) {
    const li = make("li");
    li.dataset.status = statusNames[row.status] || "";
    const status = make("span", row.status, "status");
    const source = make("span", row.agentName, "source");
    if (row.kind === "subagent") source.append(make("span", "↳ " + (row.label || "子任务"), "child"));
    const time = make("time", dateFormat.format(row.time));
    time.dateTime = row.time.toISOString();
    time.title = row.time.toLocaleString("zh-CN");
    li.append(status, make("strong", row.title), source, make("small", row.id), time);
    return li;
  }

  function render() {
    const query = search.value.trim();
    const { matches, counts } = filterSessions(sessions, { agent: agent.value, kind: kind.value, query, status: selected });
    for (const [status, button] of tabs) {
      button.setAttribute("aria-pressed", String(status === selected));
      button.lastElementChild.textContent = counts.get(status) || 0;
    }
    get("filters").hidden = !sessions.length;
    get("reset").hidden = !(agent.value || kind.value || query || selected);
    get("result").textContent = matches.length + " 个会话，按最近更新排序";
    get("empty").hidden = matches.length > 0;
    if (!matches.length) {
      get("message").textContent = sessions.length ? "没有匹配的会话" : "从第一条新对话开始";
      get("hint").textContent = sessions.length
        ? "调整关键词或清除筛选，查看其他会话。"
        : "在已接入 Magpie 的 Codex 或 Claude Code 里发一条消息。收到回复后，这里会自动显示会话标题和进度。安装前的记录不会导入。";
    }
    list.hidden = !matches.length;
    list.replaceChildren(...matches.slice(0, limit).map(showRow));
    get("more").hidden = matches.length <= limit;
    get("more").textContent = "显示更多（还有 " + Math.max(matches.length - limit, 0) + " 个）";
  }

  function filter() {
    limit = batchSize;
    render();
  }
  for (const status of ["", ...Object.keys(statusNames)]) {
    const button = make("button", status || "全部");
    button.type = "button";
    button.dataset.status = statusNames[status] || "";
    button.append(make("span"));
    button.addEventListener("click", () => { selected = status; filter(); });
    tabs.set(status, button);
    get("statuses").append(button);
  }
  search.addEventListener("input", filter);
  agent.addEventListener("change", filter);
  kind.addEventListener("change", filter);
  get("reset").addEventListener("click", () => {
    agent.value = kind.value = search.value = selected = "";
    filter();
    search.focus();
  });
  get("more").addEventListener("click", () => { limit += batchSize; render(); });

  function apply(data) {
    const current = JSON.stringify(data);
    if (current === snapshot) return;
    snapshot = current;
    sessions = sessionsFrom(data);
    const names = [...new Set(sessions.map((row) => row.agent))].sort();
    const signature = JSON.stringify(names);
    if (signature !== agentSignature) {
      const previous = agent.value;
      agent.replaceChildren(new Option("全部 Agent", ""), ...names.map((name) => new Option(agentNames.get(name) || name, name)));
      if (names.includes(previous)) agent.value = previous;
      agentSignature = signature;
    }
    render();
  }

  // Magpie disallows fetch. Reload only the plugin's local snapshot script, never the iframe.
  function refresh() {
    clearTimeout(timer);
    if (loading || !visible || document.hidden) return;
    loading = true;
    get("refresh").setAttribute("aria-busy", "true");
    const script = document.createElement("script");
    globalThis.smartTitleSessions = undefined;
    script.src = "sessions.generated.js?t=" + Date.now();
    function finish(ok) {
      script.remove();
      loading = false;
      get("refresh").removeAttribute("aria-busy");
      const rows = globalThis.smartTitleSessions;
      const valid = ok && Array.isArray(rows);
      const notice = get("notice");
      notice.hidden = valid || (!ok && !sessions.length);
      notice.textContent = sessions.length ? "暂时无法更新，当前显示上次读取的会话。" : "无法读取会话，请检查插件目录并刷新。";
      if (valid) apply(rows);
      else if (snapshot === undefined) apply([]);
      if (visible && !document.hidden) timer = setTimeout(refresh, valid ? 15000 : 30000);
    }
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.append(script);
  }
  get("refresh").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", refresh);
  globalThis.magpie?.onVisibility?.((shown) => { visible = shown !== false; refresh(); });
  refresh();
}

if (typeof document !== "undefined") mount();
