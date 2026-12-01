// The site's own free channel monitor is a sample of an upstream, not a test
// from this device and not evidence that every model in that group works.
const labels = {
  operational: ["🟢", "可用"], degraded: ["🟡", "响应缓慢"],
  failed: ["🔴", "异常"], error: ["🔴", "异常"], unknown: ["⚪", "未知"],
};
const text = value => typeof value === "string" ? value.trim().slice(0, 160) : "";
const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const state = value => Object.hasOwn(labels, value) ? value : "unknown";

export function parseMonitors(payload) {
  if (!Array.isArray(payload?.items)) throw new Error("官网监测格式改变");
  return payload.items.filter(item => item && typeof item === "object").map(item => ({
    groupId: Number.isInteger(item.group_id) && item.group_id > 0 ? item.group_id : null,
    groupName: text(item.group_name),
    name: text(item.name),
    checkedAt: Number.isFinite(Date.parse(item.last_checked_at)) ? Date.parse(item.last_checked_at) : null,
    availability: finite(item.availability_7d) <= 100 ? finite(item.availability_7d) : null,
    probes: [
      { model: text(item.primary_model), status: state(item.primary_status), latency: finite(item.primary_latency_ms) },
      ...(Array.isArray(item.extra_models) ? item.extra_models : []).filter(item => item && typeof item === "object")
        .map(item => ({ model: text(item.model), status: state(item.status), latency: finite(item.latency_ms) })),
    ].filter(probe => probe.model),
  }));
}

function clock(at, timeZone) {
  if (!at) return "时间未知";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).format(at);
  } catch { return new Date(at).toISOString(); }
}

export function monitorWindow(group, snapshot, timeZone = "Asia/Shanghai", now = Date.now()) {
  // An exact group id or name is required. Never assign a healthy Claude
  // channel to an unrelated Claude group just because its model matches.
  const monitors = (snapshot?.items || []).filter(item =>
    item.groupId !== null ? item.groupId === group.id : !!item.groupName && item.groupName === group.name);
  const name = `官网监测 · ${group.name}`;
  if (!monitors.length) return {
    name, display: snapshot?.error ? "⚪ 暂时无法读取官网监测" : "⚪ 官网未提供此分组的监测", aside: true,
  };
  const stale = !!snapshot.error || now - snapshot.fetchedAt > 5 * 60000
    || monitors.some(item => !item.checkedAt || now - item.checkedAt > 5 * 60000);
  const probes = monitors.flatMap(item => item.probes);
  const worst = probes.some(probe => ["failed", "error"].includes(probe.status)) ? "error"
    : probes.some(probe => probe.status === "degraded") ? "degraded"
    : probes.length && probes.every(probe => probe.status === "operational") ? "operational" : "unknown";
  const [dot, label] = stale ? ["⚪", "已过期"] : labels[worst];
  const availability = monitors.map(item => item.availability).filter(value => value !== null);
  const latest = Math.min(...monitors.map(item => item.checkedAt || 0));
  return {
    name,
    display: `${dot} ${label} · ${probes.map(probe =>
      `${probe.model} ${stale ? labels[probe.status][1] + "（历史）" : labels[probe.status][1]}${probe.latency !== null ? ` ${Math.round(probe.latency)}ms` : ""}`
    ).join(" / ") || "无监测样本"}${availability.length ? ` · 7天 ${Math.min(...availability).toFixed(2)}%` : ""}`
      + ` · ${clock(latest, timeZone)}${snapshot.error ? " · 读取失败，保留上次记录" : ""}`,
    aside: true,
  };
}

export function monitorSummary(groups, snapshot, now = Date.now()) {
  const rows = groups.map(group => monitorWindow(group, snapshot, "Asia/Shanghai", now));
  const states = [["🔴", "异常"], ["🟡", "缓慢"], ["🟢", "可用"], ["⚪", "未知/过期"]];
  return {
    name: "官网连通性",
    display: states.map(([dot, label]) => [dot, label, rows.filter(row => row.display.startsWith(dot)).length])
      .filter(([, , count]) => count).map(([dot, label, count]) => `${dot}${label} ${count}`).join(" · ") || "⚪ 暂无渠道",
    aside: true,
  };
}
