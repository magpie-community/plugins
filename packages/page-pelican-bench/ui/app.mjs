import { DEFAULT_PROMPT, previewDocument } from "./core.mjs";

const $ = (id) => document.getElementById(id);
const dom = Object.fromEntries([
  "notice", "notice-message", "notice-action", "refresh-models", "model-total", "connection-state",
  "model-search", "selection-count", "select-visible", "clear-models", "model-list", "request-mode", "run-form", "prompt",
  "reset-prompt", "prompt-count", "concurrency", "timeout", "start-button", "start-label", "cancel-button",
  "round-status", "run-progress", "progress-text", "round-duration", "progress-bar", "results-empty",
  "result-list", "result-template", "preview-modal", "modal-title", "modal-mount", "close-modal",
  "retry-failed-button", "monitor-status", "monitor-toggle", "monitor-error", "monitor-error-text",
  "monitor-reconnect", "monitor-schedule", "monitor-dirty", "monitor-confirm", "monitor-confirm-text",
  "monitor-confirm-enable", "monitor-confirm-cancel", "monitor-config-details", "monitor-selection-summary",
  "monitor-use-selected", "monitor-search", "monitor-selection-count", "monitor-select-visible",
  "monitor-clear-models", "monitor-model-list", "monitor-missing", "monitor-missing-text",
  "monitor-remove-missing", "monitor-interval", "monitor-use-parameters", "monitor-draft-parameters",
  "monitor-draft-prompt", "monitor-save", "monitor-saved-summary", "monitor-saved-prompt",
  "monitor-stop-button", "monitor-health-count", "monitor-health", "monitor-history-count", "monitor-history",
].map((id) => [id, $(id)]));

const requestedTheme = new URLSearchParams(location.search).get("theme");
document.documentElement.dataset.theme = ["light", "dark"].includes(requestedTheme)
  ? requestedTheme : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

// Kept in this document's memory only. Never put the API credential in URLs,
// localStorage, model output, or an artwork iframe.
const token = document.querySelector('meta[name="pelican-token"]')?.content || "";
const selected = new Set();
const monitorSelected = new Set();
const cards = new Map();
const previewUrls = new Map();
const terminalStatuses = new Set(["completed", "no-artwork", "timeout", "failed", "cancelled"]);
const retryableStatuses = new Set(["failed", "timeout", "no-artwork", "cancelled"]);
const statuses = { queued: "排队中", running: "生成中", completed: "已完成", "no-artwork": "无可预览作品", timeout: "已超时", failed: "调用失败", cancelled: "已停止" };
const numberFormat = new Intl.NumberFormat("zh-CN");
let models = [];
let modelError = "";
let loadingModels = false;
let modelsLoaded = false;
let hasState = false;
let authExpired = false;
let starting = false;
let retrying = false;
let cancelling = false;
let refreshing = false;
let stateRevision = 0;
let monitorRevision = 0;
let stateConnectionError = false;
let monitorConnectionError = false;
let monitorLoaded = false;
let monitorBusy = false;
let monitorSaved = false;
let monitorError = "";
let monitorHealthSignature = "";
let monitorHistorySignature = "";
let monitorConfirmSignature = "";
let monitorDraftParameters = { prompt: DEFAULT_PROMPT, concurrency: 3, timeoutMs: 600_000 };
let monitor = { config: { enabled: false, models: [], intervalMs: 3_600_000, ...monitorDraftParameters }, nextRunAt: null, running: false, lastError: null, skipped: 0, history: [], health: [] };
let pollTimer;
let state = { id: null, running: false, startedAt: null, endedAt: null, records: [] };
let activeJob = null;
let noticeScope = "";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function notice(message, tone = "error", scope = "action", retry = null) {
  noticeScope = scope;
  dom.notice.hidden = false;
  dom.notice.dataset.tone = tone;
  dom["notice-message"].textContent = message;
  dom["notice-action"].hidden = !retry;
  dom["notice-action"].textContent = authExpired ? "重新加载页面" : "重新连接";
  dom["notice-action"].onclick = retry;
}

function clearNotice(scope) {
  if (scope && noticeScope !== scope) return;
  dom.notice.hidden = true;
  dom["notice-action"].onclick = null;
  noticeScope = "";
}

class APIError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

