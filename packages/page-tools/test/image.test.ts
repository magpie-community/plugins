import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRuntimeEnv, saveSettings, defaultConfig, type RuntimeEnv } from "../src/config.ts";
import {
  downloadIfUrl,
  fetchImageModels,
  fetchReferenceImage,
  resetImageModelCache,
  resolveImageModel,
} from "../src/image/index.ts";
import { storeBuffer } from "../src/media-store.ts";
import { createToolsApp, startToolsServer } from "../src/index.ts";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "page-tools-image-test-"));
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function makeEnv(configDir: string, magpieLocalUrl: string, port = 3432): RuntimeEnv {
  return loadRuntimeEnv({ configDir, magpieLocalUrl, port });
}

function fakeImageModels() {
  return {
    data: [
      { id: "google/models/gemini-nano-banana-3", display_name: "Nano Banana 3", magpie_label: "Nano Banana 3 · Google", kind: "image" },
      { id: "codex/gpt-image-2", display_name: "GPT Image 2", magpie_label: "GPT Image 2 · Codex", kind: "image" },
    ],
  };
}

describe("image model resolution", () => {
  const cfg = defaultConfig();
  const models = [
    { id: "google/models/gemini-nano-banana-3", label: "Nano" },
    { id: "codex/gpt-image-2", label: "GPT" },
  ];

  test("explicit model in list passes; unknown names available ids; none enabled errors clearly", () => {
    expect(resolveImageModel("codex/gpt-image-2", cfg, models)).toBe("codex/gpt-image-2");
    expect(() => resolveImageModel("dall-e-3", cfg, models)).toThrow(/available: google\/models\/gemini-nano-banana-3, codex\/gpt-image-2/);
    expect(() => resolveImageModel(undefined, cfg, [])).toThrow(/no image model enabled in Magpie/);
    expect(() => resolveImageModel("x", cfg, [])).toThrow(/no image models are enabled/);
  });

  test("omitted model picks configured default when available, else first available", () => {
    expect(resolveImageModel(undefined, cfg, models)).toBe("google/models/gemini-nano-banana-3");
    const cfg2 = defaultConfig();
    cfg2.image.defaultModel = "codex/gpt-image-2";
    expect(resolveImageModel(undefined, cfg2, models)).toBe("codex/gpt-image-2");
    cfg2.image.defaultModel = "not-enabled";
    expect(resolveImageModel(undefined, cfg2, models)).toBe("google/models/gemini-nano-banana-3");
  });
});

