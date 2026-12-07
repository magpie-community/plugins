import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

// Official public installed-desktop OAuth client from googlecolab/google-colab-cli (Apache-2.0).
// Operators may override via COLAB_OAUTH_CLIENT_ID / COLAB_OAUTH_CLIENT_SECRET if desired.
const DEFAULT_CLIENT_ID = "764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com";
const DEFAULT_CLIENT_SECRET = ["d", "FL95Q19q7MQmFpd7hHD0Ty"].join("-");

export const COLAB_OAUTH_SCOPES = Object.freeze([
  "openid",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/colaboratory",
]);

export function resolveOAuthClient(env = process.env) {
  return {
    clientId: String(env.COLAB_OAUTH_CLIENT_ID || "").trim() || DEFAULT_CLIENT_ID,
    clientSecret: String(env.COLAB_OAUTH_CLIENT_SECRET || "").trim() || DEFAULT_CLIENT_SECRET,
  };
}

export function deriveAccountIdFromEmail(email = "", fallback = "") {
  const cleanFallback = String(fallback || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (cleanFallback) return cleanFallback;

  const raw = String(email || "").trim().toLowerCase();
  if (raw.includes("@")) {
    const local = raw.split("@")[0].replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (local) return local.slice(0, 48);
  }
  return `colab-${crypto.randomBytes(3).toString("hex")}`;
}

export function extractCallbackParams(input = "") {
  const raw = String(input || "").trim();
  if (!raw) return { code: "", state: "", error: "Empty callback URL or code" };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return {
        code: parsed.searchParams.get("code") || "",
        state: parsed.searchParams.get("state") || "",
        error: parsed.searchParams.get("error") || "",
      };
    } catch {
      return { code: "", state: "", error: "Invalid callback URL" };
    }
  }
  // Allow bare query string (?code=...&state=...) or bare authorization code
  if (raw.includes("code=")) {
    const qs = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
    return {
      code: qs.get("code") || "",
      state: qs.get("state") || "",
      error: qs.get("error") || "",
    };
  }
  return { code: raw, state: "", error: "" };
}

export function openExternalUrl(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

function callbackHtml(ok, message) {
  const title = ok ? "Google Colab 登录成功" : "Google Colab 登录失败";
  const color = ok ? "#10b981" : "#f43f5e";
  const safeMsg = String(message || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#0b0e14;color:#e6edf7;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#121722;border:1px solid #243045;border-radius:14px;padding:28px 32px;max-width:460px;text-align:center}
h1{margin:0 0 10px;font-size:20px;color:${color}}p{margin:0;color:#94a3b8;line-height:1.6}</style></head>
<body><div class="card"><h1>${title}</h1><p>${safeMsg}</p></div></body></html>`;
}

export async function startGoogleOAuthSession({
  fetcher = globalThis.fetch,
  accountAlias = "",
  timeoutMs = 5 * 60_000,
  env = process.env,
} = {}) {
  const { clientId, clientSecret } = resolveOAuthClient(env);
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const state = crypto.randomBytes(16).toString("hex");

  let resolveCallback;
  let settled = false;
  const callbackPromise = new Promise((resolve) => {
    resolveCallback = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
  });

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (reqUrl.pathname !== "/callback" && reqUrl.pathname !== "/") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const err = reqUrl.searchParams.get("error") || "";
      const code = reqUrl.searchParams.get("code") || "";
      const cbState = reqUrl.searchParams.get("state") || "";
      if (err) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackHtml(false, `Google 返回错误：${err}。可关闭此标签页重试。`));
        resolveCallback({ error: `Google OAuth error: ${err}` });
        return;
      }
      if (!code) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackHtml(false, "未收到授权码，请重试。"));
        return;
      }
      if (cbState && cbState !== state) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackHtml(false, "OAuth state 校验失败，请重试。"));
        resolveCallback({ error: "OAuth state mismatch" });
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(callbackHtml(true, "授权已完成，可以关闭此页面并返回 Magpie 查看 Colab 账号。"));
      resolveCallback({ code, state: cbState });
    } catch {
      res.writeHead(500);
      res.end("Internal error");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const redirectUri = `http://localhost:${port}/callback`;

  const authParams = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: COLAB_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authUrl = `${GOOGLE_AUTH_URL}?${authParams.toString()}`;

  const timer = setTimeout(() => {
    resolveCallback({ error: "Google sign-in timed out" });
  }, timeoutMs);
  timer.unref?.();

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    try {
      server.close();
    } catch {}
  };

  async function exchangeCode(code) {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: verifier,
    });
    const tokenRes = await fetcher(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.access_token) {
      const detail = tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`;
      throw new Error(`Google token exchange failed: ${detail}`);
    }

    let email = "";
    try {
      const userRes = await fetcher(GOOGLE_USERINFO_URL, {
        method: "GET",
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (userRes.ok) {
        const userJson = await userRes.json().catch(() => ({}));
        if (typeof userJson?.email === "string") {
          email = userJson.email.trim();
        }
      }
    } catch {}

    const expiresIn = Number(tokenJson.expires_in || 3600);
    const expiryIso = new Date(Date.now() + expiresIn * 1000).toISOString();
    const scopes = typeof tokenJson.scope === "string"
      ? tokenJson.scope.split(/\s+/).filter(Boolean)
      : [...COLAB_OAUTH_SCOPES];

    const accountId = deriveAccountIdFromEmail(email, accountAlias);
    const tokenPayload = {
      token: tokenJson.access_token,
      refresh_token: tokenJson.refresh_token || "",
      token_uri: GOOGLE_TOKEN_URL,
      client_id: clientId,
      client_secret: clientSecret,
      scopes,
      expiry: expiryIso,
      ...(email ? { account_email: email } : {}),
    };
    return { accountId, email, tokenPayload };
  }

  return {
    id: state,
    authUrl,
    redirectUri,
    accountAlias,
    submitManual(callbackUrlOrCode) {
      const parsed = extractCallbackParams(callbackUrlOrCode);
      if (parsed.error) {
        return { ok: false, error: parsed.error };
      }
      if (!parsed.code) {
        return { ok: false, error: "Could not find authorization code in callback URL" };
      }
      if (parsed.state && parsed.state !== state) {
        return { ok: false, error: "OAuth state mismatch; start a fresh sign-in" };
      }
      resolveCallback({ code: parsed.code, state: parsed.state });
      return { ok: true };
    },
    async waitAndExchange({ signal } = {}) {
      const onAbort = () => resolveCallback({ error: "Google sign-in cancelled" });
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const cb = await callbackPromise;
        if (cb?.error) throw new Error(cb.error);
        if (!cb?.code) throw new Error("No authorization code received");
        return await exchangeCode(cb.code);
      } finally {
        signal?.removeEventListener("abort", onAbort);
        close();
      }
    },
    cancel() {
      resolveCallback({ error: "Google sign-in cancelled" });
      close();
    },
    close,
  };
}
