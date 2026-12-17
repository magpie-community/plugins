import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { get } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, startOAuth } from "../src/oauth.mjs";

const previousFetch = globalThis.fetch;
const dirs = [];

function home() {
  const dir = mkdtempSync(join(tmpdir(), "monid-oauth-"));
  dirs.push(dir);
  return dir;
}

function metadata(overrides = {}) {
  return {
    issuer: "https://clerk.app.monid.ai",
    authorization_endpoint: "https://clerk.app.monid.ai/oauth/authorize",
    token_endpoint: "https://clerk.app.monid.ai/oauth/token",
    registration_endpoint: "https://clerk.app.monid.ai/oauth/register",
    code_challenge_methods_supported: ["S256"],
    ...overrides,
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockDiscovery(extra) {
  return async (url, init) => {
    const target = String(url);
    if (target === "https://mcp.monid.ai/.well-known/oauth-protected-resource") {
      return json({ authorization_servers: ["https://clerk.app.monid.ai"] });
    }
    if (target === "https://clerk.app.monid.ai/.well-known/oauth-authorization-server") {
      return json(metadata());
    }
    if (extra) return extra(target, init);
    throw new Error(`unexpected url ${target}`);
  };
}

function getURL(url) {
  return new Promise((resolve, reject) => {
    get(url, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    }).on("error", reject);
  });
}

afterEach(() => {
  globalThis.fetch = previousFetch;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("discovers Monid's protected resource and authorization server", async () => {
  const seen = [];
  const base = mockDiscovery();
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    return base(url, init);
  };
  const meta = await discover("https://mcp.monid.ai");
  assert.equal(meta.issuer, "https://clerk.app.monid.ai");
  assert.equal(meta.registration_endpoint, "https://clerk.app.monid.ai/oauth/register");
  assert.deepEqual(seen, [
    "https://mcp.monid.ai/.well-known/oauth-protected-resource",
    "https://clerk.app.monid.ai/.well-known/oauth-authorization-server",
  ]);
});

test("rejects issuer mismatch and missing PKCE", async () => {
  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth-protected-resource")) {
      return json({ authorization_servers: ["https://clerk.app.monid.ai"] });
    }
    return json(metadata({ issuer: "https://evil.example" }));
  };
  await assert.rejects(() => discover("https://mcp.monid.ai"), /issuer mismatch/);

  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth-protected-resource")) {
      return json({ authorization_servers: ["https://clerk.app.monid.ai"] });
    }
    return json(metadata({ code_challenge_methods_supported: [] }));
  };
  await assert.rejects(() => discover("https://mcp.monid.ai"), /PKCE S256/);
});

test("registers a public client, opens the authorize URL and exchanges the code", async () => {
  let registration;
  let tokenRequest;
  const base = mockDiscovery(async (target, init) => {
    if (target === "https://clerk.app.monid.ai/oauth/register") {
      registration = JSON.parse(init.body);
      return json({ client_id: "client-123", token_endpoint_auth_method: "none" }, 201);
    }
    if (target === "https://clerk.app.monid.ai/oauth/token") {
      tokenRequest = new URLSearchParams(String(init.body));
      return json({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    throw new Error(`unexpected url ${target}`);
  });
  globalThis.fetch = base;

  const login = await startOAuth(
    "https://mcp.monid.ai",
    5_000,
    join(home(), "monid-oauth-client.json"),
  );
  assert.equal(registration.client_name, "Monid for Magpie");
  assert.equal(registration.token_endpoint_auth_method, "none");
  assert.deepEqual(registration.grant_types, ["authorization_code", "refresh_token"]);
  assert.equal(registration.redirect_uris.length, 1);

  const url = new URL(login.url);
  assert.equal(url.origin, "https://clerk.app.monid.ai");
  assert.equal(url.pathname, "/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), "client-123");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("scope"), "openid profile email offline_access user:org:read");
  assert.equal(url.searchParams.get("redirect_uri"), registration.redirect_uris[0]);

  const callback = login.callback();
  const redirect = new URL(url.searchParams.get("redirect_uri"));
  redirect.searchParams.set("code", "auth-code-1");
  redirect.searchParams.set("state", url.searchParams.get("state"));
  redirect.searchParams.set("iss", "https://clerk.app.monid.ai");
  const status = await getURL(redirect.href);
  assert.equal(status, 200);

  const result = await callback;
  assert.equal(result.type, "success");
  assert.equal(result.access, "access-1");
  assert.equal(result.refresh, "refresh-1");
  assert.equal(result.clientId, "client-123");
  assert.equal(result.tokenEndpoint, "https://clerk.app.monid.ai/oauth/token");
  assert.equal(result.issuer, "https://clerk.app.monid.ai");
  assert.equal(tokenRequest.get("grant_type"), "authorization_code");
  assert.equal(tokenRequest.get("code"), "auth-code-1");
  assert.equal(tokenRequest.get("redirect_uri"), registration.redirect_uris[0]);
  assert.ok(tokenRequest.get("code_verifier"));
});
