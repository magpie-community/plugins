import crypto from "node:crypto";
import { openColabWebSocket } from "./proxy.mjs";

export const COLAB_TUNNEL_BASE = "https://colab.research.google.com/tun/m";
export const COLAB_CCU_INFO_URL = `${COLAB_TUNNEL_BASE}/ccu-info?authuser=0`;

const HIGH_MEM_ONLY_ACCELERATORS = new Set(["L4", "V5E1", "V6E1"]);
const VARIANT_NUM_MAP = { 0: "DEFAULT", 1: "GPU", 2: "TPU" };
const SHAPE_NUM_MAP = { 0: "STANDARD", 1: "HIGHMEM" };

export function stripXssiPrefix(text = "") {
  return String(text || "").replace(/^\)\]\}'\s*/, "");
}

export function uuidToWebSafeBase64(uuidStr = crypto.randomUUID()) {
  const transformed = String(uuidStr).replace(/-/g, "_");
  const padLen = Math.max(0, 44 - transformed.length);
  return transformed + ".".repeat(padLen);
}

export function normalizeAcceleratorInput(raw) {
  const v = String(raw || "L4").trim().toUpperCase();
  if (!v || v === "CPU") return "NONE";
  if (v === "TPU") return "V5E1";
  return v.replace(/^NVIDIA_TESLA_/, "").replace(/^NVIDIA_/, "");
}

export function normalizeVariantInput(raw, accelerator) {
  const v = String(raw || "").trim().toUpperCase();
  if (v === "GPU" || v === "TPU" || v === "DEFAULT") return v;
  if (!accelerator || accelerator === "NONE") return "DEFAULT";
  if (/^V\d/.test(accelerator)) return "TPU";
  return "GPU";
}

export function normalizeShapeInput(raw) {
  const v = String(raw || "STANDARD").trim().toUpperCase();
  if (v === "HIGHMEM" || v === "SHAPE_HIGHMEM" || v === "HIGH_RAM" || v === "HM") return "HIGHMEM";
  return "STANDARD";
}

export function parseCcuInfoPayload(rawText) {
  const clean = stripXssiPrefix(rawText);
  const json = JSON.parse(clean);
  const balanceRaw = json.currentBalance ?? json.paidComputeUnitsBalance ?? json.paidBalance;
  const balance = Number.isFinite(Number(balanceRaw)) ? Number(balanceRaw) : null;
  const hourlyRaw = json.consumptionRateHourly;
  const hourlyRate = Number.isFinite(Number(hourlyRaw)) ? Number(hourlyRaw) : null;
  const assignmentsCount = Number.isFinite(Number(json.assignmentsCount))
    ? Number(json.assignmentsCount)
    : null;
  const eligibleGpus = Array.isArray(json.eligibleGpus) ? json.eligibleGpus.map(String) : [];
  const eligibleTpus = Array.isArray(json.eligibleTpus) ? json.eligibleTpus.map(String) : [];
  return {
    ok: true,
    balance,
    hourly_rate: hourlyRate,
    assignments_count: assignmentsCount,
    eligible_gpus: eligibleGpus,
    eligible_tpus: eligibleTpus,
    fetched_at: new Date().toISOString(),
  };
}

export function normalizeAssignment(item = {}) {
  const endpoint = String(item.endpoint || "").trim();
  const variant = typeof item.variant === "number"
    ? (VARIANT_NUM_MAP[item.variant] || "DEFAULT")
    : String(item.variant || "DEFAULT").toUpperCase();
  const shape = typeof item.machineShape === "number"
    ? (SHAPE_NUM_MAP[item.machineShape] || "STANDARD")
    : normalizeShapeInput(item.machineShape);
  const accelerator = normalizeAcceleratorInput(item.accelerator || "NONE");
  const proxyInfo = item.runtimeProxyInfo && typeof item.runtimeProxyInfo === "object"
    ? item.runtimeProxyInfo
    : {};
  return {
    name: endpoint,
    endpoint,
    runtimeSpec: { variant, accelerator, shape },
    connectionInfo: {
      url: proxyInfo.url || "",
      token: proxyInfo.token || "",
      tokenExpiresInSeconds: proxyInfo.tokenExpiresInSeconds || null,
    },
  };
}

