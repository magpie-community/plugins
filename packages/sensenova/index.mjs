import { browserInstallations, browserName } from "./browser-runtime.mjs"
/**
 * SenseNova (SenseTime 日日新) Token Plan for OpenCode and magpie.
 *
 * One account has two credentials: a console OAuth token pair that reads the
 * credit pools, and a Token Plan API key that serves the plan's models.
 *
 * The browser method creates the API key on the account (and may reuse one
 * this machine made earlier); the password method keeps the console's own
 * OIDC walk as a headless fallback; the API-key method serves models without
 * a console sign-in. The provider id is the upstream package's id, so an
 * existing account keeps its models and groups.
 */

import { browserCandidates, cdpConfig, startCdpCapture, startLoginCapture } from "./lib/browser.mjs";
import { guardFetch, reasoningAliasFetch } from "./lib/context-guard.mjs";
import { seal, unseal } from "./lib/dpapi.mjs";
import { ensureKey } from "./lib/keys.mjs";
import { createPkce } from "./lib/pkce.mjs";
import { passwordLogin, walkInternals } from "./lib/password.mjs";
import {
  ENDPOINTS,
  buildAuthorizeUrl,
  cleanDetail,
  exchangeCode,
  fetchPoolUsage,
  identityFromTokens,
  keyFingerprint,
  normalizeApiKey,
  probeApiKey,
  refreshPasswordTokens,
  refreshTokens,
} from "./lib/protocol.mjs";
import { poolsOf, toUsage, usageOf } from "./lib/quota.mjs";
import {
  FALLBACK_MODELS,
  MEASURED_OUTPUT_LIMITS,
  catalogModels,
  chatModels,
  createCatalog,
  fellBack,
  filterByPlan,
  modelOf,
  normalizeModel,
  toConfigModel,
} from "./lib/models.mjs";

const PROVIDER_ID = "sensenova-token-plan";
const EARLY_MS = 10 * 60 * 1000;
const NPM = "@ai-sdk/openai-compatible";
const DEFAULT_QUOTA_TTL_MS = 60_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 8 * 60 * 1000;
const RECOVERY_TIMEOUT_MS = 20_000;
const FALLBACK_TOKEN_LIFETIME_MS = 3 * 3600 * 1000;