async function api(path, body) {
  if (authExpired) throw new APIError("页面凭证已失效，请重新打开插件页面。", 403);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`./api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "x-pelican-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    if (response.status === 403) {
      authExpired = true;
      clearTimeout(pollTimer);
      notice("插件页面凭证已失效，请重新打开「鹈鹕骑车」页；本页不会自动重新发起模型调用。", "error", "auth", () => location.reload());
      updateLocks();
    }
    if (!response.ok) throw new APIError(result?.error || `插件请求失败（${response.status}）。`, response.status);
    if (!result || typeof result !== "object") throw new APIError("插件返回了无法识别的数据，请重新连接。");
    return result;
  } catch (error) {
    if (error instanceof APIError) throw error;
    throw new APIError(error.name === "AbortError" ? "连接插件服务超时，请重新连接。" : "暂时无法连接插件服务，请确认 Magpie 和插件宿主仍在运行。");
  } finally { clearTimeout(timer); }
}

function locked() { return authExpired || starting || retrying || monitorBusy || state.running || stateConnectionError; }

function monitorConfigLocked() { return locked() || monitorBusy || !monitorLoaded; }

function updateLocks() {
  const isLocked = locked();
  dom["model-search"].disabled = isLocked || !modelsLoaded;
  dom["refresh-models"].disabled = isLocked || loadingModels;
  dom["select-visible"].disabled = isLocked || !models.length;
  dom["clear-models"].disabled = isLocked || !selected.size;
  for (const id of ["prompt", "reset-prompt", "concurrency", "timeout"]) dom[id].disabled = isLocked;
  for (const input of dom["model-list"].querySelectorAll('input[type="checkbox"]')) input.disabled = isLocked;
  for (const row of dom["model-list"].querySelectorAll(".model-row")) row.classList.toggle("is-locked", isLocked);
  dom["start-button"].disabled = isLocked || !hasState || !modelsLoaded || !selected.size || !dom.prompt.value.trim();
  dom["start-label"].textContent = starting ? "正在启动…" : state.running ? "本轮正在生成…" : selected.size ? `开始测试 · ${selected.size} 个模型` : "先选择模型";
  dom["cancel-button"].hidden = !state.running;
  dom["cancel-button"].disabled = cancelling || authExpired;
  dom["cancel-button"].textContent = cancelling ? "正在请求停止…" : "停止本轮测试";
  const retryable = state.records.filter((row) => retryableStatuses.has(row.status)).length;
  dom["retry-failed-button"].hidden = !retryable;
  dom["retry-failed-button"].disabled = isLocked || monitorBusy || !hasState;
  dom["retry-failed-button"].textContent = retrying ? "正在重试…" : `重试失败模型 · ${retryable} 个`;
  for (const card of cards.values()) card["retry-model-button"].disabled = isLocked || monitorBusy || !retryableStatuses.has(card.row.status);
  const count = dom["selection-count"];
  count.replaceChildren(document.createTextNode("已选 "), element("b", "", selected.size), document.createTextNode(" 个"));
  updateMonitorLocks();
}

function matchingModels() {
  const query = dom["model-search"].value.trim().toLocaleLowerCase();
  return models.filter((model) => !query || `${model.name} ${model.id} ${model.provider}`.toLocaleLowerCase().includes(query));
}

function changeSelection(items, checked) {
  if (locked()) return;
  let limited = false;
  for (const model of items) {
    if (!checked) selected.delete(model.id);
    else if (selected.has(model.id) || selected.size < 64) selected.add(model.id);
    else limited = true;
  }
  if (limited) notice("每轮最多选择 64 个模型；已保留前 64 个选项。", "info", "selection");
  else clearNotice("selection");
  renderModels();
}

function renderModels() {
  dom["model-total"].textContent = modelsLoaded ? `${models.length} 个` : "—";
  const connection = dom["connection-state"];
  connection.dataset.state = loadingModels ? "loading" : modelError ? "error" : "ready";
  connection.querySelector("span").textContent = loadingModels ? "正在读取 Magpie 模型目录…" : modelError ? "模型目录暂不可用" : "模型来自 Magpie 当前网关目录";
  const list = dom["model-list"];
  list.replaceChildren();
  if (loadingModels && !models.length) {
    list.append(element("p", "list-message", "正在加载模型…"));
  } else if (modelError && !models.length) {
    const message = element("p", "list-message", modelError);
    const retry = element("button", "text-button", "重新读取模型");
    retry.type = "button";
    retry.disabled = locked();
    retry.addEventListener("click", loadModels);
    message.append(retry);
    list.append(message);
  } else {
    const visible = matchingModels();
    const groups = new Map();
    for (const model of visible) {
      if (!groups.has(model.provider)) groups.set(model.provider, []);
      groups.get(model.provider).push(model);
    }
    if (!visible.length) list.append(element("p", "list-message", models.length ? "没有匹配的模型，试试其他关键词。" : "Magpie 暂未提供可用模型，请检查网关配置后刷新。"));
    for (const [provider, items] of groups) {
      const section = element("section", "provider-group");
      const header = element("div", "provider-heading");
      const label = element("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      const count = items.filter((model) => selected.has(model.id)).length;
      checkbox.checked = count === items.length;
      checkbox.indeterminate = count > 0 && count < items.length;
      checkbox.disabled = locked();
      checkbox.setAttribute("aria-label", `选择 ${provider} 下当前可见的全部模型`);
      checkbox.addEventListener("change", () => changeSelection(items, checkbox.checked));
      label.append(checkbox, element("span", "provider-label", provider));
      header.append(label, element("span", "provider-count", `${items.length}`));
      section.append(header);
      for (const model of items) {
        const row = element("label", `model-row${selected.has(model.id) ? " is-selected" : ""}${locked() ? " is-locked" : ""}`);
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = selected.has(model.id);
        input.disabled = locked();
        input.setAttribute("aria-label", `选择模型 ${model.name}`);
        input.addEventListener("change", () => changeSelection([model], input.checked));
        const text = element("span", "model-label");
        text.append(element("span", "model-name", model.name));
        if (model.name !== model.id) text.append(element("span", "model-id", model.id));
        row.append(input, text);
        section.append(row);
      }
      list.append(section);
    }
  }
  updateLocks();
}

async function loadModels() {
  if (loadingModels || authExpired) return;
  loadingModels = true;
  modelError = "";
  renderModels();
  try {
    const result = await api("models");
    if (!Array.isArray(result.models)) throw new APIError("模型目录格式不正确，请刷新重试。");
    models = result.models.filter((model) => typeof model?.id === "string" && typeof model?.name === "string" && typeof model?.provider === "string");
    dom["request-mode"].textContent = result.requestMode === "responses"
      ? "请求方式：中性 Responses · Pelican 客户端；单轮生成，不执行本机工具。"
      : result.requestMode === "chat" ? "请求方式：中性 Chat Completions · Pelican 客户端（默认）。"
        : "请求方式：自定义网关；请核对服务端配置。";
    modelsLoaded = true;
    if (!state.running) {
      const known = new Set(models.map((model) => model.id));
      for (const id of selected) if (!known.has(id)) selected.delete(id);
    }
  } catch (error) {
    modelError = error.message;
    dom["request-mode"].textContent = "暂未能确认请求方式；请重新连接。";
    if (models.length && !authExpired) notice(`${error.message} 当前仍显示上一次读取的模型目录。`, "error", "models", loadModels);
  } finally {
    loadingModels = false;
    renderModels();
    renderMonitorModels();
  }
}

function duration(startedAt, endedAt) {
  if (!Number.isFinite(startedAt)) return "尚未开始";
  const seconds = Math.max(0, ((Number.isFinite(endedAt) ? endedAt : Date.now()) - startedAt) / 1000);
  return seconds < 60 ? `${seconds < 10 ? seconds.toFixed(1) : Math.floor(seconds)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
}

async function makePreview(previewId, name) {
  // A random capability, never model text, is the only dynamic URL segment.
  if (!/^[a-f\d]{48}$/i.test(previewId || "")) return null;
  if (!previewUrls.has(previewId)) {
    previewUrls.set(previewId, (async () => {
      const response = await fetch(`./preview/${encodeURIComponent(previewId)}/payload`, {
        credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("作品预览已过期，请重新打开当前轮次。");
      const artwork = await response.json();
      // A data: URL has no Magpie page capability in document.URL/baseURI and
      // needs no nested navigation through the host's frame-ancestors policy.
      return `data:text/html;charset=utf-8,${encodeURIComponent(previewDocument(artwork))}`;
    })().catch((error) => { previewUrls.delete(previewId); throw error; }));
  }
  const url = await previewUrls.get(previewId);
  const frame = document.createElement("iframe");
  frame.className = "preview-frame";
  frame.title = `${name} 生成的鹈鹕骑车动画`;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.src = url;
  return frame;
}

function closeModal() {
  if (typeof dom["preview-modal"].close === "function") dom["preview-modal"].close();
  else dom["preview-modal"].removeAttribute("open");
  dom["preview-modal"].classList.remove("is-fallback");
  dom["modal-mount"].replaceChildren();
  delete dom["preview-modal"].dataset.previewId;
}

async function enlarge(row) {
  const job = state.id;
  const attempt = row.attempt;
  const previewId = row.previewId;
  try {
    const frame = await makePreview(row.previewId, row.model.name);
    if (!frame || state.id !== job || !state.records.some((current) => current.model.id === row.model.id && current.attempt === attempt && current.previewId === previewId)) return;
    dom["preview-modal"].dataset.previewId = previewId;
    dom["modal-title"].textContent = row.model.name;
    dom["modal-mount"].replaceChildren(frame);
    if (typeof dom["preview-modal"].showModal === "function") dom["preview-modal"].showModal();
    else {
      dom["preview-modal"].setAttribute("open", "");
      dom["preview-modal"].classList.add("is-fallback");
    }
  } catch (error) { notice(error.message || "预览暂不可用，可展开原文检查。", "error", "preview"); }
}

async function enlargeMonitorArtwork(row) {
  try {
    const result = await api(`monitor/artwork?model=${encodeURIComponent(row.model.id)}`);
    if (!result?.artwork || !["html", "svg"].includes(result.artwork.kind) || typeof result.artwork.code !== "string") {
      throw new APIError("没有读到已保存的鹈鹕作品。");
    }
    const frame = document.createElement("iframe");
    frame.className = "preview-frame";
    frame.title = `${row.model.name || row.model.id} 最近一次完整鹈鹕作品`;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.src = `data:text/html;charset=utf-8,${encodeURIComponent(previewDocument(result.artwork))}`;
    dom["modal-title"].textContent = `${row.model.name || row.model.id} · 最近完整作品`;
    dom["modal-mount"].replaceChildren(frame);
    if (typeof dom["preview-modal"].showModal === "function") dom["preview-modal"].showModal();
    else {
      dom["preview-modal"].setAttribute("open", "");
      dom["preview-modal"].classList.add("is-fallback");
    }
  } catch (error) { notice(error.message || "已保存作品暂不可用。", "error", "preview"); }
}

function createCard(row, index) {
  const fragment = dom["result-template"].content.cloneNode(true);
  const root = fragment.querySelector(".result-card");
  const card = { root, index, job: state.id, row, attempt: row.attempt ?? 1, previewId: null, outputAttempted: false, outputLoaded: false, outputLoading: false };
  for (const name of ["result-provider", "result-name", "result-model-id", "status-pill", "artwork-placeholder", "placeholder-symbol", "placeholder-title", "placeholder-caption", "preview-mount", "result-time", "result-length", "result-attempt", "enlarge-button", "result-warning", "result-retry-row", "retry-model-button", "raw-details", "raw-summary-note", "raw-hint", "raw-output", "raw-retry"]) card[name] = root.querySelector(`.${name}`);
  card["enlarge-button"].addEventListener("click", () => enlarge(card.row));
  card["retry-model-button"].addEventListener("click", () => retryModels([card.index]));
  card["raw-details"].addEventListener("toggle", () => { if (card["raw-details"].open) loadOutput(card); });
  card["raw-retry"].addEventListener("click", () => { card.outputAttempted = false; loadOutput(card); });
  dom["result-list"].append(fragment);
  return card;
}

async function loadOutput(card) {
  if (!terminalStatuses.has(card.row.status) || card.outputAttempted || card.outputLoading || card.outputLoaded || authExpired) return;
  card.outputAttempted = true;
  card.outputLoading = true;
  card["raw-hint"].hidden = false;
  card["raw-hint"].textContent = "正在读取原始输出…";
  card["raw-retry"].hidden = true;
  const attempt = card.attempt;
  try {
    const query = new URLSearchParams({ job: card.job, index: String(card.index) });
    const result = await api(`output?${query}`);
    if (state.id !== card.job || card.attempt !== attempt || !card.root.isConnected) return;
    if (typeof result.output !== "string") throw new APIError("没有读到完整的原始输出。");
    card.outputLoaded = true;
    card["raw-output"].textContent = result.output;
    card["raw-output"].hidden = !result.output;
    card["raw-hint"].hidden = !!result.output;
    card["raw-hint"].textContent = "该模型没有返回文本。";
  } catch (error) {
    if (state.id !== card.job || card.attempt !== attempt || !card.root.isConnected) return;
    card["raw-hint"].textContent = error.message;
    card["raw-retry"].hidden = authExpired;
  } finally { if (card.attempt === attempt) card.outputLoading = false; }
}

function updateCard(card, row) {
  const attempt = row.attempt ?? 1;
  if (card.attempt !== attempt) {
    // Retrying deliberately keeps the job id. Both cached data and in-flight
    // async reads must be scoped to this row's attempt, not only to the job.
    if (card.previewId) previewUrls.delete(card.previewId);
    if (dom["preview-modal"].dataset.previewId === card.previewId) closeModal();
    card.attempt = attempt;
    card.previewId = null;
    card.outputAttempted = false;
    card.outputLoaded = false;
    card.outputLoading = false;
    card["preview-mount"].replaceChildren();
    card["raw-output"].textContent = "";
    card["raw-output"].hidden = true;
    card["raw-hint"].hidden = false;
    card["raw-hint"].textContent = "本次重试完成后可查看原文；旧输出已清空。";
    card["raw-retry"].hidden = true;
  }
  card.row = row;
  card.root.dataset.status = row.status;
  card["result-provider"].textContent = row.model.provider;
  card["result-name"].textContent = row.model.name;
  card["result-model-id"].textContent = row.model.id === row.model.name ? "" : row.model.id;
  card["status-pill"].textContent = statuses[row.status] || "未知状态";
  card["status-pill"].dataset.status = row.status;
  card["result-time"].textContent = duration(row.startedAt, row.endedAt);
  const length = Number.isFinite(row.outputLength) ? row.outputLength : 0;
  card["result-length"].textContent = `${numberFormat.format(length)} 字符`;
  card["result-attempt"].textContent = `重试 ${Math.max(0, attempt - 1)} 次`;
  card["result-retry-row"].hidden = !retryableStatuses.has(row.status);
  card["retry-model-button"].disabled = locked() || monitorBusy;
  card["raw-summary-note"].textContent = terminalStatuses.has(row.status) ? "仅展开时读取" : "生成完成后可查看";
  const warning = [...new Set([row.error, row.artwork?.error].filter((value) => typeof value === "string" && value))].join(" ");
  card["result-warning"].textContent = warning;
  card["result-warning"].hidden = !warning;
  const canPreview = row.status === "completed" && !!row.artwork?.kind && /^[a-f\d]{48}$/i.test(row.previewId || "");
  card["enlarge-button"].disabled = !canPreview;
  if (canPreview) {
    // Do not recreate a completed frame on each poll: that restarts its animation.
    if (card.previewId !== row.previewId) {
      card.previewId = row.previewId;
      const previewId = row.previewId;
      card["preview-mount"].replaceChildren(element("p", "list-message", "正在准备隔离预览…"));
      makePreview(row.previewId, row.model.name).then((frame) => {
        if (frame && card.job === state.id && card.attempt === attempt && card.previewId === previewId && card.root.isConnected) card["preview-mount"].replaceChildren(frame);
      }).catch((error) => {
        if (card.job === state.id && card.attempt === attempt && card.previewId === previewId && card.root.isConnected) card["preview-mount"].replaceChildren(element("p", "list-message", error.message || "预览暂不可用"));
      });
    }
    card["preview-mount"].hidden = false;
    card["artwork-placeholder"].hidden = true;
  } else {
    card["preview-mount"].hidden = true;
    card["artwork-placeholder"].hidden = false;
    const content = {
      queued: ["·", "正在排队", "有空闲并发位后自动开始"],
      running: ["", "模型正在创作中", "等待完整输出后，再展示动画"],
      completed: ["◇", "已生成作品", "隔离预览暂不可用，请查看原始输出"],
      "no-artwork": ["◇", "没有完整的 HTML / SVG", "已保留原始输出，展开即可检查"],
      timeout: ["◷", "等待已超时", "该模型已停止等待，其他模型不受影响"],
      failed: ["!", "本次调用失败", "可查看下方错误和原始输出"],
      cancelled: ["–", "已按请求停止", "本轮不会再启动该模型的新请求"],
    }[row.status] || ["?", "状态暂不可用", "请重新连接插件服务"];
    card["placeholder-symbol"].textContent = content[0];
    card["placeholder-title"].textContent = content[1];
    card["placeholder-caption"].textContent = content[2];
  }
  if (card["raw-details"].open) loadOutput(card);
}

function renderState(next) {
  if (!next || !Array.isArray(next.records) || typeof next.running !== "boolean" || !(next.id === null || typeof next.id === "string")) throw new APIError("测试状态格式不正确，请重新连接。");
  const wasRunning = state.running;
  state = next;
  hasState = true;
  if (activeJob !== next.id) {
    activeJob = next.id;
    cards.clear();
    previewUrls.clear();
    dom["result-list"].replaceChildren();
    closeModal();
  }
  // A scheduled round must not overwrite the user's independent manual roster.
  next.records.forEach((row, index) => {
    if (!cards.has(index)) cards.set(index, createCard(row, index));
    updateCard(cards.get(index), row);
  });
  const total = next.records.length;
  const ended = next.records.filter((row) => terminalStatuses.has(row.status)).length;
  const active = next.records.filter((row) => row.status === "running").length;
  const queued = next.records.filter((row) => row.status === "queued").length;
  const works = next.records.filter((row) => row.status === "completed").length;
  dom["results-empty"].hidden = !!total;
  dom["run-progress"].hidden = !total;
  const sourceLabel = next.source === "scheduled" ? "巡检 · " : next.source === "retry" ? "重试 · " : "";
  dom["round-status"].textContent = next.running ? `${sourceLabel}${ended} / ${total} 已结束` : total ? `${sourceLabel}本轮已结束` : "等待出发";
  dom["round-status"].classList.toggle("is-running", next.running);
  const progressText = next.running ? `${active} 个生成中 · ${queued} 个排队 · ${works} 份作品已就绪` : `${ended} 个模型已结束 · ${works} 份可预览作品`;
  if (dom["progress-text"].textContent !== progressText) dom["progress-text"].textContent = progressText;
  dom["round-duration"].textContent = `总耗时 ${duration(next.startedAt, next.endedAt)}`;
  dom["progress-bar"].max = total || 1;
  dom["progress-bar"].value = ended;
  if (wasRunning !== next.running) renderModels();
  else updateLocks();
  if (next.error && !authExpired) notice(String(next.error), "error", "run");
}

function currentMonitorDraft() {
  return { enabled: false, models: [...monitorSelected], intervalMs: Number(dom["monitor-interval"].value) * 60_000, ...monitorDraftParameters };
}

function configKey(config) {
  return JSON.stringify({ models: [...config.models].sort(), intervalMs: config.intervalMs, prompt: config.prompt, concurrency: config.concurrency, timeoutMs: config.timeoutMs });
}

function monitorDirty() {
  return monitorLoaded && configKey(currentMonitorDraft()) !== configKey(monitor.config);
}

function adoptMonitorDraft(config) {
  monitorSelected.clear();
  for (const id of config.models) monitorSelected.add(id);
  dom["monitor-interval"].value = String(config.intervalMs / 60_000);
  monitorDraftParameters = { prompt: config.prompt, concurrency: config.concurrency, timeoutMs: config.timeoutMs };
}

function dateTime(value) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(value);
}

function parameterSummary(config) {
  return `每 ${numberFormat.format(config.intervalMs / 60_000)} 分钟 · ${config.models.length} 个模型 · 并发 ${config.concurrency} · 单模型超时 ${config.timeoutMs / 60_000} 分钟`;
}

function updateMonitorLocks() {
  const configLocked = monitorConfigLocked();
  const dirty = monitorDirty();
  const intervalValid = dom["monitor-interval"].checkValidity();
  const known = new Set(models.map((model) => model.id));
  const missing = [...monitorSelected].filter((id) => !known.has(id));
  for (const id of ["monitor-search", "monitor-select-visible", "monitor-clear-models", "monitor-use-selected", "monitor-use-parameters", "monitor-interval", "monitor-remove-missing"]) dom[id].disabled = configLocked;
  dom["monitor-search"].disabled ||= !modelsLoaded;
  dom["monitor-use-selected"].disabled ||= !selected.size;
  dom["monitor-select-visible"].disabled ||= !models.length;
  dom["monitor-clear-models"].disabled ||= !monitorSelected.size;
  for (const input of dom["monitor-model-list"].querySelectorAll('input[type="checkbox"]')) input.disabled = configLocked;
  dom["monitor-save"].disabled = configLocked || !modelsLoaded || !intervalValid || !!missing.length || !monitorDraftParameters.prompt.trim();
  // Pausing remains possible during a live round and preserves the local draft.
  // Enabling is a separate action, permitted only for an already saved config.
  dom["monitor-toggle"].disabled = authExpired || monitorBusy || !monitorLoaded || (!monitor.config.enabled && (locked() || !monitorSaved || dirty || !modelsLoaded || !monitor.config.models.length));
  dom["monitor-toggle"].textContent = monitorBusy ? "正在更新…" : monitor.config.enabled ? "暂停定时巡检" : "开启定时巡检";
  dom["monitor-toggle"].title = !monitor.config.enabled && dirty ? "先保存修改，再确认开启" : !monitorSaved ? "请先保存至少一个巡检模型" : "";
  dom["monitor-confirm-enable"].disabled = authExpired || locked() || !monitorLoaded || dirty || !monitorSaved || monitor.config.enabled;
  dom["monitor-confirm-cancel"].disabled = monitorBusy;
  dom["monitor-stop-button"].hidden = !state.running;
  dom["monitor-stop-button"].disabled = cancelling || authExpired;
  dom["monitor-stop-button"].textContent = cancelling ? "正在请求停止…" : "停止本轮";
  dom["monitor-selection-count"].textContent = `巡检已选 ${monitorSelected.size} 个`;
  dom["monitor-dirty"].hidden = !dirty;
  dom["monitor-selection-summary"].textContent = `${monitorSelected.size} 个模型${dirty ? " · 未保存" : ""}`;
  const draft = currentMonitorDraft();
  dom["monitor-draft-parameters"].textContent = `并发 ${draft.concurrency} · 单模型超时 ${draft.timeoutMs / 60_000} 分钟 · 题目 ${numberFormat.format(draft.prompt.length)} 字符`;
  dom["monitor-draft-prompt"].textContent = draft.prompt;
  if (dirty || (monitorConfirmSignature && monitorConfirmSignature !== configKey(monitor.config))) {
    dom["monitor-confirm"].hidden = true;
    monitorConfirmSignature = "";
  }
}

function matchingMonitorModels() {
  const query = dom["monitor-search"].value.trim().toLocaleLowerCase();
  return models.filter((model) => !query || `${model.name} ${model.id} ${model.provider}`.toLocaleLowerCase().includes(query));
}

function changeMonitorSelection(items, checked) {
  if (monitorConfigLocked()) return;
  let limited = false;
  for (const model of items) {
    if (!checked) monitorSelected.delete(model.id);
    else if (monitorSelected.has(model.id) || monitorSelected.size < 64) monitorSelected.add(model.id);
    else limited = true;
  }
  if (limited) notice("巡检名单最多选择 64 个模型；已保留前 64 个选项。", "info", "monitor-selection");
  else clearNotice("monitor-selection");
  renderMonitorModels();
}

function renderMonitorModels() {
  const list = dom["monitor-model-list"];
  list.replaceChildren();
  const visible = matchingMonitorModels();
  if (!modelsLoaded && !models.length) list.append(element("p", "list-message", modelError || "正在加载 Magpie 模型目录…"));
  else if (!visible.length) list.append(element("p", "list-message", models.length ? "没有匹配的巡检模型。" : "当前模型目录为空，请检查网关后刷新。"));
  const groups = new Map();
  for (const model of visible) {
    if (!groups.has(model.provider)) groups.set(model.provider, []);
    groups.get(model.provider).push(model);
  }
  for (const [provider, items] of groups) {
    const section = element("section", "provider-group");
    section.append(element("div", "provider-heading", provider));
    for (const model of items) {
      const row = element("label", `model-row${monitorSelected.has(model.id) ? " is-selected" : ""}`);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = monitorSelected.has(model.id);
      input.setAttribute("aria-label", `巡检模型 ${model.name}`);
      input.addEventListener("change", () => changeMonitorSelection([model], input.checked));
      const text = element("span", "model-label");
      text.append(element("span", "model-name", model.name));
      if (model.name !== model.id) text.append(element("span", "model-id", model.id));
      row.append(input, text);
      section.append(row);
    }
    list.append(section);
  }
  const known = new Set(models.map((model) => model.id));
  const missing = modelsLoaded ? [...monitorSelected].filter((id) => !known.has(id)) : [];
  dom["monitor-missing"].hidden = !missing.length;
  dom["monitor-missing-text"].textContent = missing.length ? `以下已配置模型不在当前 Magpie 目录：${missing.join("、")}。请移除或等待目录恢复后再保存。` : "";
  updateMonitorLocks();
}

function monitorResultNode(row, checkedAt) {
  const root = element("div", "monitor-record");
  const head = element("div", "monitor-record-head");
  const model = row.model || {};
  const hasWarning = row.status === "completed" && !!row.error;
  const pill = element("span", "status-pill", hasWarning ? "作品存在警告" : statuses[row.status] || "未知状态");
  pill.dataset.status = row.status;
  pill.dataset.warning = String(hasWarning);
  head.append(element("span", "monitor-record-model", model.name || model.id || "未知模型"), pill);
  root.append(head, element("p", "monitor-record-meta", `${model.provider || "未知提供方"} · ${model.id || ""} · ${dateTime(checkedAt ?? row.endedAt ?? row.startedAt)}`));
  // Errors and all model-supplied values are data, never HTML.
  if (row.error) root.append(element("p", "monitor-record-error", String(row.error)));
  if (row.lastArtwork && typeof model.id === "string") {
    const savedAt = Number.isFinite(row.lastArtwork.savedAt) ? dateTime(row.lastArtwork.savedAt) : "时间未知";
    root.append(element("p", "monitor-record-meta", `最近完整作品：${savedAt} · 仅保存鹈鹕 HTML/SVG`));
    const view = element("button", "text-button monitor-record-artwork", "查看最近鹈鹕作品");
    view.type = "button";
    view.addEventListener("click", () => { void enlargeMonitorArtwork(row); });
    root.append(view);
  }
  return root;
}

function renderMonitorRecords() {
  const health = Array.isArray(monitor.health) ? monitor.health : [];
  const history = Array.isArray(monitor.history) ? [...monitor.history].sort((a, b) => b.startedAt - a.startedAt).slice(0, 50) : [];
  dom["monitor-health-count"].textContent = `${health.length} 个`;
  dom["monitor-history-count"].textContent = `${history.length} / 50`;
  const healthSignature = JSON.stringify(health);
  if (healthSignature !== monitorHealthSignature) {
    monitorHealthSignature = healthSignature;
    dom["monitor-health"].replaceChildren(...(health.length ? health.map((row) => monitorResultNode(row, row.checkedAt)) : [element("p", "list-message", "还没有巡检记录。") ]));
  }
  const historySignature = JSON.stringify(history);
  if (historySignature !== monitorHistorySignature) {
    monitorHistorySignature = historySignature;
    dom["monitor-history"].replaceChildren();
    if (!history.length) dom["monitor-history"].append(element("p", "list-message", "开启后才会按间隔开始首轮巡检。"));
    for (const round of history) {
      const details = element("details", "monitor-record monitor-round");
      details.append(element("summary", "", `${dateTime(round.startedAt)} · ${Number.isFinite(round.endedAt) ? duration(round.startedAt, round.endedAt) : "进行中"} · 成功作品 ${round.success || 0} · 未成功 ${round.failed || 0}`));
      const results = element("div", "monitor-round-results");
      for (const row of Array.isArray(round.results) ? round.results : []) results.append(monitorResultNode(row));
      if (!results.childNodes.length) results.append(element("p", "micro-note", "本轮暂无模型明细。"));
      details.append(results);
      dom["monitor-history"].append(details);
    }
  }
}

function renderMonitor(next, { resetDraft = false } = {}) {
  const config = next?.config;
  if (!config || typeof config.enabled !== "boolean" || !Array.isArray(config.models) || config.models.some((id) => typeof id !== "string") || !Number.isFinite(config.intervalMs) || typeof config.prompt !== "string" || !Number.isFinite(config.concurrency) || !Number.isFinite(config.timeoutMs) || typeof next.running !== "boolean" || !Array.isArray(next.health) || !Array.isArray(next.history)) throw new APIError("巡检状态格式不正确，请重新连接。");
  const preserveDraft = monitorLoaded && monitorDirty() && !resetDraft;
  monitor = next;
  monitorLoaded = true;
  monitorSaved = config.models.length > 0;
  if (!preserveDraft) adoptMonitorDraft(config);
  monitorError = "";
  renderMonitorStatus();
  renderMonitorModels();
  renderMonitorRecords();
  updateLocks();
}

function renderMonitorStatus() {
  const status = dom["monitor-status"];
  status.textContent = !monitorLoaded ? "未连接" : monitor.running ? "本轮巡检中" : monitor.config.enabled ? "已开启" : "已暂停";
  status.dataset.state = monitor.running ? "running" : monitor.config.enabled ? "enabled" : "paused";
  const history = monitor.history || [];
  const latest = history.reduce((last, row) => !last || row.startedAt > last.startedAt ? row : last, null);
  dom["monitor-schedule"].textContent = monitorLoaded ? `${monitor.config.enabled ? `下次执行：${dateTime(monitor.nextRunAt)}` : "未来巡检已暂停"} · 最近运行：${latest ? dateTime(latest.startedAt) : "暂无"}${monitor.running ? " · 当前轮仍在运行" : ""}${monitor.skipped ? ` · 忙碌跳过 ${monitor.skipped} 次` : ""}` : "巡检状态暂不可用，将自动尝试重新连接。";
  const errors = [monitorError, monitor.lastError].filter((error) => typeof error === "string" && error);
  dom["monitor-error"].hidden = !errors.length;
  dom["monitor-error-text"].textContent = [...new Set(errors)].join(" ");
  dom["monitor-reconnect"].hidden = authExpired || !monitorError;
  dom["monitor-saved-summary"].textContent = monitorLoaded ? `${parameterSummary(monitor.config)}${monitorSaved ? "" : " · 尚未保存巡检名单，不能开启"}` : "正在读取已保存配置…";
  dom["monitor-saved-prompt"].hidden = !monitorLoaded;
  dom["monitor-saved-prompt"].textContent = monitor.config.prompt;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (authExpired) return;
  const active = state.running || monitor.running || monitor.config.enabled;
  const recovering = stateConnectionError || monitorConnectionError || !hasState || !monitorLoaded;
  // Idle reads detect changes from another page without submitting model work.
  const delay = active || recovering ? document.hidden ? 10_000 : active ? 2000 : 3000 : document.hidden ? 60_000 : 15_000;
  pollTimer = setTimeout(refreshAll, delay);
}

async function refreshState() {
  if (authExpired) return;
  const revision = stateRevision;
  try {
    const next = await api("state");
    if (revision !== stateRevision) return;
    renderState(next);
    stateConnectionError = false;
    updateLocks();
    clearNotice("connection");
  } catch (error) {
    if (revision !== stateRevision) return;
    stateConnectionError = true;
    updateLocks();
    if (!authExpired) notice(`${error.message}${state.running ? " 服务端可能仍在生成；请勿重复点击开始。" : ""}`, "error", "connection", reconnect);
  }
}

async function refreshMonitor() {
  if (authExpired) return;
  const revision = monitorRevision;
  try {
    const next = await api("monitor");
    if (revision !== monitorRevision) return;
    renderMonitor(next);
    monitorConnectionError = false;
  } catch (error) {
    if (revision !== monitorRevision) return;
    monitorConnectionError = true;
    if (!authExpired) {
      monitorError = `${error.message} 巡检状态会自动重连，编辑中的名单会保留。`;
      renderMonitorStatus();
    }
  }
}

async function refreshAll() {
  if (authExpired || refreshing) return;
  if (starting || retrying || monitorBusy) { schedulePoll(); return; }
  refreshing = true;
  clearTimeout(pollTimer);
  try { await Promise.allSettled([refreshState(), refreshMonitor()]); }
  finally { refreshing = false; schedulePoll(); }
}

async function reconnect() {
  if (authExpired) return;
  await Promise.allSettled([loadModels(), refreshAll()]);
}

async function retryModels(requestedIndices) {
  if (locked() || !hasState || !state.id) return;
  const indices = [...new Set(requestedIndices)].filter((index) => Number.isInteger(index) && retryableStatuses.has(state.records[index]?.status));
  if (!indices.length) return;
  stateRevision++;
  retrying = true;
  clearNotice();
  updateLocks();
  try {
    renderState(await api("retry", { job: state.id, indices }));
    schedulePoll();
  } catch (error) {
    if (!authExpired) {
      // Recover a lost response / conflict by reading, never by repeating POST.
      await refreshState();
      notice(error.status === 409 ? `${error.message} 已接回当前轮次，不会重复重试。` : `${error.message} 已查询当前状态，不会自动重复调用。`, error.status === 409 ? "info" : "error", "action", reconnect);
      schedulePoll();
    }
  } finally { retrying = false; updateLocks(); schedulePoll(); }
}

async function toggleMonitor(enabled) {
  if (authExpired || monitorBusy || !monitorLoaded) return;
  if (enabled && (locked() || !monitorSaved || monitorDirty() || !monitor.config.models.length || monitorConfirmSignature !== configKey(monitor.config))) return;
  monitorRevision++;
  monitorBusy = true;
  updateLocks();
  try {
    renderMonitor(await api("monitor/toggle", { enabled }));
    dom["monitor-confirm"].hidden = true;
    monitorConfirmSignature = "";
    notice(enabled ? "定时巡检已开启；首轮将在一个完整间隔后执行，不会立即调用模型。" : "已暂停未来巡检；当前轮次不会因此停止，编辑中的修改已保留。", "info", "monitor-action");
  } catch (error) {
    if (!authExpired) {
      await refreshMonitor();
      notice(`${error.message} 已尝试读取巡检状态，不会自动重复提交启停。`, "error", "monitor-action", reconnect);
    }
  } finally { monitorBusy = false; updateLocks(); schedulePoll(); }
}

dom.prompt.value = DEFAULT_PROMPT;
function promptChanged() {
  dom["prompt-count"].textContent = `${numberFormat.format(dom.prompt.value.length)} 字符`;
  updateLocks();
}
promptChanged();
dom.prompt.addEventListener("input", promptChanged);
dom["reset-prompt"].addEventListener("click", () => { if (!locked()) { dom.prompt.value = DEFAULT_PROMPT; promptChanged(); } });
dom["model-search"].addEventListener("input", renderModels);
dom["refresh-models"].addEventListener("click", loadModels);
dom["select-visible"].addEventListener("click", () => changeSelection(matchingModels(), true));
dom["clear-models"].addEventListener("click", () => changeSelection(models, false));
dom["retry-failed-button"].addEventListener("click", () => retryModels(state.records.flatMap((row, index) => retryableStatuses.has(row.status) ? [index] : [])));
dom["monitor-search"].addEventListener("input", renderMonitorModels);
dom["monitor-select-visible"].addEventListener("click", () => changeMonitorSelection(matchingMonitorModels(), true));
dom["monitor-clear-models"].addEventListener("click", () => {
  if (!monitorConfigLocked()) { monitorSelected.clear(); renderMonitorModels(); }
});
dom["monitor-use-selected"].addEventListener("click", () => {
  if (monitorConfigLocked()) return;
  monitorSelected.clear();
  for (const model of models) if (selected.has(model.id) && monitorSelected.size < 64) monitorSelected.add(model.id);
  renderMonitorModels();
});
dom["monitor-remove-missing"].addEventListener("click", () => {
  if (monitorConfigLocked()) return;
  const known = new Set(models.map((model) => model.id));
  for (const id of monitorSelected) if (!known.has(id)) monitorSelected.delete(id);
  renderMonitorModels();
});
dom["monitor-interval"].addEventListener("input", updateMonitorLocks);
dom["monitor-use-parameters"].addEventListener("click", () => {
  if (monitorConfigLocked() || !dom["run-form"].reportValidity() || !dom.prompt.value.trim()) return;
  monitorDraftParameters = { prompt: dom.prompt.value, concurrency: Number(dom.concurrency.value), timeoutMs: Number(dom.timeout.value) * 60_000 };
  updateMonitorLocks();
});
dom["monitor-reconnect"].addEventListener("click", reconnect);
dom["monitor-save"].addEventListener("click", async () => {
  if (monitorConfigLocked() || !dom["monitor-interval"].reportValidity() || !monitorDraftParameters.prompt.trim()) return;
  const payload = currentMonitorDraft();
  monitorRevision++;
  monitorBusy = true;
  updateLocks();
  try {
    renderMonitor(await api("monitor", payload), { resetDraft: true });
    notice("巡检配置已保存，未来轮次保持暂停。请核对已保存摘要，再单独确认开启；当前轮不会因此停止。", "info", "monitor-action");
  } catch (error) {
    if (!authExpired) {
      await refreshMonitor();
      notice(`${error.message} 已尝试重新读取保存状态，编辑中的配置会保留。`, "error", "monitor-action", reconnect);
    }
  } finally { monitorBusy = false; updateLocks(); schedulePoll(); }
});
dom["monitor-toggle"].addEventListener("click", () => {
  if (dom["monitor-toggle"].disabled) return;
  if (monitor.config.enabled) { toggleMonitor(false); return; }
  if (!monitorSaved || monitorDirty()) return;
  monitorConfirmSignature = configKey(monitor.config);
  dom["monitor-confirm-text"].textContent = `将按已保存配置运行：${parameterSummary(monitor.config)}。使用下方已保存题目，不使用未保存的手动参数。`;
  dom["monitor-confirm"].hidden = false;
  dom["monitor-confirm-enable"].focus();
});
dom["monitor-confirm-enable"].addEventListener("click", () => {
  if (!dom["monitor-confirm"].hidden) toggleMonitor(true);
});
dom["monitor-confirm-cancel"].addEventListener("click", () => {
  if (monitorBusy) return;
  dom["monitor-confirm"].hidden = true;
  monitorConfirmSignature = "";
  dom["monitor-toggle"].focus();
});
dom["close-modal"].addEventListener("click", closeModal);
dom["preview-modal"].addEventListener("close", () => dom["modal-mount"].replaceChildren());
dom["preview-modal"].addEventListener("click", (event) => { if (event.target === dom["preview-modal"]) closeModal(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && dom["preview-modal"].classList.contains("is-fallback")) closeModal(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshAll();
  else schedulePoll();
});

// The native Magpie frame permits scripts, not form submission. A button click
// must invoke fetch directly; requesting allow-forms would weaken the sandbox.
dom["run-form"].addEventListener("submit", (event) => event.preventDefault());
dom["start-button"].addEventListener("click", async (event) => {
  event.preventDefault();
  if (locked() || !hasState || !selected.size || !dom["run-form"].reportValidity()) return;
  const payload = { models: [...selected], prompt: dom.prompt.value, concurrency: Number(dom.concurrency.value), timeoutMs: Number(dom.timeout.value) * 60_000 };
  if (!payload.prompt.trim()) return;
  stateRevision++;
  starting = true;
  clearNotice();
  updateLocks();
  try {
    renderState(await api("run", payload));
    schedulePoll();
  } catch (error) {
    if (!authExpired) {
      // A lost POST response must never cause an automatic second, billable run.
      await refreshState();
      notice(error.status === 409 ? `${error.message} 已尝试接回当前进度。` : `${error.message} 已尝试查询服务端状态，不会自动重复发起测试。`, error.status === 409 ? "info" : "error", "action", reconnect);
    }
  } finally { starting = false; updateLocks(); schedulePoll(); }
});

async function cancelCurrentRound() {
  if (!state.running || cancelling || authExpired) return;
  stateRevision++;
  cancelling = true;
  updateLocks();
  try {
    renderState(await api("cancel", {}));
    notice("已发送停止请求；队列将停止启动新模型，正在生成的请求也会尝试取消。", "info", "action");
    schedulePoll();
  } catch (error) {
    if (!authExpired) notice(`${error.message} 未确认停止成功，请重新连接查看状态。`, "error", "action", reconnect);
  } finally { cancelling = false; updateLocks(); schedulePoll(); }
}
dom["cancel-button"].addEventListener("click", cancelCurrentRound);
dom["monitor-stop-button"].addEventListener("click", cancelCurrentRound);

if (!/^[a-f\d]{64}$/i.test(token)) {
  authExpired = true;
  notice("页面没有有效的插件凭证，请从 Magpie 重新打开「鹈鹕骑车」，不要直接打开本地 HTML 文件。", "error", "auth", () => location.reload());
  modelError = "请先从 Magpie 打开插件页面。";
  renderModels();
} else {
  reconnect();
}