export function buildSpecsFromCcuInfo(ccuInfo) {
  const specs = [{ variant: "DEFAULT", accelerator: "NONE", shape: "STANDARD", eligible: true }];
  const gpus = Array.isArray(ccuInfo?.eligible_gpus) && ccuInfo.eligible_gpus.length > 0
    ? ccuInfo.eligible_gpus
    : ["T4", "L4", "A100", "H100"];
  for (const gpu of gpus) {
    const acc = normalizeAcceleratorInput(gpu);
    if (!acc || acc === "NONE") continue;
    specs.push({ variant: "GPU", accelerator: acc, shape: "STANDARD", eligible: true });
    if (!HIGH_MEM_ONLY_ACCELERATORS.has(acc)) {
      specs.push({ variant: "GPU", accelerator: acc, shape: "HIGHMEM", eligible: true });
    }
  }
  const tpus = Array.isArray(ccuInfo?.eligible_tpus) ? ccuInfo.eligible_tpus : [];
  for (const tpu of tpus) {
    const acc = normalizeAcceleratorInput(tpu);
    if (!acc || acc === "NONE") continue;
    specs.push({ variant: "TPU", accelerator: acc, shape: "STANDARD", eligible: true });
  }
  return specs;
}

export class ColabApiClient {
  constructor({ tokenStore, fetcher, getProxyConfig = () => ({}) } = {}) {
    this.tokenStore = tokenStore;
    this.fetcher = fetcher;
    this.getProxyConfig = getProxyConfig;
    this.runtimeMetricsCache = new Map();
    this.lastCcuByAccount = new Map();
  }

