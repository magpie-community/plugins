import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ACCOUNT_ID_RE = /^[A-Za-z0-9._-]+$/;

function isDirectory(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function hasAnyTokenFile(configDir) {
  if (!isDirectory(configDir)) return false;
  if (isFile(path.join(configDir, "token.json"))) return true;
  const accountsDir = path.join(configDir, "accounts");
  if (!isDirectory(accountsDir)) return false;
  try {
    for (const entry of fs.readdirSync(accountsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && isFile(path.join(accountsDir, entry.name, "token.json"))) {
        return true;
      }
    }
  } catch {}
  return false;
}

export function resolveColabCliConfigDir({
  explicitDir = process.env.COLAB_CLI_CONFIG_DIR,
  platform = process.platform,
  home = os.homedir(),
  wslDistro = process.env.COLAB_WSL_DISTRO || "Ubuntu",
  wslUser = process.env.COLAB_WSL_USER || "",
} = {}) {
  if (explicitDir && isDirectory(explicitDir)) {
    return { dir: explicitDir, source: "env" };
  }

  const nativeDir = path.join(home, ".config", "colab-cli");
  if (hasAnyTokenFile(nativeDir)) {
    return { dir: nativeDir, source: "native" };
  }

  if (platform === "win32") {
    const candidates = [];
    if (wslUser) {
      candidates.push(`\\\\wsl.localhost\\${wslDistro}\\home\\${wslUser}\\.config\\colab-cli`);
    } else {
      const wslHomeRoot = `\\\\wsl.localhost\\${wslDistro}\\home`;
      try {
        for (const entry of fs.readdirSync(wslHomeRoot, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith(".")) {
            candidates.push(path.join(wslHomeRoot, entry.name, ".config", "colab-cli"));
          }
        }
      } catch {}
    }
    for (const candidate of candidates) {
      if (hasAnyTokenFile(candidate)) {
        return { dir: candidate, source: `wsl:${wslDistro}` };
      }
    }
  }

  return { dir: nativeDir, source: "native-empty" };
}

export function discoverAccountStores({
  configDir,
  extraAccounts = [],
} = {}) {
  const stores = new Map();

  if (configDir && isDirectory(configDir)) {
    const defaultToken = path.join(configDir, "token.json");
    if (isFile(defaultToken)) {
      stores.set("default", {
        id: "default",
        tokenPath: defaultToken,
        source: "colab-cli",
      });
    }
    const accountsDir = path.join(configDir, "accounts");
    if (isDirectory(accountsDir)) {
      let entries = [];
      try {
        entries = fs.readdirSync(accountsDir, { withFileTypes: true });
      } catch {}
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || !ACCOUNT_ID_RE.test(entry.name)) continue;
        const tokenPath = path.join(accountsDir, entry.name, "token.json");
        if (isFile(tokenPath)) {
          stores.set(entry.name, {
            id: entry.name,
            tokenPath,
            source: "colab-cli",
          });
        }
      }
    }
  }

  for (const item of extraAccounts || []) {
    if (!item?.id || !ACCOUNT_ID_RE.test(item.id)) continue;
    const tokenPath = item.tokenPath || (item.home ? path.join(item.home, ".config", "colab-cli", "token.json") : "");
    if (tokenPath && isFile(tokenPath)) {
      stores.set(item.id, {
        id: item.id,
        tokenPath,
        source: item.source || "profile",
      });
    }
  }

  return Array.from(stores.values());
}