describe("fake Magpie image backend", () => {
  let magpie: ReturnType<typeof Bun.serve>;
  let otherHost: ReturnType<typeof Bun.serve>;
  const magpieAuthz: Array<string | null> = [];
  const otherAuthz: Array<string | null> = [];
  const generationBodies: any[] = [];

  beforeAll(() => {
    otherHost = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        otherAuthz.push(req.headers.get("authorization"));
        return new Response(new Uint8Array(PNG_1PX), { headers: { "Content-Type": "image/png" } });
      },
    });
    magpie = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/v1/models") {
          magpieAuthz.push(req.headers.get("authorization"));
          return Response.json(fakeImageModels());
        }
        if (u.pathname === "/v1/images/generations") {
          magpieAuthz.push(req.headers.get("authorization"));
          const body = (await req.json()) as any;
          generationBodies.push(body);
          if (body.prompt === "url-result-other-origin") {
            return Response.json({ data: [{ url: `http://127.0.0.1:${otherHost.port}/img.png` }] });
          }
          if (body.prompt === "url-result-same-origin") {
            return Response.json({ data: [{ url: `http://127.0.0.1:${magpie.port}/result.png` }] });
          }
          return Response.json({ data: [{ b64_json: PNG_1PX.toString("base64") }] });
        }
        if (u.pathname === "/result.png") {
          magpieAuthz.push(req.headers.get("authorization"));
          return new Response(new Uint8Array(PNG_1PX), { headers: { "Content-Type": "image/png" } });
        }
        return new Response("nf", { status: 404 });
      },
    });
  });

  afterAll(() => {
    magpie.stop(true);
    otherHost.stop(true);
  });

  function appEnv(dir: string) {
    const configDir = path.join(tmpDir, dir);
    return { configDir, env: makeEnv(configDir, `http://127.0.0.1:${magpie.port}`) };
  }

  test("model list fetch sends configured gateway key only to the magpie origin", async () => {
    resetImageModelCache();
    const { configDir, env } = appEnv("magpie-a");
    saveSettings({ image: { apiKey: "img-gateway-key-111111" } }, env.dataDir);
    const cfg = (await import("../src/config.ts")).loadSettings(env.dataDir);
    const models = await fetchImageModels(env, cfg, { force: true });
    expect(models.map((m) => m.id)).toContain("codex/gpt-image-2");
    expect(magpieAuthz).toContain("Bearer img-gateway-key-111111");
    expect(configDir).toBeTruthy();
  });

  test("end-to-end generate through MCP uses default/first model and returns signed files link", async () => {
    resetImageModelCache();
    const configDir = path.join(tmpDir, "magpie-e2e");
    const srv = await startToolsServer({ port: 0, configDir, magpieLocalUrl: `http://127.0.0.1:${magpie.port}` });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      const token = fs.readFileSync(path.join(dataDir, "tools-mcp-token"), "utf8").trim();
      const res = await fetch(`http://127.0.0.1:${srv.port}/mcp/image`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "generate_image", arguments: { prompt: "a blue plane" } },
        }),
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as any;
      expect(rpc.error).toBeUndefined();
      const text = rpc.result.content.find((c: any) => c.type === "text").text;
      const meta = JSON.parse(text);
      expect(meta.model).toBe("google/models/gemini-nano-banana-3");
      expect(meta.images[0].url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${srv.port}/files/`));
      expect(meta.images[0].url).toContain("sig=");
      expect(rpc.result.content.some((c: any) => c.type === "image")).toBe(true);
      // generation request carried no Authorization (no key configured)
      const genAuth = magpieAuthz[magpieAuthz.length - 1];
      expect(genAuth).toBeNull();
    } finally {
      await srv.close();
    }
  });

  test("explicit unknown model returns MCP error naming available ids", async () => {
    resetImageModelCache();
    const configDir = path.join(tmpDir, "magpie-err");
    const srv = await startToolsServer({ port: 0, configDir, magpieLocalUrl: `http://127.0.0.1:${magpie.port}` });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      const token = fs.readFileSync(path.join(dataDir, "tools-mcp-token"), "utf8").trim();
      const res = await fetch(`http://127.0.0.1:${srv.port}/mcp/image`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "generate_image", arguments: { prompt: "x", model: "dall-e-3" } },
        }),
      });
      const rpc = (await res.json()) as any;
      const errText = rpc.error?.message || JSON.stringify(rpc.result);
      expect(errText).toContain("dall-e-3");
      expect(errText).toContain("codex/gpt-image-2");
    } finally {
      await srv.close();
    }
  });

  test("result URL on another private origin is blocked by the SSRF guard", async () => {
    resetImageModelCache();
    const configDir = path.join(tmpDir, "magpie-keytest");
    const env = makeEnv(configDir, `http://127.0.0.1:${magpie.port}`);
    saveSettings({ image: { apiKey: "img-gateway-key-222222" } }, env.dataDir);
    const { loadSettings } = await import("../src/config.ts");
    const cfg = loadSettings(env.dataDir);
    otherAuthz.length = 0;
    // otherHost is loopback but NOT the magpie origin -> the guard must block it
    await expect(
      downloadIfUrl({ url: `http://127.0.0.1:${otherHost.port}/img.png` }, env, cfg, 5000),
    ).rejects.toThrow(/not allowed|private/i);
    expect(otherAuthz).toEqual([]);
  });

  test("public non-private other origin result url fetched keyless", async () => {
    resetImageModelCache();
    const configDir = path.join(tmpDir, "magpie-keytest2");
    const env = makeEnv(configDir, `http://127.0.0.1:${magpie.port}`);
    saveSettings({ image: { apiKey: "img-gateway-key-333333" } }, env.dataDir);
    const { loadSettings } = await import("../src/config.ts");
    const cfg = loadSettings(env.dataDir);
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchFn = async (input: string, init?: RequestInit) => {
      seen.push({ url: input, auth: new Headers(init?.headers).get("authorization") });
      return new Response(new Uint8Array(PNG_1PX), { status: 200, headers: { "Content-Type": "image/png" } });
    };
    const lookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const img = await downloadIfUrl({ url: "https://public.example.com/img.png" }, env, cfg, 5000, { fetchFn, lookupFn });
    expect(img).not.toBeNull();
    expect(seen[0].auth).toBeNull();
  });

  test("same-origin result url carries the key; cross-origin redirect strips it", async () => {
    resetImageModelCache();
    const configDir = path.join(tmpDir, "magpie-keytest3");
    const env = makeEnv(configDir, `http://127.0.0.1:${magpie.port}`);
    saveSettings({ image: { apiKey: "img-gateway-key-444444" } }, env.dataDir);
    const { loadSettings } = await import("../src/config.ts");
    const cfg = loadSettings(env.dataDir);
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchFn = async (input: string, init?: RequestInit) => {
      seen.push({ url: input, auth: new Headers(init?.headers).get("authorization") });
      if (seen.length === 1) {
        return new Response(null, { status: 302, headers: { Location: "https://public.example.com/final.png" } });
      }
      return new Response(new Uint8Array(PNG_1PX), { status: 200, headers: { "Content-Type": "image/png" } });
    };
    const lookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const img = await downloadIfUrl(
      { url: `http://127.0.0.1:${magpie.port}/result.png` },
      env,
      cfg,
      5000,
      { fetchFn, lookupFn },
    );
    expect(img).not.toBeNull();
    expect(seen[0].auth).toBe("Bearer img-gateway-key-444444");
    expect(seen[1].auth).toBeNull();
  });

  test("private result URLs are blocked unless exactly the magpie origin", async () => {
    const configDir = path.join(tmpDir, "magpie-ssrf");
    const env = makeEnv(configDir, `http://127.0.0.1:${magpie.port}`);
    const cfg = defaultConfig();
    // private non-magpie loopback blocked even though it is a real open port
    await expect(downloadIfUrl({ url: `http://127.0.0.1:${otherHost.port}/x.png` }, env, cfg, 3000)).rejects.toThrow(/not allowed|private/i);
    // private literal variants rejected by the guard before any network use
    for (const u of ["http://[::ffff:127.0.0.1]/x.png", "http://[::ffff:7f00:1]/x.png", "http://10.0.0.5/x.png"]) {
      await expect(downloadIfUrl({ url: u }, env, cfg, 3000)).rejects.toThrow(/not allowed|private/i);
    }
  });
});