const PROTOCOLS = {
  chat: { npm: NPM, video: true },
  anthropic: { npm: "@ai-sdk/anthropic", video: false },
  responses: { npm: "@ai-sdk/openai", video: false },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The waits, one after another, for a save another process of magpie's may be
 * making when Hydra turned a refresh token away (`invalid_grant`): the two spent
 * it at once, and the one Hydra answered saves what it got a moment after. The
 * sign-in has expired only once the store still holds the spent token after
 * them (plugins#1909).
 */
const SETTLE_MS = [250, 500, 750];

/**
 * The sign-in as stored now when its refresh token is none of `spent` (plain
 * tokens), waiting SETTLE_MS for one; else undefined.
 */
async function storedNewer(getAuth, spent) {
  for (const ms of [0, ..._internal.settleMs]) {
    if (ms) await sleep(ms);
    const now = await getAuth().catch(() => undefined);
    if (now?.type !== "oauth" || !now.access || !now.refresh) continue;
    const plain = await unseal(now.refresh).catch(() => "");
    if (plain && !spent.includes(plain)) return now;
  }
}

const lifetimeOf = (expiresIn) =>
  Number.isFinite(Number(expiresIn)) && Number(expiresIn) > 0
    ? Number(expiresIn) * 1000
    : FALLBACK_TOKEN_LIFETIME_MS;

/**
 * A provider option: the host's value when it has one, else the fallback.
 * magpie fills the option's default before the plugin reads it; outside
 * magpie (OpenCode) there is no host value, so the fallback decides.
 */
export function optionEnabled(magpie, options, key, fallback = false) {
  try {
    const value = magpie?.option?.(PROVIDER_ID, key);
    if (typeof value === "boolean") return value;
  } catch {
    /* older host */
  }
  return typeof options?.[key] === "boolean" ? options[key] : fallback;
}

/**
 * Whether the context guard covers a model.
 *
 * The guard exists because SenseNova answers an over-window request with one
 * generic 400 (`inference request is invalid`) that it also uses for
 * tool-shape, schema and reasoning-field failures, so an agent cannot tell an
 * over-window request from a malformed one. DeepSeek answers with the
 * precise Go error (`json: cannot unmarshal ...`), so there the guard adds no
 * disambiguation and only risks mislabelling an error — it stays off for
 * those models.
 */
export function guardCovers(modelId, enabled = true) {
  if (!enabled || !modelId) return false;
  // only the vendor whose 400 is ambiguous
  const id = String(modelId).split("/").pop() || String(modelId);
  return /^sensenova-/i.test(id);
}

/**
 * The sign-in as it is gone: the platform will not take it any more, so the
 * account has to sign in again. The message says what ended it and what to
 * do, instead of a bare "sign in again": the plugin keeps no password (it
 * never stores one), so it cannot sign in by itself.
 */
const ended = (why) =>
  `${why}; sign in again. The plugin keeps no password, so it cannot sign in by itself. Note: SenseNova caps console OAuth sessions at ~2.3 days (54-58 h) even with browser sign-in.`;

const quotaEnded = (why) =>
  `${why} — credit pools are unavailable until you sign in again (SenseNova caps OAuth sessions at ~2.3 days, and the plugin keeps no password). Model calls keep using your API key.`;

/** The browser method needs a Chromium and, on Linux, a display. */
function browserAvailable(explicit) {
  // A connected browser may be remote: its display and binaries are not this machine's.
  if (cdpConfig(process.env.SENSENOVA_BROWSER_CDP).cdp) return true;
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  // the browser the user named: one that isn't there is said by its own error
  if (explicit) return true;
  try {
    return browserCandidates().length > 0;
  } catch {
    return false;
  }
}

function platformSession(cookies) {
  const hosts = [ENDPOINTS.console, ENDPOINTS.iam, ENDPOINTS.token, ENDPOINTS.jwks, ENDPOINTS.api]
    .map(url => new URL(url).hostname);
  return cookies.filter(c => {
    if (!c?.domain || c.partitionKey) return false;
    const host = c.domain.replace(/^\./, "");
    return hosts.some(h => h === host || (c.domain.startsWith(".") && h.endsWith(c.domain)));
  }).map(({ name, value, domain, path, secure, httpOnly, sameSite, expires }) => ({
    name, value, domain, path, secure, httpOnly, sameSite, ...(expires > 0 ? { expires } : {}),
  }));
}

function browserSelectEntries(paths) {
  return browserInstallations(paths).map(({ path, label }) => ({ value: path, hint: path, label }))
}

export async function SenseNovaAuthPlugin({ client, magpie } = {}, options = {}) {
  const baseURL =
    typeof options.baseURL === "string" && options.baseURL.trim()
      ? options.baseURL.trim().replace(/\/+$/, "")
      : ENDPOINTS.api;
  const browserPath = typeof options.browser === "string" && options.browser.trim() ? options.browser.trim() : undefined;
  // Explicit only: an unset variable keeps the local one-off browser.
  const remote = cdpConfig(process.env.SENSENOVA_BROWSER_CDP);
  const browserList = typeof options.browserCandidates === "function" ? options.browserCandidates : undefined;
  /** 用户通过 select prompt 选的浏览器优先；没选就用 options.browser / 机器默认。 */
  const browserPathOf = (chosen) =>
    typeof chosen === "string" && chosen.trim() ? chosen.trim() : browserPath;
  /** 浏览器选择 prompt 的 options：本机真实存在的浏览器（Edge 优先）。 */
  const browserSelectOptions = (() => {
    // the plugin's `browser` option already says which
    if (remote.cdp || browserPath) return undefined;
    try {
      const list = browserList ? browserList() : browserCandidates();
      if (Array.isArray(list) && list.length) return browserSelectEntries(list);
    } catch {
      /* no candidate list -> no options; the authorize() error is the real message */
    }
    return undefined;
  })();
  // One browser -> no prompt: the host draws a button per option and would
  // only offer the single choice again. Two or more -> the user picks which
  // one; none -> the host maps a select prompt's options list, and authorize's
  // "No Chromium browser" error is the message worth showing.
  const browserPrompt = Array.isArray(browserSelectOptions) && browserSelectOptions.length >= 2
    ? [{
        type: "select",
        key: "browser",
        message: "Which browser should open for the sign-in?",
        messages: {
          zh: "登录时使用哪个浏览器？",
          "zh-TW": "登入時使用哪個瀏覽器？",
        },
        options: browserSelectOptions,
      }]
    : [];
  const quotaTtlMs =
    Number.isFinite(Number(options.quotaTtlMs)) && Number(options.quotaTtlMs) > 0
      ? Number(options.quotaTtlMs)
      : DEFAULT_QUOTA_TTL_MS;
  const loginTimeoutMs =
    Number.isFinite(Number(options.loginTimeoutMs)) && Number(options.loginTimeoutMs) > 0
      ? Number(options.loginTimeoutMs)
      : DEFAULT_LOGIN_TIMEOUT_MS;
  const protocol = Object.hasOwn(PROTOCOLS, options.protocol) ? options.protocol : "chat";
  const wire = { ...PROTOCOLS[protocol], protocol };
  // Image-only models are for magpie's Drawers; OpenCode's provider catalogue
  // stays a chat provider (the upstream convention).
  const hostIsMagpie = Boolean(magpie);

  const catalog = createCatalog({ baseURL });
  const quotaCache = new Map(); // sealed access -> { at, value }
  // the accounts whose read got a 403 with a token just renewed, until one passes
  const barred = new Set();
  // Sealed refresh tokens the vendor already answered invalid_grant for on an
  // account that still has a working API key. Keeps host.js from retrying the
  // dead token (or relaunching headless recovery) every 30 min until re-login.
  const deadRefresh = new Set();
  const markDeadRefresh = (...tokens) => {
    for (const t of tokens) {
      if (!t) continue;
      deadRefresh.add(t);
    }
    while (deadRefresh.size > 64) deadRefresh.delete(deadRefresh.values().next().value);
  };
  const planCache = new Map(); // sealed access -> { at, ids }

  const log = (level, message) => {
    try {
      client?.app?.log?.({ body: { service: PROVIDER_ID, level, message: cleanDetail(message) } });
    } catch {
      /* logging is best effort */
    }
  };

  const pruneOn = () => optionEnabled(magpie, options, "prune_old_keys", false);
  const createKeyOn = () => optionEnabled(magpie, options, "create_key", true);

  const apiKeyOf = async (auth) => {
    if (!auth) return "";
    const raw = auth.type === "api" ? (auth.key ?? "") : (auth.apiKey ?? "");
    if (!raw) return "";
    if (String(raw).startsWith("dpapi:")) return unseal(raw);
    return normalizeApiKey(raw);
  };

  const hasUsableApiKey = async (auth) => {
    try {
      return Boolean(await apiKeyOf(auth));
    } catch {
      return false;
    }
  };

  const refreshTokensFor = (auth, refreshToken) =>
    auth?.tokenHost === "browser" ? refreshTokens(refreshToken) : refreshPasswordTokens(refreshToken);

  /**
   * Save a renewed sign-in, tried three times: Hydra has spent the token it
   * replaces, so one that never reaches the store signs the account out at the
   * next start (plugins#1909). One that still fails is said in magpie's log.
   */
  const save = async (body) => {
    if (typeof client?.auth?.set !== "function") return false;
    let why;
    for (let i = 0; i < 3; i++) {
      if (i) await sleep(100 * i);
      try {
        const saved = await client.auth.set({ path: { id: PROVIDER_ID }, body });
        if (saved?.error || saved?.data === false) throw new Error("auth storage declined the write");
        return true;
      } catch (e) {
        why = e;
      }
    }
    try {
      await client?.app?.log?.({
        body: {
          service: PROVIDER_ID,
          level: "error",
          message: `saving the renewed SenseNova sign-in: ${cleanDetail(why?.message ?? why)}; tried again at its next use`,
        },
      });
    } catch {
      /* logging is best effort */
    }
    return false;
  };

  /**
   * Renewals whose save failed, by the refresh token (as stored) each spent:
   * while the store still holds that token, the renewal is used in its place
   * and saved again at the account's next use. Another renewal saved meanwhile
   * stands.
   */
  const unsaved = new Map();

  /** `stored`, or the renewal a failed save left behind for it (saved again now). */
  const withUnsaved = async (stored) => {
    const next = stored?.refresh ? unsaved.get(stored.refresh) : undefined;
    if (!next) return stored;
    if (await save(next)) unsaved.delete(stored.refresh);
    return next;
  };

  const bootModels = () =>
    Object.fromEntries(
      catalogModels(FALLBACK_MODELS, { images: false, protocol: wire.protocol }).map((m) => [
        m.id,
        toConfigModel(m, wire),
      ]),
    );

  const declareModels = () =>
    Object.fromEntries(
      catalogModels(catalog.peek() ?? FALLBACK_MODELS, { images: hostIsMagpie, protocol: wire.protocol }).map((m) => [
        m.id,
        toConfigModel(m, wire),
      ]),
    );

  /** The ids the account's plan covers, or null when the read says nothing. */
  const planIds = async (auth) => {
    const sealed = auth?.access ?? "";
    if (!sealed) return null;
    const cached = planCache.get(sealed);
    if (cached && Date.now() - cached.at < quotaTtlMs) return cached.ids;
    let access;
    try {
      access = await unseal(sealed);
    } catch {
      return null;
    }
    try {
      const raw = await fetchPoolUsage(access);
      if (!Array.isArray(raw?.data?.pools) && !Array.isArray(raw?.pools)) {
        // not the console's shape: the read failed, the plan says nothing
        return null;
      }
      const ids = new Set(
        poolsOf(raw)
          .flatMap((p) => (Array.isArray(p?.model_ids) ? p.model_ids : []))
          .filter((x) => typeof x === "string" && x),
      );
      planCache.set(sealed, { at: Date.now(), ids });
      if (planCache.size > 8) planCache.clear();
      return ids;
    } catch {
      return null;
    }
  };

  /** The usage card, with a 401/403 recovery that only spends a refresh token once. */
  const readUsage = async (getAuth, auth) => {
    if (auth?.refresh && deadRefresh.has(auth.refresh) && (await hasUsableApiKey(auth))) {
      return { error: quotaEnded("the console ended this session"), signIn: "kept" };
    }
    const sealed = auth?.access ?? "";
    const hit = quotaCache.get(sealed);
    if (hit && Date.now() - hit.at < quotaTtlMs) return hit.value;
    const who = auth?.accountId || auth?.username || "";
    let access = "";
    try {
      access = await unseal(sealed);
    } catch (e) {
      const signIn = (await hasUsableApiKey(auth)) ? "kept" : "expired";
      return { error: cleanDetail(e?.message ?? e), signIn };
    }
    try {
      const value = toUsage(await fetchPoolUsage(access), { username: auth.username || auth.accountId || "" });
      quotaCache.set(sealed, { at: Date.now(), value });
      if (quotaCache.size > 8) quotaCache.clear();
      if (who) barred.delete(who);
      if (auth?.refresh) deadRefresh.delete(auth.refresh);
      return value;
    } catch (e) {
      // The console refuses an expired session with 401 or 403 (fetchPoolUsage
      // treats both as a refused session): either one may mean the token is
      // spent, and the renewal is what the read needs. A 403 a new token got
      // too isn't about the token: renewing at each read would spend a
      // refresh token each time for the same answer.
      const kept = { error: cleanDetail(e?.message ?? e), signIn: "kept" };
      if (e?.status !== 401 && (e?.status !== 403 || (who && barred.has(who)))) return kept;
      return inLock((held) => recover(getAuth, auth, held, who));
    }
  };

  /**
   * Runs fn(stored) holding magpie's renewal lock of the account
   * (client.auth.lock), stored being its sign-in as saved now. Another host
   * of magpie's renews the same sign-in under it, and Hydra, which spends a
   * refresh token once, revokes the whole sign-in when one comes again
   * (plugins#332, plugins#2156, yetone/magpie#8763). Without the lock
   * (OpenCode, a magpie before it, whose client answers a method it lacks
   * with a stub that never calls fn) fn
   * runs as before, with nothing stored.
   * A lock that fails before fn runs (magpie couldn't take it, or couldn't
   * read the sign-in as saved now) is thrown on, and nothing is renewed: run
   * without it, fn could spend a refresh token another host spent and saved a
   * moment before (plugins#2156).
   */
  const inLock = async (fn) => {
    const lock = client?.auth?.lock;
    if (typeof lock !== "function") return fn(undefined);
    let ran = false;
    let out;
    await lock.call(client.auth, { path: { id: PROVIDER_ID } }, async (stored) => {
      ran = true;
      out = await fn(stored);
    });
    return ran ? out : fn(undefined);
  };

  /**
   * A usage read turned away (401 or 403): the sign-in renewed and the read made
   * again, under the lock when there is one. held is the sign-in as stored
   * under it: one another host renewed and saved meanwhile is read with,
   * not spent again.
   */
  const recover = async (getAuth, auth, held, who) => {
    // A 401 may be a token the host already renewed; look before spending one.
    const stored = held?.type === "oauth" && held.access && held.refresh ? held : await getAuth();
    const now = await withUnsaved(stored);
    const readWith = async (other) => {
      try {
        const value = toUsage(await fetchPoolUsage(await unseal(other.access)), {
          username: other.username || other.accountId || "",
        });
        quotaCache.set(other.access, { at: Date.now(), value });
        if (quotaCache.size > 8) quotaCache.clear();
        if (who) barred.delete(who);
        return { ...value, signIn: "renewed" };
      } catch (e2) {
        if (e2?.status === 403 && who) barred.add(who);
        return { error: cleanDetail(e2?.message ?? e2), signIn: "kept" };
      }
    };
    if (now?.access && now.access !== auth.access) return readWith(now);
    if (!now?.refresh) {
      if (await hasUsableApiKey(now)) {
        return {
          error: quotaEnded("this sign-in has no refresh token, so credit reads stopped when the access token expired"),
          signIn: "kept",
        };
      }
      return {
        error: ended("this sign-in cannot renew: the console gave no refresh token, so it ends when the access token does"),
        signIn: "expired",
      };
    }
    let spent = "";
    let renewed = false;
    try {
      spent = await unseal(now.refresh);
      const t = await refreshTokensFor(now, spent);
      if (!t?.access_token) throw new Error("refresh returned no access token");
      const next = {
        ...now,
        access: await seal(t.access_token, { log }),
        refresh: await seal(t.refresh_token || (await unseal(now.refresh)), { log }),
        expires: Date.now() + lifetimeOf(t.expires_in),
      };
      if (!(await save(next))) {
        // kept, and saved again at the next use while the store holds the
        // token it spent
        unsaved.set(stored?.refresh || now.refresh, next);
        while (unsaved.size > 32) unsaved.delete(unsaved.keys().next().value);
        return { error: "renewed, but the new tokens could not be saved; tried again at the next use", signIn: "kept" };
      }
      unsaved.delete(stored?.refresh || now.refresh);
      deadRefresh.delete(stored?.refresh);
      deadRefresh.delete(now.refresh);
      renewed = true;
      const value = toUsage(await fetchPoolUsage(t.access_token), {
        username: next.username || next.accountId || "",
      });
      quotaCache.set(next.access, { at: Date.now(), value });
      if (quotaCache.size > 8) quotaCache.clear();
      if (who) barred.delete(who);
      return { ...value, signIn: "renewed" };
    } catch (e2) {
      if (e2?.invalidGrant) {
        // spent by someone else (another process of magpie's), who saved
        // the new pair, or is saving it: that one is used (plugins#1909)
        const stale = [spent, await unseal(stored?.refresh ?? "").catch(() => "")].filter(Boolean);
        const newer = await storedNewer(getAuth, stale);
        if (newer) return readWith(newer);
        const why = `the console ended this session: ${cleanDetail(e2?.message ?? e2)}`;
        if (await hasUsableApiKey(now)) {
          markDeadRefresh(stored?.refresh, now.refresh);
          return { error: quotaEnded(why), signIn: "kept" };
        }
        return { error: ended(why), signIn: "expired" };
      }
      if (renewed && e2?.status === 403 && who) barred.add(who);
      return { error: cleanDetail(e2?.message ?? e2), signIn: "kept" };
    }
  };

  const recovering = new Map();
  const recoverBrowserSession = async (stored) => {
    let cookies;
    try {
      cookies = platformSession(JSON.parse(await unseal(stored.browserSession)));
    } catch {
      return null;
    }
    if (!cookies.length) return null;
    const pkce = createPkce();
    const recoveryTimeoutMs = Math.min(loginTimeoutMs, RECOVERY_TIMEOUT_MS);
    let session;
    try {
      session = remote.cdp
        ? await startCdpCapture({
            cdpURL: remote.cdp,
            browserContextId: stored.metadata?.browserContextId,
            cookies,
            authorizeUrl: buildAuthorizeUrl({ ...pkce, prompt: "" }),
            expectedState: pkce.state,
            timeoutMs: recoveryTimeoutMs,
            log: (message) => log("info", `sensenova: ${message}`),
          })
        : await _internal.startLoginCapture({
            authorizeUrl: buildAuthorizeUrl({ ...pkce, prompt: "" }),
            expectedState: pkce.state,
            timeoutMs: recoveryTimeoutMs,
            headless: true,
            browserPath: browserPathOf(undefined),
            cookies,
            log: (message) => log("info", `sensenova: ${message}`),
          });
    } catch (e) {
      log("warn", `sensenova: browser recovery failed (${cleanDetail(e?.message ?? e)}); using the saved tokens`);
      return null;
    }
    if (!session) return null;
    let keep = false;
    try {
      const { code, state } = await session.result;
      const tokens = await exchangeCode({ code, verifier: pkce.verifier, state });
      if (!tokens?.access_token) throw new Error("the token response has no access_token");
      const { username, uid } = identityFromTokens(tokens);
      const expected = stored.uid || stored.username || stored.accountId;
      if (!expected || (stored.uid ? uid : username) !== expected) {
        throw new Error("the recovered session belongs to another account");
      }
      await fetchPoolUsage(tokens.access_token);
      const next = {
        ...stored,
        access: await seal(tokens.access_token, { log }),
        refresh: await seal(tokens.refresh_token || (await unseal(stored.refresh)), { log }),
        expires: Date.now() + lifetimeOf(tokens.expires_in),
        ...(remote.cdp ? { metadata: { ...stored.metadata, browserContextId: session.browserContextId } } : {}),
      };
      const rotated = platformSession(
        typeof session.cookies === "function" ? await session.cookies().catch(() => []) : [],
      );
      if (rotated.length) next.browserSession = await seal(JSON.stringify(rotated), { log });
      if (!(await save(next))) throw new Error("the recovered session could not be saved");
      keep = true;
      // A host that persists the refresh result replaces the entry: the new
      // context id and session material must travel with the tokens.
      return {
        access: next.access,
        refresh: next.refresh,
        expires: next.expires,
        ...(remote.cdp ? { metadata: next.metadata } : {}),
        ...(next.browserSession ? { browserSession: next.browserSession } : {}),
      };
    } catch (e) {
      log("warn", `sensenova: browser recovery failed (${cleanDetail(e?.message ?? e)}); using the saved tokens`);
      return null;
    } finally {
      await session.close({ keepContext: keep });
    }
  };

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      const p = (cfg.provider[PROVIDER_ID] ??= {});
      p.name ??= "SenseNova Token Plan";
      p.npm ??= wire.npm;
      p.api ??= baseURL;
      p.models = { ...bootModels(), ...(p.models ?? {}) };
    },

    provider: {
      id: PROVIDER_ID,

      async models(provider, { auth } = {}) {
        const declared =
          provider?.models && Object.keys(provider.models).length > 0 ? provider.models : declareModels();
        if (!auth) return declared;

        let apiKey = "";
        try {
          apiKey = await apiKeyOf(auth);
        } catch (e) {
          const detail = cleanDetail(e?.message ?? e);
          log("warn", `sensenova: ${detail}`);
          return fellBack(
            declared,
            detail ? `couldn't read the saved API key (${detail})` : "couldn't read the saved API key — sign in again to replace it",
          );
        }
        // Signed in for quota only: this account serves no models.
        if (!apiKey) return {};

        // User-pinned models are honoured as they are: a plan read that fails
        // (or a read we cannot trust) must keep them, not replace them.
        const coveredOrThrow = async () => {
          const covered = await planIds(auth);
          if (covered === null) throw Object.assign(new Error("plan read failed"), { planFailed: true });
          return covered;
        };
        try {
          // The plan is asked before the catalogue: coverage that names no
          // models ends here, and /models is never called. A key-only account
          // has no console token to read the plan with, so what its key lists
          // is all there is to go on (plugins#1158).
          const covered = auth.type === "api" ? null : await coveredOrThrow();
          if (covered && !covered.size) return {};
          // the listing reads the catalogue raw: the live row is the authority
          // for what a model takes (curated knowledge stays in the bootstrap
          // config, where nothing live has answered yet). Live rows no longer
          // carry supported_features, so normalizeModel fills capabilities
          // from the curated table (else chat-model defaults).
          const rawRows = await catalog.raw(apiKey);
          const live = catalogModels(rawRows.map((r) => normalizeModel(r)).filter(Boolean), {
            images: hostIsMagpie,
            protocol: wire.protocol,
          });
          if (!live.length) {
            return fellBack(declared, "the vendor's catalogue listed no Token Plan models for this protocol");
          }
          const filtered = covered ? filterByPlan(live, covered) : live;
          if (!filtered.length) return {};
          return Object.fromEntries(
            filtered.map((m) => [
              m.id,
              modelOf({
                id: m.id,
                name: m.name,
                context: m.contextLength,
                output: MEASURED_OUTPUT_LIMITS[m.id]?.value ?? m.maxCompletionTokens,
                input_modalities: m.inputModalities,
                // what it gives, as the row says: an image model is listed
                // as one (plugins#2595)
                output_modalities: m.outputModalities,
                // keep what normalizeModel decided: an explicit no-reasoning
                // or no-tools row must not fall back to chat defaults here,
                // and video/variants follow this wire's protocol
                reasoning: m.reasoning,
                supportsTools: m.supportsTools,
                efforts: m.efforts,
                video: wire.video,
                protocol: wire.protocol,
              }),
            ]),
          );
        } catch (e) {
          // The user's own pins survive a failed listing untouched, marked with
          // fellBackWhy so the host explains why the live list isn't shown.
          if (e?.planFailed && provider?.models && Object.keys(provider.models).length) {
            return fellBack(
              provider.models,
              "couldn't read the account's Token Plan coverage (the console session may have expired)",
            );
          }
          // A 401 says this key is refused: advertising models would be a lie.
          // A 403 from /models (e.g. WAF or catalogue permission_denied) keeps
          // the declared models rather than clearing them.
          if (e?.status === 401) return {};
          log("warn", `sensenova: keeping the declared models (${e?.message ?? e})`);
          const why = e?.planFailed
            ? "couldn't read the account's Token Plan coverage (the console session may have expired)"
            : e?.status === 403
              ? "the vendor refused the catalogue request (HTTP 403)"
              : cleanDetail(e?.message ?? e);
          return fellBack(declared, why);
        }
      },
    },

    auth: {
      provider: PROVIDER_ID,
      refreshLead: EARLY_MS,
      rotating: true,
      maxConcurrency: 1,

      options: [
        {
          key: "create_key",
          label: "Create an API key on browser sign-in",
          labels: {
            zh: "浏览器登录时自动创建 API Key",
            "zh-TW": "瀏覽器登入時自動建立 API Key",
            ja: "ブラウザーサインイン時に API Key を自動作成",
            de: "Bei Browser-Anmeldung automatisch einen API Key erstellen",
          },
          description:
            "After a browser sign-in, create a Token Plan API key on the account if this machine has none to reuse.",
          descriptions: {
            zh: "浏览器登录后，如果这台机器上没有可复用的 Key，就在账号里创建一个。",
            "zh-TW": "瀏覽器登入後，如果這台機器上沒有可重用的 Key，就在帳號裡建立一個。",
            ja: "ブラウザーでサインインした後、このマシンに再利用できる Key がなければ、アカウントに 1 つ作成します。",
            de: "Wenn dieser Rechner nach der Browser-Anmeldung keinen wiederverwendbaren Key hat, wird einer auf dem Konto erstellt.",
          },
          default: true,
        },
        {
          key: "prune_old_keys",
          label: "Prune old magpie API keys",
          labels: {
            zh: "清理旧的 magpie API Key",
            "zh-TW": "清理舊的 magpie API Key",
            ja: "古い magpie API Key を削除",
            de: "Alte magpie API Keys löschen",
          },
          description:
            "Keep the newest two keys this sign-in's account created and delete older ones. Manual keys and keys named for another SenseNova account are never touched; a key whose creation time cannot be read is never deleted; two saved sign-ins of the same account share the prefix.",
          descriptions: {
            zh: "只保留本账号最新的两个 Key，删除更旧的。手动创建的 Key、以及名字属于别的 SenseNova 账号的 Key 永不删除；创建时间读不出的 Key 也永不删除；同一账号的两条登录记录共用前缀。",
            "zh-TW": "只保留本帳號最新的兩個 Key，刪除更舊的。手動建立的 Key、以及名字屬於別的 SenseNova 帳號的 Key 永不刪除；建立時間讀不出的 Key 也永不刪除；同一帳號的兩條登入記錄共用前綴。",
            ja: "このアカウントで最新の 2 本だけを残し、それより古いものを削除します。手動で作った Key、および別の SenseNova アカウント名の Key は絶対に削除しません。作成日時を読めない Key も絶対に削除しません。同じアカウントの 2 つのサインイン記録は同じプレフィックスを共有します。",
            de: "Behält die zwei neuesten Keys dieses Kontos und löscht ältere. Manuelle Keys und Keys eines anderen SenseNova-Kontos bleiben unberührt; ein Key ohne lesbare Erstellungszeit wird nie gelöscht; zwei gespeicherte Anmeldungen desselben Kontos teilen das Präfix.",
          },
          confirm: "Old magpie-* keys of this account will be deleted; manual keys and other accounts' keys are kept.",
          confirms: {
            zh: "本账号较旧的 magpie-* Key 会被删除；手动创建的和别的账号的 Key 会保留。",
            "zh-TW": "本帳號較舊的 magpie-* Key 會被刪除；手動建立的和別的帳號的 Key 會保留。",
            ja: "このアカウントの古い magpie-* Key は削除されます。手動で作った Key と、別のアカウントの Key は保持されます。",
            de: "Ältere magpie-* Keys dieses Kontos werden gelöscht; manuell erstellte Keys und Keys anderer Konten bleiben erhalten.",
          },
        },
        {
          key: "context_guard",
          label: "Re-label SenseNova's generic over-window 400",
          labels: {
            zh: "改写 SenseNova 的通用超窗 400",
            "zh-TW": "改寫 SenseNova 的通用超窗 400",
            ja: "SenseNova の汎用オーバーウィンドウ 400 を書き換える",
            de: "Generische Über-Kontext-400 von SenseNova umetikettieren",
          },
          description:
            "Default on. The request is always sent first: HTTP 200 and every non-400 response pass through untouched, so a request the vendor serves is never blocked locally. After an upstream generic 400 (`inference request is invalid`), an estimate of the prompt that reaches the model's declared window re-labels the error as 400 context_length_exceeded, keeping the vendor's message. Off keeps the vendor's original error for every model.",
          descriptions: {
            zh: "默认开启。请求总是先发送：HTTP 200 与所有非 400 响应原样透传，厂商会服务的请求绝不会被本地拦下。收到上游通用 400（`inference request is invalid`）后，如果对提示词的估算达到模型声明窗口，就改写成 400 context_length_exceeded 并保留厂商原文。关闭后所有模型都保留厂商原始错误。",
            "zh-TW": "預設開啟。請求總是先傳送：HTTP 200 與所有非 400 回應原樣透傳，廠商會服務的請求絕不會被本機攔下。收到上游通用 400（`inference request is invalid`）後，如果對提示詞的估算達到模型宣告視窗，就改寫成 400 context_length_exceeded 並保留廠商原文。關閉後所有模型都保留廠商原始錯誤。",
            ja: "既定はオン。リクエストは常に先に送信されます。HTTP 200 とすべての非 400 応答はそのまま通るため、ベンダーが処理するリクエストをローカルで止めることはありません。上流の汎用 400（`inference request is invalid`）の後、プロンプトの推定値がモデルの宣言ウィンドウに達していれば、ベンダーの文言を保持したまま 400 context_length_exceeded に書き換えます。オフにすると全モデルでベンダーの元のエラーを保持します。",
            de: "Standard an. Die Anfrage wird immer zuerst gesendet: HTTP 200 und jede Nicht-400-Antwort gehen unverändert durch, eine vom Anbieter bediente Anfrage wird also nie lokal blockiert. Nach einem generischen Upstream-400 (`inference request is invalid`) wird der Fehler als 400 context_length_exceeded umetikettiert, wenn eine Schätzung des Prompts das deklarierte Fenster erreicht; die Anbietermeldung bleibt erhalten. Aus bewahrt für alle Modelle den ursprünglichen Anbieterfehler.",
          },
          default: true,
        },
        {
          key: "context_guard_generous_estimate",
          label: "Classify with the generous estimate instead of the low one",
          labels: {
            zh: "改用高估判断（而不是低估）",
            "zh-TW": "改用高估判斷（而不是低估）",
            ja: "低めの推定ではなく高めの推定で判定する",
            de: "Mit der großzügigen statt der niedrigen Schätzung klassifizieren",
          },
          description:
            "Default off: the generic 400 is classified with the deliberately low under-count estimate, so a request is re-labelled only when that estimate already reaches the model's declared window. On: the generous, recall-oriented estimate is used instead, re-labelling more generic 400s; it is not a tokenizer or a mathematical upper bound, so a false positive may cause an extra context compaction/retry but never blocks a request the vendor served. Neither estimate proves anything for arbitrary input. Has no effect while context_guard is off.",
          descriptions: {
            zh: "默认关闭：用刻意偏低的低估估算判断通用 400，只有低估本身达到模型声明窗口才改写。打开：改用刻意偏高、偏向召回率的估算，会改写更多通用 400；它不是精确分词也不是数学上界，误判最多多一次上下文压缩与重试，不会阻断厂商已服务的请求。两种估算都不能对任意输入作保证。上面的总开关关闭时此项无效。",
            "zh-TW": "預設關閉：用刻意偏低的低估估算判斷通用 400，只有低估本身達到模型宣告視窗才改寫。開啟：改用刻意偏高、偏向召回率的估算，會改寫更多通用 400；它不是精確分詞也不是數學上界，誤判最多多一次上下文壓縮與重試，不會阻斷廠商已服務的請求。兩種估算都不能對任意輸入作保證。上面的總開關關閉時此項無效。",
            ja: "既定はオフ：意図的に低めの過小推定で汎用 400 を判定し、その推定がモデルの宣言ウィンドウに達したときだけ書き換えます。オン：意図的に高めで再現率重視の推定を使い、より多くの汎用 400 を書き換えます。正確なトークナイザーでも数学的上界でもないため、誤判定でも高々追加のコンテキスト圧縮と再試行が起き、処理済みリクエストを止めることはありません。どちらの推定も任意入力を保証するものではありません。上のスイッチがオフの間は効果がありません。",
            de: "Standard aus: Der generische 400 wird mit der bewusst niedrigen Unterzählung klassifiziert; umetikettiert wird nur, wenn diese Schätzung das deklarierte Fenster erreicht. An: Es wird die großzügige, recall-orientierte Schätzung verwendet, was mehr generische 400er umetikettiert. Sie ist kein genauer Tokenizer und keine mathematische obere Schranke; ein Fehlalarm kostet höchstens eine zusätzliche Komprimierung/Wiederholung und blockiert keine bereits bediente Anfrage. Keine der beiden Schätzungen garantiert etwas für beliebige Eingaben. Ohne Wirkung, solange context_guard aus ist.",
          },
          default: false,
        },
        {
          key: "repair_reasoning_alias",
          label: "Drop the replayed reasoning alias on 6.8 Flash chat",
          labels: {
            zh: "6.8 Flash 聊天时删掉重复 reasoning 字段",
            "zh-TW": "6.8 Flash 聊天時刪掉重複 reasoning 欄位",
            ja: "6.8 Flash のチャットで重複 reasoning フィールドを削除",
            de: "Wiederholten reasoning-Alias bei 6.8-Flash-Chat entfernen",
          },
          description:
            "Default on. magpie#7668: SenseNova 6.8 Flash answers 400 when a chat turn replays both `reasoning` and `reasoning_content`. Before sending, drop only `reasoning` and keep `reasoning_content`, as magpie core does, for the exact measured 6.8 Flash ids on the chat-completions path. Other messages and models pass unchanged. Independent of context_guard: turning that off does not turn this off.",
          descriptions: {
            zh: "默认开启。magpie#7668：SenseNova 6.8 Flash 在聊天轮次同时回放 `reasoning` 和 `reasoning_content` 时返回 400。发送前只删 `reasoning`、保留 `reasoning_content`（与 magpie core 一致），只针对实测的 6.8 Flash id 和 chat-completions 路径。其他消息和模型原样通过。与 context_guard 独立：关掉后者不影响此项。",
            "zh-TW": "預設開啟。magpie#7668：SenseNova 6.8 Flash 在聊天回合同時回放 `reasoning` 和 `reasoning_content` 時回傳 400。傳送前只刪 `reasoning`、保留 `reasoning_content`（與 magpie core 一致），只針對實測的 6.8 Flash id 和 chat-completions 路徑。其他訊息和模型原樣通過。與 context_guard 獨立：關閉後者不影響此項。",
            ja: "既定はオン。magpie#7668：SenseNova 6.8 Flash はチャットターンで `reasoning` と `reasoning_content` の両方を再送すると 400 を返します。送信前に `reasoning` だけを削除し `reasoning_content` は保持します（magpie core と同じ）。対象は実測済みの 6.8 Flash id と chat-completions パスのみ。他のメッセージとモデルは変更しません。context_guard から独立しており、そちらをオフにしても影響しません。",
            de: "Standard an. magpie#7668: SenseNova 6.8 Flash antwortet mit 400, wenn eine Chat-Nachricht `reasoning` und `reasoning_content` zugleich wiederholt. Vor dem Senden wird nur `reasoning` entfernt, `reasoning_content` bleibt erhalten (wie in magpie core). Betroffen sind nur die gemessenen 6.8-Flash-IDs auf dem chat-completions-Pfad; andere Nachrichten und Modelle bleiben unverändert. Unabhängig von context_guard: dessen Ausschalten wirkt sich nicht darauf aus.",
          },
          default: true,
        },
      ],

      methods: [
        {
          type: "oauth",
          label: "Browser sign-in (credit pools + API key)",
          labels: {
            zh: "浏览器登录（看额度；留空新建 Key，粘贴则复用）",
            "zh-TW": "瀏覽器登入（看額度；留空新建 Key，貼上則重用）",
          },
          /**
           * The plugin opens a one-off Chromium itself, captures the OAuth
           * redirect before the console SPA consumes the code, and returns
           * opened:true with url:"" so magpie does not open a second page.
           */
          prompts: [
            ...browserPrompt,
            {
              type: "password",
              key: "apiKey",
              required: false,
              message: "Existing Token Plan API key (optional; paste to reuse, leave empty to create a new one)",
              messages: {
                zh: "已有 Token Plan API Key（可选；粘贴则直接复用不新建，留空会新建一个）",
                "zh-TW": "已有 Token Plan API Key（選填；貼上則直接重用不新建，留空會新建一個）",
              },
              placeholder: "sk-...",
              validate: (v) => {
                const raw = String(v ?? "").trim();
                if (!raw) return undefined;
                const key = normalizeApiKey(raw);
                return key.startsWith("sk-") ? undefined : "the key starts with sk-";
              },
            },
          ],
          async authorize(inputs) {
            // through _internal so a test can stand in for the browser
            if (remote.error) throw new Error(remote.error);
            if (!_internal.browserAvailable(browserPathOf(inputs?.browser))) {
              throw new Error(
                "No Chromium browser was found (or no display is available). Name yours in the plugin's options (`browser`: its executable or folder), or use the account password method or an API key instead.",
              );
            }
            const apiKeyInput = normalizeApiKey(inputs?.apiKey);
            if (apiKeyInput) {
              try {
                await probeApiKey(apiKeyInput, baseURL);
              } catch (e) {
                if (e?.status === 401 || e?.status === 403) {
                  throw new Error("the API key was refused; check it and try again");
                }
                log("warn", `sensenova: API key probe did not finish (${e?.message ?? e})`);
              }
            }
            const pkce = createPkce();
            const authorizeUrl = buildAuthorizeUrl(pkce);
            const session = await _internal.startLoginCapture({
              authorizeUrl,
              expectedState: pkce.state,
              timeoutMs: loginTimeoutMs,
              cdpURL: remote.cdp,
              browserPath: remote.cdp ? undefined : browserPathOf(inputs?.browser),
              log: (message) => log("info", `sensenova: ${message}`),
            });
            const keyNote = apiKeyInput
              ? "the pasted API key will be reused without creating a new key."
              : createKeyOn()
                ? "the plugin creates an API key named magpie-* on this account (or reuses an unmasked one if the console returns it; older magpie-* keys are only deleted when pruning is enabled)."
                : "automatic API key creation is turned off, so this sign-in reads credit pools only.";
            return {
              url: "",
              opened: true,
              instructions: remote.cdp
                ? `An isolated login tab is open in the connected Chromium. Sign in to the SenseNova console there (password, SMS code or QR code); the plugin captures the redirect and ${keyNote}`
                : `A one-off browser window is open. Sign in to the SenseNova console there (password, SMS code or QR code); the plugin captures the redirect and ${keyNote}`,
              method: "auto",
              async callback() {
                let keep = false;
                try {
                  const { code, state } = await session.result;
                  const tokens = await exchangeCode({ code, verifier: pkce.verifier, state });
                  if (!tokens?.access_token) throw new Error("the token response has no access_token");
                  if (!tokens?.refresh_token) throw new Error("the token response has no refresh_token (offline scope missing)");
                  const { username, uid } = identityFromTokens(tokens);
                  // Display names can collide even when the issuer assigns distinct subjects.
                  const accountId = (remote.cdp && uid) || username || uid || `sensenova-${keyFingerprint(tokens.refresh_token)}`;
                  let apiKey = apiKeyInput;
                  if (!apiKey && createKeyOn()) {
                    apiKey = await ensureKey(tokens.access_token, accountId, {
                      baseURL,
                      prune: pruneOn(),
                      log,
                    });
                  }
                  const rawCookies =
                    typeof session.cookies === "function" ? await session.cookies().catch(() => []) : [];
                  const material = platformSession(Array.isArray(rawCookies) ? rawCookies : []);
                  const browserSession = material.length ? await seal(JSON.stringify(material), { log }) : "";
                  const metadata = remote.cdp && session.browserContextId
                    ? { browserContextId: session.browserContextId }
                    : {};
                  const result = {
                    type: "success",
                    accountId,
                    uid,
                    username,
                    refresh: await seal(tokens.refresh_token, { log }),
                    access: await seal(tokens.access_token, { log }),
                    expires: Date.now() + lifetimeOf(tokens.expires_in),
                    ...(apiKey ? { apiKey: await seal(apiKey, { log }) } : {}),
                    ...(browserSession ? { browserSession } : {}),
                    ...(Object.keys(metadata).length ? { metadata } : {}),
                    tokenHost: "browser",
                  };
                  keep = true;
                  return result;
                } catch (e) {
                  return { type: "failed", error: cleanDetail(e?.message ?? e) };
                } finally {
                  await session.close({ keepContext: keep });
                }
              },
            };
          },
        },
        {
          type: "oauth",
          label: "Account password (headless fallback)",
          labels: {
            zh: "账号密码登录（无头环境备用，不保存密码）",
            "zh-TW": "帳號密碼登入（無頭環境備用，不儲存密碼）",
          },
          prompts: [
            {
              type: "input",
              key: "username",
              message: "Your SenseNova console account",
              messages: {
                zh: "商汤日日新控制台账号",
                "zh-TW": "商湯日日新主控台帳號",
              },
              validate: (v) => (String(v ?? "").trim() ? undefined : "account is required"),
            },
            {
              type: "password",
              key: "password",
              message: "Your SenseNova console password (sealed to a JWE before it leaves this machine)",
              messages: {
                zh: "控制台密码（离开本机前加密为 JWE，不保存）",
                "zh-TW": "主控台密碼（離開本機前加密為 JWE，不儲存）",
              },
              validate: (v) => (String(v ?? "").trim() ? undefined : "password is required"),
            },
            {
              type: "password",
              key: "apiKey",
              required: false,
              message: "A Token Plan API key (optional; keeps models running after the ~2.3-day OAuth session ends)",
              messages: {
                zh: "Token Plan API Key（可选；额度会话约 2.3 天到期后模型仍可调用）",
                "zh-TW": "Token Plan API Key（選填；額度工作階段約 2.3 天到期後模型仍可呼叫）",
              },
              placeholder: "sk-...",
              validate: (v) => {
                const raw = String(v ?? "").trim();
                if (!raw) return undefined;
                const key = normalizeApiKey(raw);
                return key.startsWith("sk-") ? undefined : "the key starts with sk-";
              },
            },
          ],
          authorize(inputs) {
            const username = String(inputs?.username ?? "").trim();
            const password = String(inputs?.password ?? "");
            if (!username || !password) throw new Error("enter the console account and password");
            const apiKeyInput = normalizeApiKey(inputs?.apiKey);
            return {
              url: "",
              instructions: "Signs in to the SenseNova console; the password is sealed and never stored.",
              method: "auto",
              async callback() {
                try {
                  const t = await passwordLogin(username, password);
                  if (apiKeyInput) {
                    try {
                      await probeApiKey(apiKeyInput, baseURL);
                    } catch (e) {
                      if (e?.status === 401 || e?.status === 403) {
                        return { type: "failed", error: "the API key was refused; check it and try again" };
                      }
                      log("warn", `sensenova: API key probe did not finish (${e?.message ?? e})`);
                    }
                  }
                  return {
                    type: "success",
                    accountId: username,
                    uid: username,
                    username,
                    access: await seal(t.access, { log }),
                    refresh: await seal(t.refresh, { log }),
                    expires: t.expires,
                    ...(apiKeyInput ? { apiKey: await seal(apiKeyInput, { log }) } : {}),
                    tokenHost: "password",
                  };
                } catch (e) {
                  return { type: "failed", error: cleanDetail(e?.message ?? e) };
                }
              },
            };
          },
        },
        {
          type: "api",
          label: "API key only (models, no credit pools)",
          labels: {
            zh: "仅 API Key（长期可用；不显示额度）",
            "zh-TW": "僅 API Key（長期可用；不顯示額度）",
          },
          keyless: true,
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "Token Plan API key (console → API Keys; not affected by the ~2.3-day OAuth session cap)",
              messages: {
                zh: "Token Plan API Key（控制台 → API Keys；不受 ~2.3 天会话上限影响）",
                "zh-TW": "Token Plan API Key（主控台 → API Keys；不受 ~2.3 天工作階段上限影響）",
              },
              placeholder: "sk-...",
              validate: (v) => (normalizeApiKey(v) ? undefined : "API key is required"),
            },
          ],
          async authorize(inputs) {
            const apiKey = normalizeApiKey(inputs?.apiKey);
            if (!apiKey) return { type: "failed", error: "API key is required" };
            try {
              await probeApiKey(apiKey, baseURL);
            } catch (e) {
              if (e?.status === 401 || e?.status === 403) return { type: "failed", error: cleanDetail(e?.message ?? e) };
              log("warn", `sensenova: API key probe did not finish (${e?.message ?? e})`);
            }
            return {
              type: "success",
              key: await seal(apiKey, { log }),
              metadata: { apiKey: undefined, email: `key:${keyFingerprint(apiKey)}` },
            };
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth();
        const apiKey = await apiKeyOf(auth);
        if (!apiKey) return {};
        // Two independent fetch wrappers:
        // (1) magpie#7668 reasoning-alias repair before sending, with its own
        //     switch (default on); (2) the context guard re-labels a generic
        //     400 after the vendor replied, using the low estimate by default
        //     or the generous one when explicitly opted in.
        const repairOn = optionEnabled(magpie, options, "repair_reasoning_alias", true);
        const guardOn = optionEnabled(magpie, options, "context_guard", true);
        const guardGenerous = optionEnabled(magpie, options, "context_guard_generous_estimate", false);
        // Same table the provider declares: read it per request so a catalog
        // that loads/changes after the loader is cached is still seen.
        const liveModels = () => chatModels(catalog.peek() ?? FALLBACK_MODELS);
        let fetch = globalThis.fetch;
        const rawFetch = fetch;
        fetch = async (...args) => {
          const res = await rawFetch(...args);
          if (res?.status === 404) catalog.invalidate();
          return res;
        };
        fetch = guardOn
          ? guardFetch(fetch, liveModels,
            (modelId) => guardCovers(modelId, guardOn), protocol,
            { generousEstimate: guardGenerous })
          : fetch;
        fetch = repairOn ? reasoningAliasFetch(fetch) : fetch;
        return {
          baseURL,
          apiKey,
          fetch,
        };
      },

      async usage(getAuth) {
        const auth = await getAuth();
        if (!auth) return { error: "not signed in" };
        if (auth.type === "api") {
          return {
            error: "This account uses an API key only: models stay available without the ~2.3-day console session limit; credit pools are not visible.",
            signIn: "kept",
          };
        }
        if (!auth.access) return { error: "not signed in", signIn: "expired" };
        // a renewal whose save failed: saved now, the store still holding the
        // token it spent
        const value = await readUsage(getAuth, unsaved.size ? await withUnsaved(auth) : auth);
        if (value?.error) return value;
        return { ...value, user: auth.username || auth.accountId || value.user || "sensenova" };
      },

      async refresh(stored) {
        if (stored?.type !== "oauth" || !stored.access || !stored.refresh) return undefined;
        // If this refresh token already hit invalid_grant on an account with a
        // working API key, stay silent until the user re-signs in with a new
        // refresh token (no 30-min retry loop, no headless browser popup).
        if (deadRefresh.has(stored.refresh) && (await hasUsableApiKey(stored))) {
          return undefined;
        }
        // a renewal whose save failed, the store still holding the token it
        // spent: handed over here, and magpie saves it, or renewed from when
        // near its end, never the spent token again (plugins#1909). No longer
        // saved again at the next use, which could come between this and
        // magpie's save.
        const kept = unsaved.get(stored.refresh);
        if (kept?.access && kept.expires - Date.now() > EARLY_MS) {
          unsaved.delete(stored.refresh);
          return { access: kept.access, refresh: kept.refresh, expires: kept.expires };
        }
        const tryRecover = async () => {
          const scope = JSON.stringify([
            remote.cdp ? stored.metadata.browserContextId : "local",
            stored.uid,
            stored.accountId,
            stored.refresh,
          ]);
          if (!recovering.has(scope)) {
            recovering.set(scope, recoverBrowserSession(stored).catch(() => null).finally(() => recovering.delete(scope)));
          }
          return recovering.get(scope);
        };
        // External Chromium (CDP): a still-live BrowserContext is the sign-in
        // itself, so recovery keeps its original first place. A local browser
        // sign-in has no such context: the refresh token is tried first (it
        // is the normal path), and only its failure falls back to the saved
        // session cookies — a headless pass must not stall every renewal.
        const cdpRecoverable =
          remote.cdp &&
          stored.tokenHost === "browser" &&
          Boolean(stored.metadata?.browserContextId) &&
          Boolean(stored.browserSession);
        if (cdpRecoverable) {
          const recovered = await tryRecover();
          if (recovered) {
            unsaved.delete(stored.refresh);
            deadRefresh.delete(stored.refresh);
            return recovered;
          }
        }
        const auth = kept?.refresh ? { ...stored, ...kept } : stored;
        let refreshToken = "";
        try {
          refreshToken = await unseal(auth.refresh);
        } catch (e) {
          if (await hasUsableApiKey(auth)) return undefined;
          throw Object.assign(new Error(cleanDetail(e?.message ?? e)), { signIn: "expired" });
        }
        if (!refreshToken) {
          if (await hasUsableApiKey(auth)) return undefined;
          throw Object.assign(
            new Error(ended("this sign-in cannot renew: the console gave no refresh token, so it ends when the access token does")),
            { signIn: "expired" },
          );
        }
        try {
          const t = await refreshTokensFor(auth, refreshToken);
          if (!t?.access_token) throw new Error("refresh returned no access_token");
          if (kept) unsaved.delete(stored.refresh);
          deadRefresh.delete(stored.refresh);
          deadRefresh.delete(auth.refresh);
          return {
            access: await seal(t.access_token, { log }),
            refresh: await seal(t.refresh_token || refreshToken, { log }),
            expires: Date.now() + lifetimeOf(t.expires_in),
          };
        } catch (e) {
          if (e?.invalidGrant) unsaved.delete(stored.refresh);
          if (e?.invalidGrant && (await hasUsableApiKey(auth))) {
            markDeadRefresh(stored.refresh, auth.refresh);
            return undefined;
          }
          if (!remote.cdp && stored.tokenHost === "browser" && stored.browserSession) {
            const recovered = await tryRecover().catch(() => null);
            if (recovered) {
              unsaved.delete(stored.refresh);
              deadRefresh.delete(stored.refresh);
              return recovered;
            }
          }
          const why = cleanDetail(e?.message ?? e);
          const error = new Error(
            e?.invalidGrant ? ended(`the console ended this session: ${why}`) : `refresh failed: ${why}`,
          );
          error.dead = Boolean(e?.invalidGrant);
          if (e?.invalidGrant) error.signIn = "expired";
          throw error;
        }
      },
    },
  };
}

/** Tests point ENDPOINTS at a local fake and replace the crypto/launcher. */
export const _internal = {
  settleMs: SETTLE_MS,
  ENDPOINTS,
  browserName,
  startLoginCapture,
  passwordLogin,
  refreshToken: refreshPasswordTokens,
  ensureKey,
  browserAvailable,
  seal,
  unseal,
  ...walkInternals,
  EARLY_MS,
  modelOf,
  usageOf,
  toUsage,
  poolsOf,
  platformSession,
};

export default SenseNovaAuthPlugin;
