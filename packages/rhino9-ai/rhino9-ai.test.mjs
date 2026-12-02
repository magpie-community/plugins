import { expect, test } from "bun:test";
import { agent, connect } from "./rhino9-ai.agent.js";
import { discoverMikiRhinoBridge, MikiRhinoBridgeClient, redactBridgeSecrets } from "./miki-bridge.mjs";

test("owns a dedicated MikiRhino config, not a personal agent profile", () => {
  expect(agent).toMatchObject({
    id: "rhino9-ai",
    name: "Magpie-Rhino",
    config: "~/.config/miki-rhino/magpie-connection.json",
    dir: "~/.config/miki-rhino",
    model: "model",
    format: "json",
  });
  expect(agent.ua).toEqual([]);
});

test("writes normalized OpenAI-compatible v1 endpoint and gateway root without rewriting model IDs", () => {
  expect(connect({
    gateway: { url: "http://127.0.0.1:4567", v1: "http://127.0.0.1:4567/v1/", key: "test-key" },
    model: { id: "provider/model/with/slashes" },
  })).toEqual({
    baseUrl: "http://127.0.0.1:4567/v1",
    gatewayUrl: "http://127.0.0.1:4567",
    apiKey: "test-key",
  });

  expect(connect({
    gateway: { url: "http://127.0.0.1:4567", key: "test-key" },
    model: { id: "group/smart-split" },
  })).toEqual({
    baseUrl: "http://127.0.0.1:4567/v1",
    gatewayUrl: "http://127.0.0.1:4567",
    apiKey: "test-key",
  });
});

test("incomplete connections and unsafe URLs throw cleanly", () => {
  expect(() => connect()).toThrow();
  expect(() => connect({ gateway: { url: "http://127.0.0.1:3425", key: "key" } })).toThrow();
  expect(() => connect({
    gateway: { url: "file:///etc/passwd", key: "key" },
    model: { id: "gpt-4.1" },
  })).toThrow();
  expect(() => connect({
    gateway: { url: "http://user:pass@127.0.0.1:3425", key: "key" },
    model: { id: "gpt-4.1" },
  })).toThrow();
});

test("package declares only an agent without a host runtime or external dependencies", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json();
  expect(pkg.magpie.agent).toBe("./rhino9-ai.agent.js");
  expect(pkg.main).toBeUndefined();
  expect(pkg.dependencies).toBeUndefined();
  expect(pkg.scripts?.postinstall).toBeUndefined();
});

test("publication metadata matches the community repository provenance", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json();
  expect(pkg.repository).toEqual({
    type: "git",
    url: "git+https://github.com/magpie-community/plugins.git",
    directory: "packages/rhino9-ai",
  });
  expect(pkg.homepage).toBe("https://github.com/mikidaren/Magpie-Rhino");
});

test("exports hardened MikiRhino bridge helpers", () => {
  expect(typeof discoverMikiRhinoBridge).toBe("function");
  expect(typeof MikiRhinoBridgeClient).toBe("function");
  expect(redactBridgeSecrets("Bearer super-secret-token", "super-secret-token")).not.toContain("super-secret-token");
});
