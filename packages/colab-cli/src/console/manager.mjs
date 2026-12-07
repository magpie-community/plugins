import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ColabApiClient,
  buildSpecsFromCcuInfo,
  normalizeAcceleratorInput,
  normalizeShapeInput,
  normalizeVariantInput,
} from "./colab-api.mjs";
import {
  DEFAULT_PROXY_BYPASS,
  createColabProxyFetcher,
  detectExternalNoTunProxy,
  inspectColabProxyState,
  isValidProxyBypass,
  isValidProxyUrl,
  maskProxyUrl,
  normalizeProxyBypass,
  normalizeProxyUrl,
  probeProxyConnectivity,
  resolveEffectiveColabProxy,
} from "./proxy.mjs";
import { DEFAULT_VERIFY_URL, detectLocalProxies } from "./proxy-detect.mjs";
import { openExternalUrl, startGoogleOAuthSession } from "./oauth.mjs";
import { MultiAccountTokenStore } from "./token-store.mjs";

const KEEPALIVE_INTERVAL_MS = 4 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function defaultConsoleDataDir(home = os.homedir()) {
  return process.env.MAGPIE_COLAB_CONSOLE_DIR || path.join(home, ".config", "magpie-colab-console");
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {}
  return fallback;
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
  }
}

export class ColabConsoleManager {
  constructor({
    dataDir = defaultConsoleDataDir(),
    configDir = "",
    extraAccounts = [],
    fetcher = null,
    startTimers = true,
  } = {}) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, "config.json");
    this.bridgePath = path.join(dataDir, "bridge.json");
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

    this.config = this._loadConfig();
    this.fetcher = fetcher || createColabProxyFetcher({ getConfig: () => this.config });
    this.tokenStore = new MultiAccountTokenStore({
      configDir,
      extraAccounts,
      fetcher: this.fetcher,
    });
    this.api = new ColabApiClient({
      tokenStore: this.tokenStore,
      fetcher: this.fetcher,
      getProxyConfig: () => this.config,
    });

    this.overviews = new Map();
    this.syncVersion = 1;
    this.listeners = new Set();

    this.keepAliveEnabled = Boolean(this.config.keep_alive_enabled);
    this.keepAliveStats = {
      interval_ms: KEEPALIVE_INTERVAL_MS,
      runs: 0,
      last_run_at: "",
      last_ok_at: "",
      last_error: "",
      active_runtimes: 0,
    };

    this.queue = {
      running: false,
      runId: 0,
      account: "",
      target: null,
      interval: this.config.interval_sec || 30,
      attempts: 0,
      status_text: "Idle",
      last_error: "",
      started_at: "",
      acquired_runtime: null,
      logs: [],
    };

    this._keepAliveTimer = null;
    this._startupTimer = null;
    this._keepAliveBusy = false;
    this._oauthSession = null;
    this._oauthPromise = null;
    this.oauth = {
      active: false,
      id: "",
      auth_url: "",
      status: "idle",
      message: "",
      error: "",
      account_id: "",
      email: "",
    };
    if (startTimers) {
      this._startKeepAliveLoop();
    }
  }

  _loadConfig() {
    const raw = readJsonSafe(this.configPath, {});
    return {
      keep_alive_enabled: raw?.keep_alive_enabled !== false,
      interval_sec: Math.max(15, Math.min(300, Number(raw?.interval_sec || 30))),
      proxy_enabled: Boolean(raw?.proxy_enabled),
      proxy_url: typeof raw?.proxy_url === "string" ? raw.proxy_url : "",
      proxy_bypass: normalizeProxyBypass(raw?.proxy_bypass || DEFAULT_PROXY_BYPASS) || DEFAULT_PROXY_BYPASS,
    };
  }

  _saveConfig(patch = {}) {
    this.config = { ...this.config, ...patch };
    writeJsonSafe(this.configPath, this.config);
    return this.config;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emitChange() {
    this.syncVersion += 1;
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {}
    }
  }

  _pushQueueLog(message, level = "info") {
    this.queue.logs.unshift({
      ts: new Date().toISOString(),
      level,
      message,
    });
    if (this.queue.logs.length > 80) {
      this.queue.logs.length = 80;
    }
    this._emitChange();
  }

  listAccounts() {
    this.tokenStore.reload();
    return this.tokenStore.listAccounts();
  }

  pickBestAccount(preferred = "") {
    const accounts = this.listAccounts().filter((a) => a.authenticated);
    if (preferred && preferred !== "auto") {
      if (accounts.some((a) => a.id === preferred)) return preferred;
      throw new Error(`Account '${preferred}' not found or not authenticated.`);
    }
    if (accounts.length === 0) {
      throw new Error("No authenticated colab-cli accounts found.");
    }
    let bestId = accounts[0].id;
    let bestBal = -Infinity;
    for (const acc of accounts) {
      const ov = this.overviews.get(acc.id);
      const bal = ov?.ccu_info?.ok && Number.isFinite(ov.ccu_info.balance) ? ov.ccu_info.balance : -1;
      if (bal > bestBal) {
        bestBal = bal;
        bestId = acc.id;
      }
    }
    return bestId;
  }

  getSnapshot() {
    const accountsMeta = this.tokenStore.listAccounts();
    let totalBalance = 0;
    let knownBalanceCount = 0;
    let totalRuntimes = 0;
    let bestAccount = "";
    let bestBalance = -Infinity;

    const accounts = accountsMeta.map((meta) => {
      const ov = this.overviews.get(meta.id) || null;
      const bal = ov?.ccu_info?.ok && Number.isFinite(ov.ccu_info.balance) ? ov.ccu_info.balance : null;
      const rtCount = Array.isArray(ov?.runtimes) ? ov.runtimes.length : ov?.ccu_info?.assignments_count ?? 0;
      if (bal !== null) {
        totalBalance += bal;
        knownBalanceCount += 1;
        if (bal > bestBalance) {
          bestBalance = bal;
          bestAccount = meta.id;
        }
      }
      totalRuntimes += rtCount;
      return {
        ...meta,
        overview: ov,
      };
    });

    return {
      ok: true,
      version: this.syncVersion,
      config_dir: this.tokenStore.configDir,
      config_source: this.tokenStore.configSource,
      summary: {
        account_count: accounts.length,
        authenticated_count: accounts.filter((a) => a.authenticated).length,
        total_balance_cu: knownBalanceCount > 0 ? Number(totalBalance.toFixed(2)) : null,
        total_active_runtimes: totalRuntimes,
        best_account: bestAccount || accounts[0]?.id || "",
      },
      accounts,
      keep_alive_enabled: this.keepAliveEnabled,
      keep_alive_stats: { ...this.keepAliveStats },
      queue: {
        ...this.queue,
        logs: this.queue.logs.slice(0, 40),
      },
      oauth: { ...this.oauth },
    };
  }

  async refreshOverview({ account = "", triggerKeepAlive = false } = {}) {
    const all = this.listAccounts();
    const targets = account && account !== "all"
      ? all.filter((a) => a.id === account)
      : all;

    if (account && account !== "all" && targets.length === 0) {
      throw new Error(`Account '${account}' not found.`);
    }

    await Promise.all(
      targets.map(async (meta) => {
        if (!meta.authenticated) {
          this.overviews.set(meta.id, {
            ok: false,
            account: meta.id,
            subscription: {},
            ccu_info: { ok: false, needs_reauth: true, error: "Not authenticated" },
            runtimes: [],
            specs: [],
            errors: ["Not authenticated"],
            fetched_at: new Date().toISOString(),
          });
          return;
        }
        const ov = await this.api.getAccountOverview(meta.id, {
          keepAliveEnabled: this.keepAliveEnabled,
          triggerKeepAlive,
        });
        this.overviews.set(meta.id, ov);
      }),
    );

    let activeRuntimes = 0;
    for (const ov of this.overviews.values()) {
      activeRuntimes += Array.isArray(ov?.runtimes) ? ov.runtimes.length : 0;
    }
    this.keepAliveStats.active_runtimes = activeRuntimes;
    this._emitChange();
    return this.getSnapshot();
  }

  async getSpecs(account = "") {
    const id = this.pickBestAccount(account || "auto");
    const ccuInfo = await this.api.fetchCcuInfo(id);
    return { ok: Boolean(ccuInfo?.ok), account: id, specs: buildSpecsFromCcuInfo(ccuInfo) };
  }

  async setKeepAlive({ enabled, trigger = false, account = "" } = {}) {
    if (typeof enabled === "boolean") {
      this.keepAliveEnabled = enabled;
      this._saveConfig({ keep_alive_enabled: enabled });
    }
    if (trigger) {
      await this.runKeepAliveTick("manual", account);
    } else {
      this._emitChange();
    }
    return {
      ok: true,
      keep_alive_enabled: this.keepAliveEnabled,
      keep_alive_stats: { ...this.keepAliveStats },
      snapshot: this.getSnapshot(),
    };
  }

  async runKeepAliveTick(reason = "interval", onlyAccount = "") {
    if (this._keepAliveBusy) return;
    if (reason !== "manual" && !this.keepAliveEnabled) return;
    this._keepAliveBusy = true;
    this.keepAliveStats.runs += 1;
    this.keepAliveStats.last_run_at = new Date().toISOString();
    try {
      const all = this.listAccounts().filter((a) => a.authenticated);
      const targets = onlyAccount ? all.filter((a) => a.id === onlyAccount) : all;
      let totalActive = 0;
      for (const acc of targets) {
        const rawList = await this.api.listAssignments(acc.id).catch(() => []);
        if (rawList.length > 0) {
          const enriched = await this.api.enrichRuntimes(acc.id, rawList, {
            keepAliveEnabled: true,
            triggerKeepAlive: true,
          });
          totalActive += enriched.length;
          const prev = this.overviews.get(acc.id);
          if (prev) {
            this.overviews.set(acc.id, { ...prev, runtimes: enriched });
          }
        }
      }
      this.keepAliveStats.active_runtimes = totalActive;
      this.keepAliveStats.last_ok_at = new Date().toISOString();
      this.keepAliveStats.last_error = "";
      this._emitChange();
    } catch (err) {
      this.keepAliveStats.last_error = err?.message || String(err);
      this._emitChange();
    } finally {
      this._keepAliveBusy = false;
    }
  }

  _startKeepAliveLoop() {
    this._startupTimer = setTimeout(() => {
      this.runKeepAliveTick("startup").catch(() => {});
    }, 25_000);
    this._startupTimer.unref?.();
    this._keepAliveTimer = setInterval(() => {
      this.runKeepAliveTick("interval").catch(() => {});
    }, KEEPALIVE_INTERVAL_MS);
    this._keepAliveTimer.unref?.();
  }

  async deleteRuntime({ account = "", name = "" } = {}) {
    let targetAccount = account;
    if (!targetAccount) {
      for (const [accId, ov] of this.overviews.entries()) {
        if ((ov?.runtimes || []).some((rt) => rt.name === name || rt.name === `runtimes/${name}`)) {
          targetAccount = accId;
          break;
        }
      }
    }
    if (!targetAccount) {
      throw new Error("Please specify 'account' for runtime deletion.");
    }
    const deleted = await this.api.unassignRuntime(targetAccount, name);
    const prev = this.overviews.get(targetAccount);
    if (prev && Array.isArray(prev.runtimes)) {
      this.overviews.set(targetAccount, {
        ...prev,
        runtimes: prev.runtimes.filter((rt) => rt.name !== deleted && rt.endpoint !== deleted),
      });
    }
    this._emitChange();
    return { ok: true, account: targetAccount, deleted };
  }

  async startSniper({ account = "auto", accelerator = "L4", shape = "STANDARD", variant = "", interval = 30 } = {}) {
    if (account === "auto" && this.overviews.size === 0) {
      await this.refreshOverview().catch(() => {});
    }
    const chosenAccount = this.pickBestAccount(account);
    const normAccel = normalizeAcceleratorInput(accelerator);
    const normVariant = normalizeVariantInput(variant, normAccel);
    const normShape = normalizeShapeInput(shape);
    const baseInterval = Math.max(15, Math.min(300, Number(interval || 30)));

    this._saveConfig({ interval_sec: baseInterval });
    this.queue.runId += 1;
    const runId = this.queue.runId;
    this.queue.running = true;
    this.queue.account = chosenAccount;
    this.queue.target = { variant: normVariant, accelerator: normAccel, shape: normShape };
    this.queue.interval = baseInterval;
    this.queue.attempts = 0;
    this.queue.last_error = "";
    this.queue.acquired_runtime = null;
    this.queue.started_at = new Date().toISOString();
    this.queue.status_text = `Queue started on ${chosenAccount} (${normAccel} / ${normShape})`;
    this._pushQueueLog(`Start sniper on [${chosenAccount}]: ${normAccel} (${normShape}), every ${baseInterval}s`, "info");

    this._runSniperLoop(chosenAccount, this.queue.target, baseInterval, runId).catch((err) => {
      if (this.queue.runId === runId) {
        this.queue.running = false;
        this.queue.last_error = err?.message || String(err);
        this.queue.status_text = `Error: ${this.queue.last_error}`;
        this._pushQueueLog(`Sniper aborted: ${this.queue.last_error}`, "error");
      }
    });

    return { ok: true, queue: { ...this.queue, logs: this.queue.logs.slice(0, 20) } };
  }

  stopSniper() {
    this.queue.runId += 1;
    const wasRunning = this.queue.running;
    this.queue.running = false;
    this.queue.status_text = wasRunning ? "Stopped by user" : "Idle";
    if (wasRunning) {
      this._pushQueueLog("Queue stopped by user.", "info");
    } else {
      this._emitChange();
    }
    return { ok: true, queue: { ...this.queue, logs: this.queue.logs.slice(0, 20) } };
  }

  async _runSniperLoop(accountId, spec, baseInterval, runId) {
    let currentInterval = baseInterval;
    while (this.queue.running && this.queue.runId === runId) {
      this.queue.attempts += 1;
      const attempt = this.queue.attempts;
      this.queue.status_text = `[${accountId}] Attempt #${attempt}...`;
      this._emitChange();

      try {
        const acquired = await this.api.assignRuntime(accountId, spec);
        this.queue.acquired_runtime = acquired?.endpoint || acquired?.name || "allocated";
        this.queue.running = false;
        this.queue.status_text = `[${accountId}] Acquired ${spec.accelerator} (${spec.shape})`;
        this._pushQueueLog(`[${accountId}] Acquired runtime ${this.queue.acquired_runtime} on attempt #${attempt}!`, "success");
        this.refreshOverview({ account: accountId }).catch(() => {});
        return;
      } catch (err) {
        const msg = err?.message || String(err);
        this.queue.last_error = msg;
        if (err?.status === 401) {
          this.queue.running = false;
          this.queue.status_text = `[${accountId}] Auth error (401), stopped`;
          this._pushQueueLog(`[${accountId}] Auth expired (401); stopping queue.`, "error");
          return;
        }
        if (err?.status === 412) {
          this.queue.running = false;
          this.queue.status_text = `[${accountId}] Too many assignments (412), stopped`;
          this._pushQueueLog(`[${accountId}] Too many active assignments (412); stopping queue.`, "error");
          return;
        }
        if (err?.status === 429) {
          currentInterval = Math.min(currentInterval * 2, 180);
          this._pushQueueLog(`[${accountId}] Rate limited (429), backing off to ${currentInterval}s`, "warn");
        } else {
          this._pushQueueLog(`[${accountId}] Attempt #${attempt} failed: ${msg}`, "warn");
          currentInterval = baseInterval;
        }
      }

      for (let s = currentInterval; s > 0; s -= 1) {
        if (!this.queue.running || this.queue.runId !== runId) return;
        this.queue.status_text = `[${accountId}] Retry in ${s}s (attempt #${attempt})`;
        this._emitChange();
        await sleep(1000);
      }
    }
  }

  async getProxyStatus() {
    const proxy = await inspectColabProxyState({ config: this.config });
    return { ok: true, proxy };
  }

  async saveProxyConfig(data = {}) {
    const external = detectExternalNoTunProxy({ protocol: "https:" });
    let nextUrl = this.config.proxy_url;
    if (data.proxy_url !== undefined) {
      const raw = String(data.proxy_url || "").trim();
      if (!raw) {
        nextUrl = "";
      } else if (this.config.proxy_url && raw === maskProxyUrl(this.config.proxy_url)) {
        nextUrl = this.config.proxy_url;
      } else {
        if (!isValidProxyUrl(raw)) {
          return { ok: false, error: "Invalid proxy URL (supports http://, https://, socks5://)." };
        }
        nextUrl = normalizeProxyUrl(raw);
      }
    }

    let nextBypass = this.config.proxy_bypass;
    if (data.proxy_bypass !== undefined) {
      const raw = String(data.proxy_bypass || "").trim();
      if (raw && !isValidProxyBypass(raw)) {
        return { ok: false, error: "Invalid NO_PROXY bypass list." };
      }
      nextBypass = normalizeProxyBypass(raw) || DEFAULT_PROXY_BYPASS;
    }

    let nextEnabled = data.proxy_enabled !== undefined ? Boolean(data.proxy_enabled) : this.config.proxy_enabled;
    let message = "Proxy settings saved.";
    if (external.detected && nextEnabled) {
      nextEnabled = false;
      message = `External proxy detected (${external.displayUrl}); automatically deferred to external proxy.`;
    } else if (nextEnabled && !nextUrl) {
      return { ok: false, error: "Provide a proxy URL or run Auto-Detect before enabling." };
    }

    this._saveConfig({
      proxy_enabled: nextEnabled,
      proxy_url: nextUrl,
      proxy_bypass: nextBypass,
    });
    const proxy = await inspectColabProxyState({ config: this.config });
    this._emitChange();
    return { ok: true, message, proxy };
  }

  async detectProxy() {
    const detected = await detectLocalProxies({ verifyUrl: DEFAULT_VERIFY_URL, timeoutMs: 4500 });
    const proxy = await inspectColabProxyState({ config: this.config });
    return {
      ok: true,
      candidates: detected.candidates || [],
      recommended: detected.recommended || null,
      proxy,
    };
  }

  async testProxy(data = {}) {
    let testUrl = "";
    if (typeof data.proxy_url === "string" && data.proxy_url.trim()) {
      const raw = data.proxy_url.trim();
      testUrl = this.config.proxy_url && raw === maskProxyUrl(this.config.proxy_url) ? this.config.proxy_url : raw;
    } else {
      const resolved = resolveEffectiveColabProxy({ config: this.config });
      testUrl = resolved.proxyUrl;
    }
    if (!testUrl) {
      return { ok: false, error: "No active or specified proxy URL to test." };
    }
    const res = await probeProxyConnectivity(testUrl, {
      targetHost: "colaboratory.googleapis.com",
      targetPort: 443,
      timeoutMs: 4500,
    });
    return { ...res, target: "colaboratory.googleapis.com:443" };
  }

  writeBridge({ url, token = "" }) {
    writeJsonSafe(this.bridgePath, {
      url,
      token,
      pid: process.pid,
      updatedAt: new Date().toISOString(),
    });
  }

  getOAuthState() {
    return { ...this.oauth };
  }

  async startOAuthLogin({ alias = "", openBrowser = true } = {}) {
    this.cancelOAuthLogin();
    const session = await startGoogleOAuthSession({
      fetcher: this.fetcher,
      accountAlias: String(alias || "").trim(),
    });
    this._oauthSession = session;
    this.oauth = {
      active: true,
      id: session.id,
      auth_url: session.authUrl,
      status: "waiting",
      message: "请在浏览器中完成 Google Colab 登录，完成后会自动保存并刷新算力。",
      error: "",
      account_id: "",
      email: "",
    };
    this._emitChange();

    if (openBrowser) {
      openExternalUrl(session.authUrl);
    }

    const runId = session.id;
    this._oauthPromise = session.waitAndExchange()
      .then(async (result) => {
        if (this._oauthSession === session) {
          this._oauthSession = null;
        }
        this.tokenStore.saveAccountToken(result.accountId, result.tokenPayload);
        this.oauth = {
          active: false,
          id: runId,
          auth_url: "",
          status: "success",
          message: `已成功添加账号 ${result.accountId}${result.email ? ` (${result.email})` : ""}`,
          error: "",
          account_id: result.accountId,
          email: result.email || "",
        };
        this._emitChange();
        try {
          await this.refreshOverview({ account: result.accountId });
        } catch {}
        return { ok: true, account_id: result.accountId, email: result.email || "" };
      })
      .catch((err) => {
        if (this._oauthSession === session) {
          this._oauthSession = null;
        }
        const msg = err?.message || String(err);
        if (this.oauth.id === runId) {
          this.oauth = {
            active: false,
            id: runId,
            auth_url: "",
            status: /cancel/i.test(msg) ? "idle" : "error",
            message: /cancel/i.test(msg) ? "已取消登录" : "",
            error: /cancel/i.test(msg) ? "" : msg,
            account_id: "",
            email: "",
          };
          this._emitChange();
        }
        return { ok: false, error: msg };
      });

    return { ok: true, oauth: this.getOAuthState() };
  }

  async completeOAuthManual({ callback_url = "" } = {}) {
    if (!this._oauthSession || !this._oauthPromise) {
      return { ok: false, error: "当前没有进行中的 Google 登录会话，请先点击「打开 Google 登录页」。" };
    }
    const submitted = this._oauthSession.submitManual(callback_url);
    if (!submitted.ok) {
      return submitted;
    }
    const res = await this._oauthPromise;
    return { ...res, oauth: this.getOAuthState() };
  }

  cancelOAuthLogin() {
    if (this._oauthSession) {
      const s = this._oauthSession;
      this._oauthSession = null;
      s.cancel();
    }
    if (this.oauth.active) {
      this.oauth = {
        active: false,
        id: "",
        auth_url: "",
        status: "idle",
        message: "已取消登录",
        error: "",
        account_id: "",
        email: "",
      };
      this._emitChange();
    }
    return { ok: true, oauth: this.getOAuthState() };
  }

  close() {
    clearTimeout(this._startupTimer);
    clearInterval(this._keepAliveTimer);
    this.stopSniper();
    this.cancelOAuthLogin();
  }
}
