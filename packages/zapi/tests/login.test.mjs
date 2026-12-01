import assert from "node:assert/strict";
import test from "node:test";
import { browserLogin } from "../lib/login.mjs";
import { Connector } from "../lib/connector.mjs";
import { MemoryVault } from "../lib/vault.mjs";

test("browser login page serves registration and only accepts its own loopback origin", async () => {
  const connector = new Connector({ vault: new MemoryVault(), client: {
    login: async inputs => {
      if (!inputs.temporary_token) return { requires_2fa: true, temp_token: "synthetic-challenge" };
      assert.deepEqual(inputs, { temporary_token: "synthetic-challenge", code: "123456" });
      return { access_token: "synthetic-access" };
    },
    me: async () => ({ id: 123 }), keys: async () => [], rates: async () => ({}),
    groups: async () => [], settings: async () => ({}),
  } });
  const login = await browserLogin(connector);
  try {
    const page = await fetch(login.url);
    const html = await page.text();
    assert.match(html, /立即注册/);
    assert.match(html, /https:\/\/api\.zicc\.cc\/register\?aff=S6HWZVHQ8SGP/);
    assert.equal((await fetch(login.url + "login.js")).status, 200);
    const wrong = await fetch(login.url + "authenticate", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://wrong.invalid" },
      body: JSON.stringify({ email: "test@example.invalid", password: "synthetic-password" }),
    });
    assert.equal(wrong.status, 403);
    const challenge = await fetch(login.url + "authenticate", {
      method: "POST", headers: { "content-type": "application/json", origin: new URL(login.url).origin },
      body: JSON.stringify({ email: "test@example.invalid", password: "synthetic-password" }),
    });
    assert.equal(challenge.status, 200);
    assert.deepEqual(await challenge.json(), { twoFactor: true, temporary_token: "synthetic-challenge" });
    const success = await fetch(login.url + "authenticate", {
      method: "POST", headers: { "content-type": "application/json", origin: new URL(login.url).origin },
      body: JSON.stringify({ temporary_token: "synthetic-challenge", code: "123456" }),
    });
    assert.equal(success.status, 200);
    assert.equal((await login.callback()).type, "success");
  } finally { login.close(); }
});