export function parseExpiryMs(raw) {
  if (!raw || typeof raw !== "object") return 0;
  if (typeof raw.expiry_date === "number" && Number.isFinite(raw.expiry_date)) {
    return raw.expiry_date;
  }
  if (typeof raw.expiry === "string" && raw.expiry.trim()) {
    const parsed = Date.parse(raw.expiry.endsWith("Z") || /[+-]\d\d:\d\d$/.test(raw.expiry) ? raw.expiry : `${raw.expiry}Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function normalizeTokenRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const accessToken = String(raw.token || raw.access_token || "").trim();
  const refreshToken = String(raw.refresh_token || "").trim();
  const clientId = String(raw.client_id || "").trim();
  const clientSecret = String(raw.client_secret || "").trim();
  const tokenUri = String(raw.token_uri || OAUTH_TOKEN_URL).trim() || OAUTH_TOKEN_URL;
  const scopes = Array.isArray(raw.scopes)
    ? raw.scopes.map(String)
    : typeof raw.scope === "string"
      ? raw.scope.split(/\s+/).filter(Boolean)
      : [];
  const expiryMs = parseExpiryMs(raw);
  return {
    accessToken,
    refreshToken,
    clientId,
    clientSecret,
    tokenUri,
    scopes,
    expiryMs,
    rawFormat: "token" in raw ? "google-oauth2" : "oauth-json",
  };
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.token-refresh-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try {
      if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
    } catch {}
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

export class MultiAccountTokenStore {
  constructor({ configDir = "", source = "", extraAccounts = [], fetcher = globalThis.fetch } = {}) {
    if (configDir) {
      this.configDir = configDir;
      this.configSource = source || "custom";
    } else {
      const resolved = resolveColabCliConfigDir();
      this.configDir = resolved.dir;
      this.configSource = resolved.source;
    }
    this.extraAccounts = extraAccounts;
    this.fetcher = fetcher;
    this.refreshInFlight = new Map();
    this.lastRefreshAt = new Map();
    this.accounts = new Map();
    this.reload();
  }

  setFetcher(fetcher) {
    this.fetcher = fetcher;
  }

  reload() {
    const discovered = discoverAccountStores({
      configDir: this.configDir,
      extraAccounts: this.extraAccounts,
    });
    this.accounts.clear();
    for (const entry of discovered) {
      this.accounts.set(entry.id, entry);
    }
    return this.listAccounts();
  }

  listAccounts() {
    return Array.from(this.accounts.values()).map((entry) => {
      const rec = this._readRecord(entry.id);
      return {
        id: entry.id,
        source: entry.source,
        authenticated: Boolean(rec && (rec.accessToken || rec.refreshToken)),
        canRefresh: Boolean(rec && rec.refreshToken && rec.clientId),
        hasBalanceScope: Boolean(rec && rec.scopes.some((s) => s.includes("userinfo.email"))),
        hasColabScope: Boolean(rec && rec.scopes.some((s) => s.includes("colaboratory"))),
        expiresAt: rec?.expiryMs ? new Date(rec.expiryMs).toISOString() : null,
      };
    });
  }

  hasAccount(id) {
    return this.accounts.has(id);
  }

  saveAccountToken(accountId, tokenPayload) {
    const cleanId = String(accountId || "").trim();
    if (!cleanId || !ACCOUNT_ID_RE.test(cleanId)) {
      throw new Error("Invalid Colab account ID");
    }
    const baseDir = this.configDir;
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const targetPath = cleanId === "default"
      ? path.join(baseDir, "token.json")
      : path.join(baseDir, "accounts", cleanId, "token.json");
    writeJsonAtomic(targetPath, tokenPayload);
    this.reload();
    return { id: cleanId, saved: true };
  }

  _readRaw(id) {
    const entry = this.accounts.get(id);
    if (!entry) return null;
    try {
      const text = fs.readFileSync(entry.tokenPath, "utf8");
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  _readRecord(id) {
    return normalizeTokenRecord(this._readRaw(id));
  }

  async getAccessToken(id, { forceRefresh = false, minRefreshGapMs = 4000 } = {}) {
    const entry = this.accounts.get(id);
    if (!entry) return null;
    const raw = this._readRaw(id);
    const rec = normalizeTokenRecord(raw);
    if (!rec) return null;

    const now = Date.now();
    const stillValid = Boolean(rec.accessToken && rec.expiryMs && now < rec.expiryMs - 120_000);
    if (!forceRefresh && stillValid) {
      return rec.accessToken;
    }

    if (!rec.refreshToken || !rec.clientId) {
      return rec.accessToken || null;
    }

    const lastAt = this.lastRefreshAt.get(id) || 0;
    if (!forceRefresh && rec.accessToken && now - lastAt < minRefreshGapMs) {
      return rec.accessToken;
    }

    const existing = this.refreshInFlight.get(id);
    if (existing) return await existing;

    const promise = (async () => {
      try {
        const params = new URLSearchParams({
          client_id: rec.clientId,
          refresh_token: rec.refreshToken,
          grant_type: "refresh_token",
        });
        if (rec.clientSecret) {
          params.set("client_secret", rec.clientSecret);
        }
        const res = await this.fetcher(rec.tokenUri, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
          signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.access_token) {
          return rec.accessToken || null;
        }
        const expiresIn = Number(data.expires_in || 3600);
        const nextExpiryMs = Date.now() + expiresIn * 1000;
        const updated = { ...raw };
        if (rec.rawFormat === "google-oauth2") {
          updated.token = data.access_token;
          updated.expiry = new Date(nextExpiryMs).toISOString();
          if (data.refresh_token) updated.refresh_token = data.refresh_token;
          if (data.scope) updated.scopes = String(data.scope).split(/\s+/).filter(Boolean);
        } else {
          updated.access_token = data.access_token;
          updated.expiry_date = nextExpiryMs;
          if (data.refresh_token) updated.refresh_token = data.refresh_token;
          if (data.scope) updated.scope = data.scope;
        }
        try {
          writeJsonAtomic(entry.tokenPath, updated);
        } catch {}
        this.lastRefreshAt.set(id, Date.now());
        return data.access_token;
      } catch {
        return rec.accessToken || null;
      } finally {
        this.refreshInFlight.delete(id);
      }
    })();

    this.refreshInFlight.set(id, promise);
    return await promise;
  }
}
