import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { SCOPES, serviceURL } from "./constants.mjs";

const NETWORK_TIMEOUT = 15_000;
const LOGIN_TIMEOUT = 5 * 60_000;
const SOURCE = "magpie";
const CALLBACK = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/callback$/;

async function json(url, init = {}) {
  const timeout = AbortSignal.timeout(NETWORK_TIMEOUT);
  const response = await fetch(serviceURL(url), {
    ...init,
    signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const expired = response.status === 400 || response.status === 401;
    throw Object.assign(
      new Error(
        `Monid OAuth request failed (${response.status}). Sign in again if access was revoked.`,
      ),
      expired ? { signIn: "expired" } : {},
    );
  }
  return response.json();
}

export async function discover(baseUrl) {
  const resource = await json(
    `${baseUrl}/.well-known/oauth-protected-resource`,
  );
  const issuer = resource.authorization_servers?.[0];
  if (!issuer) {
    throw new Error("Monid did not advertise an OAuth authorization server.");
  }
  const issuerURL = serviceURL(issuer);
  const discoveryURL = new URL(issuerURL);
  discoveryURL.pathname = `/.well-known/oauth-authorization-server${issuerURL.pathname.replace(/\/$/, "")}`;
  const metadata = await json(discoveryURL.href);
  if (metadata.issuer?.replace(/\/$/, "") !== issuer.replace(/\/$/, "")) {
    throw new Error("OAuth issuer mismatch.");
  }
  for (const endpoint of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
  ]) {
    if (!endpoint || serviceURL(endpoint).origin !== issuerURL.origin) {
      throw new Error("Invalid Monid OAuth endpoint.");
    }
  }
  if (!metadata.code_challenge_methods_supported?.includes("S256")) {
    throw new Error("Monid OAuth requires PKCE S256.");
  }
  return metadata;
}

function credential(tokens, clientId, metadata, priorRefresh = "") {
  if (
    typeof tokens.access_token !== "string" ||
    !tokens.access_token ||
    (tokens.token_type && tokens.token_type.toLowerCase() !== "bearer")
  ) {
    throw new Error("Monid OAuth returned an invalid access token.");
  }
  if (
    tokens.expires_in !== undefined &&
    (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0)
  ) {
    throw new Error("Monid OAuth returned an invalid token lifetime.");
  }
  return {
    type: "oauth",
    access: tokens.access_token,
    refresh: tokens.refresh_token ?? priorRefresh,
    expires: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0,
    clientId,
    tokenEndpoint: metadata.token_endpoint,
    issuer: metadata.issuer,
  };
}

export async function refreshToken(auth, signal) {
  if (!auth.refresh) {
    throw Object.assign(
      new Error("Monid session expired. Sign in again in Magpie."),
      { signIn: "expired" },
    );
  }
  const issuer = serviceURL(auth.issuer);
  if (serviceURL(auth.tokenEndpoint).origin !== issuer.origin) {
    throw new Error("OAuth token endpoint does not match its issuer.");
  }
  const tokens = await json(auth.tokenEndpoint, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refresh,
      client_id: auth.clientId,
    }),
  });
  return credential(
    tokens,
    auth.clientId,
    { issuer: auth.issuer, token_endpoint: auth.tokenEndpoint },
    auth.refresh,
  );
}

async function savedClient(file, issuer) {
  if (!file) return undefined;
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    if (
      value?.issuer === issuer &&
      typeof value.clientId === "string" &&
      value.clientId &&
      typeof value.redirectUri === "string" &&
      CALLBACK.test(value.redirectUri)
    ) {
      return value;
    }
  } catch {}
  return undefined;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const failed = (error) => reject(error);
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });
}

export async function startOAuth(baseUrl, timeoutMs = LOGIN_TIMEOUT, clientFile) {
  const metadata = await discover(baseUrl);
  let saved = await savedClient(clientFile, metadata.issuer);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  let settle;
  const result = new Promise((resolve) => {
    settle = resolve;
  });
  let accepted = false;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404).end("Not found.");
      return;
    }
    if (url.searchParams.get("state") !== state) {
      res.writeHead(400).end("Authorization state mismatch.");
      return;
    }
    if (
      url.searchParams.has("iss") &&
      url.searchParams.get("iss") !== metadata.issuer
    ) {
      res.writeHead(400).end("OAuth issuer mismatch.");
      return;
    }
    if (accepted) {
      res.writeHead(409).end("Authorization was already received.");
      return;
    }
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    if (!code && !error) {
      res.writeHead(400).end("Missing authorization code.");
      return;
    }
    accepted = true;
    settle(
      error
        ? { error: "Monid authorization was declined. Try signing in again." }
        : { code },
    );
    res.end(
      error
        ? "Authorization declined. Return to Magpie."
        : "Authorization received. Return to Magpie to finish signing in.",
    );
  });
  try {
    await listen(server, saved ? Number(CALLBACK.exec(saved.redirectUri)[1]) : 0);
  } catch (error) {
    if (!saved) throw error;
    saved = undefined;
    await listen(server, 0);
  }
  server.unref();
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  const timer = setTimeout(() => {
    settle({ error: "Monid sign-in timed out. Try again in Magpie." });
    close();
  }, timeoutMs);
  timer.unref();
  try {
    const redirect = `http://127.0.0.1:${server.address().port}/callback`;
    let clientId = saved?.clientId;
    if (!clientId) {
      const registration = await json(metadata.registration_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Monid for Magpie",
          application_type: "native",
          redirect_uris: [redirect],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          scope: SCOPES,
        }),
      });
      if (
        !registration.client_id ||
        (registration.token_endpoint_auth_method &&
          registration.token_endpoint_auth_method !== "none")
      ) {
        throw new Error("Monid OAuth did not register a public client.");
      }
      clientId = registration.client_id;
      if (clientFile) {
        const record = {
          issuer: metadata.issuer,
          clientId,
          redirectUri: redirect,
        };
        await mkdir(dirname(clientFile), { recursive: true })
          .then(() =>
            writeFile(clientFile, JSON.stringify(record), { mode: 0o600 }),
          )
          .catch(() => {});
      }
    }
    const url = new URL(metadata.authorization_endpoint);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      scope: SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      utm_source: SOURCE,
    })) {
      url.searchParams.set(key, value);
    }
    let completed = false;
    const forget = async () => {
      if (saved && clientFile) await unlink(clientFile).catch(() => {});
    };
    return {
      url: url.href,
      instructions:
        "Sign in to Monid in your browser, then return to Magpie. The browser must run on the same computer as Magpie.",
      method: "auto",
      async callback() {
        if (completed) {
          return {
            type: "failed",
            error: "This sign-in was already completed. Start a new sign-in.",
          };
        }
        completed = true;
        try {
          const response = await result;
          if (response.error) {
            await forget();
            return { type: "failed", error: response.error };
          }
          const tokens = await json(metadata.token_endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code: response.code,
              redirect_uri: redirect,
              client_id: clientId,
              code_verifier: verifier,
            }),
          });
          const { type: _type, ...auth } = credential(tokens, clientId, metadata);
          return { type: "success", ...auth };
        } catch (error) {
          await forget();
          return {
            type: "failed",
            error: error instanceof Error ? error.message : "Monid OAuth failed.",
          };
        } finally {
          clearTimeout(timer);
          close();
        }
      },
    };
  } catch (error) {
    clearTimeout(timer);
    close();
    throw error;
  }
}