describe("reference image SSRF guard", () => {
  test("rejects IPv4-mapped IPv6 loopback forms", async () => {
    for (const u of ["http://[::ffff:127.0.0.1]/a.png", "http://[::ffff:7f00:1]/a.png"]) {
      await expect(fetchReferenceImage(u, 3000)).rejects.toThrow(/not allowed|private/i);
    }
  });

  test("rejects DNS name resolving to private addresses via injected lookup", async () => {
    const lookupFn = async () => [{ address: "10.1.2.3", family: 4 }];
    await expect(
      fetchReferenceImage("https://evil.example.com/a.png", 3000, { lookupFn }),
    ).rejects.toThrow(/private/i);
  });

  test("rejects redirect chains landing on loopback", async () => {
    const lookupFn = async (host: string) => {
      if (host === "public.example.com") return [{ address: "93.184.216.34", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    };
    const fetchFn = async () =>
      new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:9999/secret.png" } });
    await expect(
      fetchReferenceImage("https://public.example.com/a.png", 3000, { lookupFn, fetchFn }),
    ).rejects.toThrow(/not allowed|private/i);
  });

  test("oversized bodies are rejected via content-length and via streaming cap", async () => {
    const lookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    // content-length over the cap
    const bigLen = async () =>
      new Response(new Uint8Array(10), { status: 200, headers: { "Content-Type": "image/png", "Content-Length": String(26 * 1024 * 1024) } });
    await expect(fetchReferenceImage("https://public.example.com/big.png", 3000, { lookupFn, fetchFn: bigLen })).rejects.toThrow(/too large/i);
    // no content-length but streamed past the cap
    const streamBig = async () =>
      new Response(new ReadableStream({
        start(controller) {
          const chunk = new Uint8Array(1024 * 1024);
          for (let i = 0; i < 30; i++) controller.enqueue(chunk);
          controller.close();
        },
      }), { status: 200, headers: { "Content-Type": "image/png" } });
    await expect(fetchReferenceImage("https://public.example.com/big.png", 3000, { lookupFn, fetchFn: streamBig })).rejects.toThrow(/too large/i);
  });

  test("accepts data URIs and public URLs", async () => {
    const dataUri = `data:image/png;base64,${PNG_1PX.toString("base64")}`;
    const img = await fetchReferenceImage(dataUri, 3000);
    expect(img.mimeType).toBe("image/png");
    const lookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const fetchFn = async () => new Response(new Uint8Array(PNG_1PX), { status: 200, headers: { "Content-Type": "image/png" } });
    const img2 = await fetchReferenceImage("https://public.example.com/a.png", 3000, { lookupFn, fetchFn });
    expect(img2.buf.byteLength).toBe(PNG_1PX.byteLength);
  });
});

describe("media store signatures and publicUrl", () => {
  test("signed files serve 200, tamper 403, expiry 410", async () => {
    const configDir = path.join(tmpDir, "magpie-media");
    const srv = await startToolsServer({ port: 0, configDir, magpieLocalUrl: "http://127.0.0.1:1" });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      const rec = storeBuffer(PNG_1PX, "image/png", undefined, dataDir, `http://127.0.0.1:${srv.port}`);
      const u = new URL(rec.url);
      const ok = await fetch(u.toString());
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("image/png");
      // tampered signature
      const tampered = new URL(rec.url);
      tampered.searchParams.set("sig", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
      expect((await fetch(tampered.toString())).status).toBe(403);
      // expired
      const expired = new URL(rec.url);
      expired.searchParams.set("exp", "1000");
      // recompute impossible without secret; expired check happens before sig compare
      expect((await fetch(expired.toString())).status).toBe(410);
    } finally {
      await srv.close();
    }
  });

  test("publicUrl validation: non-http(s), query/fragment, garbage all fall back to loopback", () => {
    const dir = path.join(tmpDir, "pubval");
    const base = { configDir: dir, port: 4321 };
    expect(loadRuntimeEnv({ ...base, publicUrl: "https://api.example.com/page-tools" }).publicUrl).toBe("https://api.example.com/page-tools");
    expect(loadRuntimeEnv({ ...base, publicUrl: "https://api.example.com/page-tools/" }).publicUrl).toBe("https://api.example.com/page-tools");
    expect(loadRuntimeEnv({ ...base, publicUrl: "http://192.0.2.1:8443/x" }).publicUrl).toBe("http://192.0.2.1:8443/x");
    for (const bad of [
      "ftp://example.com/x",
      "https://example.com/x?token=1",
      "https://example.com/x#frag",
      "not a url",
      "//example.com/x",
      "javascript:alert(1)",
      "",
    ]) {
      expect(loadRuntimeEnv({ ...base, publicUrl: bad }).publicUrl).toBe("http://127.0.0.1:4321");
    }
  });

  test("publicUrl option is used for files links instead of the bound port", async () => {
    const configDir = path.join(tmpDir, "magpie-puburl");
    const srv = await startToolsServer({
      port: 0,
      configDir,
      magpieLocalUrl: "http://127.0.0.1:1",
      publicUrl: "https://api.example.com/page-tools",
    });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      const env = loadRuntimeEnv({ configDir, port: srv.port, publicUrl: "https://api.example.com/page-tools" });
      const rec = storeBuffer(PNG_1PX, "image/png", undefined, env.dataDir, env.publicUrl);
      expect(rec.url.startsWith("https://api.example.com/page-tools/files/")).toBe(true);
    } finally {
      await srv.close();
    }
  });
});

describe("two-folder configDir isolation for image", () => {
  test("each configDir reads its own image settings", async () => {
    const dirA = path.join(tmpDir, "iso-A");
    const dirB = path.join(tmpDir, "iso-B");
    const envA = makeEnv(dirA, "http://127.0.0.1:1");
    const envB = makeEnv(dirB, "http://127.0.0.1:1");
    saveSettings({ image: { defaultModel: "model-from-A", apiKey: "key-A-123456" } }, envA.dataDir);
    saveSettings({ image: { defaultModel: "model-from-B" } }, envB.dataDir);
    const { loadSettings } = await import("../src/config.ts");
    expect(loadSettings(envA.dataDir).image.defaultModel).toBe("model-from-A");
    expect(loadSettings(envB.dataDir).image.defaultModel).toBe("model-from-B");
    expect(loadSettings(envB.dataDir).image.apiKey).toBe("");
    expect(envA.dataDir).not.toBe(envB.dataDir);
  });
});