  async tunnelRequest(accountId, endpointPath, { method = "GET", headers = {}, params = {}, allowRefreshRetry = true, timeoutMs = 20_000 } = {}) {
    const accessToken = await this.tokenStore.getAccessToken(accountId);
    if (!accessToken) {
      const err = new Error(`Account '${accountId}' is not authenticated.`);
      err.status = 401;
      throw err;
    }

    const url = new URL(`${COLAB_TUNNEL_BASE}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`);
    url.searchParams.set("authuser", "0");
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== "") {
        url.searchParams.set(k, String(v));
      }
    }

    const res = await this.fetcher(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "X-Colab-Client-Agent": "colab-cli",
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if ((res.status === 401 || res.status === 403) && allowRefreshRetry) {
      const refreshed = await this.tokenStore.getAccessToken(accountId, { forceRefresh: true });
      if (refreshed && refreshed !== accessToken) {
        return await this.tunnelRequest(accountId, endpointPath, {
          method,
          headers,
          params,
          allowRefreshRetry: false,
          timeoutMs,
        });
      }
    }

    const rawText = await res.text();
    if (!res.ok) {
      const err = new Error(`[HTTP ${res.status}] ${rawText.slice(0, 240) || res.statusText}`);
      err.status = res.status;
      throw err;
    }

    const clean = stripXssiPrefix(rawText).trim();
    if (!clean) return {};
    try {
      return JSON.parse(clean);
    } catch {
      return { raw: clean };
    }
  }

  async fetchCcuInfo(accountId) {
    try {
      const accessToken = await this.tokenStore.getAccessToken(accountId);
      if (!accessToken) {
        return { ok: false, needs_reauth: true, error: `Account '${accountId}' not authenticated` };
      }
      const data = await this.tunnelRequest(accountId, "/ccu-info", { timeoutMs: 12_000 });
      const parsed = parseCcuInfoPayload(JSON.stringify(data));
      this.lastCcuByAccount.set(accountId, parsed);
      return parsed;
    } catch (err) {
      const cached = this.lastCcuByAccount.get(accountId);
      if (cached) return { ...cached, stale: true, last_error: err?.message || String(err) };
      return {
        ok: false,
        status: err?.status || null,
        needs_reauth: err?.status === 401 || err?.status === 403,
        error: err?.message || String(err),
      };
    }
  }

  async listAssignments(accountId) {
    const data = await this.tunnelRequest(accountId, "/assignments", { timeoutMs: 15_000 });
    const list = Array.isArray(data.assignments) ? data.assignments : [];
    return list.map(normalizeAssignment);
  }

  async assignRuntime(accountId, spec, { notebookHash = crypto.randomUUID() } = {}) {
    const params = { nbh: uuidToWebSafeBase64(notebookHash) };
    if (spec.variant && spec.variant !== "DEFAULT") {
      params.variant = spec.variant;
    }
    if (spec.accelerator && spec.accelerator !== "NONE") {
      params.accelerator = spec.accelerator;
    }
    if (spec.shape === "HIGHMEM" && !HIGH_MEM_ONLY_ACCELERATORS.has(spec.accelerator)) {
      params.shape = "hm";
    }

    const pre = await this.tunnelRequest(accountId, "/assign", {
      method: "GET",
      params,
      timeoutMs: 30_000,
    });
    if (pre.endpoint && pre.runtimeProxyInfo) {
      return normalizeAssignment(pre);
    }
    if (!pre.token) {
      throw new Error("Colab /assign did not return an XSRF token or assignment.");
    }
    const assigned = await this.tunnelRequest(accountId, "/assign", {
      method: "POST",
      params,
      headers: { "X-Goog-Colab-Token": pre.token },
      timeoutMs: 60_000,
    });
    return normalizeAssignment(assigned);
  }

  async unassignRuntime(accountId, endpointName) {
    const endpoint = String(endpointName || "").trim().replace(/^runtimes\//, "");
    if (!endpoint) throw new Error("Missing runtime endpoint name");
    const pre = await this.tunnelRequest(accountId, `/unassign/${encodeURIComponent(endpoint)}`, {
      method: "GET",
      timeoutMs: 15_000,
    });
    if (!pre.token) {
      throw new Error("Colab /unassign did not return an XSRF token.");
    }
    await this.tunnelRequest(accountId, `/unassign/${encodeURIComponent(endpoint)}`, {
      method: "POST",
      headers: { "X-Goog-Colab-Token": pre.token },
      timeoutMs: 20_000,
    });
    this.runtimeMetricsCache.delete(`${accountId}:${endpoint}`);
    return endpoint;
  }

  async touchKernelViaWebSocket(baseUrl, proxyToken, kernel) {
    if (!kernel?.id) return { ok: false, mode: "unsupported" };
    const wsBase = String(baseUrl).replace(/^http/i, "ws");
    const sessionId = crypto.randomUUID();
    const wsUrl = `${wsBase}/api/kernels/${encodeURIComponent(kernel.id)}/channels?session_id=${encodeURIComponent(sessionId)}`;
    const isIdle = kernel.execution_state === "idle";
    const mode = isIdle ? "execute_silent" : "kernel_info";

    let socket = null;
    try {
      socket = await openColabWebSocket(wsUrl, {
        headers: {
          "X-Colab-Runtime-Proxy-Token": proxyToken,
          "X-Colab-Client-Agent": "colab-cli",
        },
        timeoutMs: 5000,
        getConfig: this.getProxyConfig,
      });
    } catch (err) {
      return { ok: false, mode, error: err?.message || "ws_init_failed" };
    }

    return await new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket?.close();
        } catch {}
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, mode, error: "ws_timeout" }), 5000);
      const msgId = crypto.randomUUID();

      socket.addEventListener("open", () => {
        try {
          const msg = isIdle
            ? {
                header: {
                  msg_id: msgId,
                  session: sessionId,
                  username: "magpie-colab-console",
                  date: new Date().toISOString(),
                  msg_type: "execute_request",
                  version: "5.3",
                },
                parent_header: {},
                metadata: {},
                content: {
                  code: "_magpie_keepalive = 1",
                  silent: true,
                  store_history: false,
                  user_expressions: {},
                  allow_stdin: false,
                  stop_on_error: false,
                },
                channel: "shell",
              }
            : {
                header: {
                  msg_id: msgId,
                  session: sessionId,
                  username: "magpie-colab-console",
                  date: new Date().toISOString(),
                  msg_type: "kernel_info_request",
                  version: "5.3",
                },
                parent_header: {},
                metadata: {},
                content: {},
                channel: "shell",
              };
          socket.send(JSON.stringify(msg));
        } catch (err) {
          finish({ ok: false, mode, error: err?.message || "ws_send_failed" });
        }
      });

      socket.addEventListener("message", (event) => {
        try {
          const payload = JSON.parse(String(event.data || "{}"));
          if (
            payload?.parent_header?.msg_id === msgId &&
            (payload.msg_type === "execute_reply" || payload.msg_type === "kernel_info_reply")
          ) {
            finish({ ok: true, mode, status: payload?.content?.status || "ok" });
          }
        } catch {}
      });

      socket.addEventListener("error", () => finish({ ok: false, mode, error: "ws_error" }));
      socket.addEventListener("close", () => finish({ ok: false, mode, error: "ws_closed" }));
    });
  }

  async pingRuntimeKeepAlive(conn) {
    if (!conn?.url || !conn?.token) return { status: null, ws: null, kernels: 0 };
    const base = String(conn.url).replace(/\/$/, "");
    const headers = {
      "X-Colab-Runtime-Proxy-Token": conn.token,
      "X-Colab-Client-Agent": "colab-cli",
      "Content-Type": "application/json",
    };
    let kernels = [];
    let ws = null;
    try {
      const kRes = await this.fetcher(`${base}/api/kernels`, {
        headers,
        signal: AbortSignal.timeout(7000),
      });
      if (kRes.ok) {
        const parsed = await kRes.json().catch(() => []);
        kernels = Array.isArray(parsed) ? parsed : [];
        if (kernels.length === 0) {
          const created = await this.fetcher(`${base}/api/kernels`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name: "python3" }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
          if (created?.ok) {
            const k = await created.json().catch(() => null);
            if (k?.id) kernels = [k];
          }
        }
      }

      await Promise.allSettled([
        this.fetcher(`${base}/api/colab/resources`, { headers, signal: AbortSignal.timeout(7000) }),
        this.fetcher(`${base}/api/sessions`, { headers, signal: AbortSignal.timeout(7000) }),
      ]);

      const targetKernel = kernels.find((k) => k?.execution_state === "idle") || kernels[0];
      if (targetKernel?.id) {
        ws = await this.touchKernelViaWebSocket(base, conn.token, targetKernel);
      }

      const stRes = await this.fetcher(`${base}/api/status`, {
        headers,
        signal: AbortSignal.timeout(7000),
      });
      const status = stRes.ok ? await stRes.json().catch(() => null) : null;
      return { status, ws, kernels: kernels.length };
    } catch {
      return { status: null, ws, kernels: kernels.length };
    }
  }

  async enrichRuntimes(accountId, runtimes = [], { keepAliveEnabled = false, triggerKeepAlive = false } = {}) {
    return await Promise.all(
      (runtimes || []).map(async (rt) => {
        const cacheKey = `${accountId}:${rt?.endpoint || rt?.name || ""}`;
        const cached = this.runtimeMetricsCache.get(cacheKey) || {};
        const conn = rt?.connectionInfo || {};
        let jupyterStatus = null;
        let resources = null;
        let keepaliveResult = null;

        if (conn.url && conn.token) {
          const base = String(conn.url).replace(/\/$/, "");
          const headers = {
            "X-Colab-Runtime-Proxy-Token": conn.token,
            "X-Colab-Client-Agent": "colab-cli",
          };
          const [stRes, resRes] = await Promise.allSettled([
            this.fetcher(`${base}/api/status`, { headers, signal: AbortSignal.timeout(8000) }),
            this.fetcher(`${base}/api/colab/resources`, { headers, signal: AbortSignal.timeout(8000) }),
          ]);
          if (stRes.status === "fulfilled" && stRes.value.ok) {
            jupyterStatus = await stRes.value.json().catch(() => null);
          }
          if (resRes.status === "fulfilled" && resRes.value.ok) {
            try {
              const rawText = await resRes.value.text();
              resources = JSON.parse(stripXssiPrefix(rawText));
            } catch {}
          }

          const curStatus = jupyterStatus || cached.jupyterStatus;
          const lastActMs = curStatus?.last_activity ? Date.parse(curStatus.last_activity) : 0;
          const idleMs = lastActMs ? Date.now() - lastActMs : 0;
          if (triggerKeepAlive || (keepAliveEnabled && (!curStatus || curStatus.kernels === 0 || idleMs > 4 * 60_000))) {
            keepaliveResult = await this.pingRuntimeKeepAlive(conn);
            if (keepaliveResult?.status) jupyterStatus = keepaliveResult.status;
          }
        }

        const finalStatus = jupyterStatus || cached.jupyterStatus || null;
        const finalResources = resources || cached.resources || null;
        if (rt?.name && (finalStatus || finalResources)) {
          this.runtimeMetricsCache.set(cacheKey, {
            jupyterStatus: finalStatus,
            resources: finalResources,
            updatedAt: Date.now(),
          });
        }

        const safeConn = conn.url ? { url: conn.url } : {};
        return {
          ...rt,
          account: accountId,
          connectionInfo: safeConn,
          ...(finalStatus ? { jupyterStatus: finalStatus } : {}),
          ...(finalResources ? { resources: finalResources } : {}),
          ...(keepaliveResult?.ws ? { lastKeepaliveWs: keepaliveResult.ws } : {}),
        };
      }),
    );
  }

  async getAccountOverview(accountId, { keepAliveEnabled = false, triggerKeepAlive = false } = {}) {
    const [ccuRes, rtRes] = await Promise.allSettled([
      this.fetchCcuInfo(accountId),
      this.listAssignments(accountId),
    ]);

    const errors = [];
    const ccuInfo = ccuRes.status === "fulfilled"
      ? ccuRes.value
      : { ok: false, error: String(ccuRes.reason) };
    if (!ccuInfo.ok && ccuInfo.error) {
      errors.push(`ccu-info: ${ccuInfo.error}`);
    }
    const rawRuntimes = rtRes.status === "fulfilled"
      ? rtRes.value
      : (errors.push(`assignments: ${rtRes.reason?.message || rtRes.reason}`), []);
    const runtimes = await this.enrichRuntimes(accountId, rawRuntimes, { keepAliveEnabled, triggerKeepAlive });
    const specs = buildSpecsFromCcuInfo(ccuInfo);

    return {
      ok: errors.length === 0,
      account: accountId,
      ccu_info: ccuInfo,
      runtimes,
      specs,
      errors,
      fetched_at: new Date().toISOString(),
    };
  }
}
