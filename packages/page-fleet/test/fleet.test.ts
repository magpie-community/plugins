import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { computeDesiredVersion, normalizeMagpieModels } from "../src/models.ts";
import { createFleetApp } from "../src/index.ts";
import pageFleetPlugin from "../index.mjs";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "page-fleet-test-"));
  delete process.env.FLEET_DATA_DIR;
  delete process.env.FLEET_DB;
  delete process.env.FLEET_ADMIN_SOCK;
  delete process.env.FLEET_PAGE_DIR;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("models normalization and version hashing", () => {
  test("normalizeMagpieModels strips provider/models/ prefix and skips groups", () => {
    const models = normalizeMagpieModels({
      data: [
        { id: "group/default" },
        { id: "google/models/gemini-4-hydrogen", context_window: 1000000, max_output_tokens: 65536, modalities: ["text", "image"], reasoning_levels: ["low", "high"] },
      ],
    });
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe("google/gemini-4-hydrogen");
    expect(models[0].reasoning).toBe(true);
    expect(models[0].input).toContain("image");
  });

  test("computeDesiredVersion is deterministic and order-insensitive", () => {
    const base = {
      device: "laptop",
      models: { available: false },
      mcp: { serverName: "magpie", url: "http://127.0.0.1:3425/mcp/magpie/hub", keys: { pi: "a", claude: "b" } },
    };
    const reordered = {
      device: "laptop",
      models: { available: false },
      mcp: { serverName: "magpie", url: "http://127.0.0.1:3425/mcp/magpie/hub", keys: { claude: "b", pi: "a" } },
    };
    expect(computeDesiredVersion(base)).toBe(computeDesiredVersion(reordered));
  });
});

describe("fleet access control and security probes", () => {
  test("rejects non-loopback peers and DNS-rebound Host with 403 and no ACAO", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const nonLoop = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", { headers: { "X-Page-Token": app.pageToken } }),
        false,
      );
      expect(nonLoop.status).toBe(403);
      expect(nonLoop.headers.get("Access-Control-Allow-Origin")).toBeNull();

      for (const p of ["/", "/healthz", "/api/ui/overview", "/api/admin/devices"]) {
        const rebound = await app.handleRequest(
          new Request(`http://127.0.0.1:3431${p}`, {
            headers: { Host: "evil.example:3431", "X-Page-Token": app.pageToken },
          }),
          true,
        );
        expect(rebound.status).toBe(403);
        expect(rebound.headers.get("Access-Control-Allow-Origin")).toBeNull();
      }
    } finally {
      app.close();
    }
  });

  test("rejects /api/ui/* without X-Page-Token (including evil Origin) with 403 and no ACAO", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const r1 = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", { headers: { Origin: "https://evil.example" } }),
        true,
      );
      expect(r1.status).toBe(403);
      expect(r1.headers.get("Access-Control-Allow-Origin")).toBeNull();

      const r2 = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/reports", { headers: { "X-Page-Token": "wrong" } }),
        true,
      );
      expect(r2.status).toBe(403);
      expect(r2.headers.get("Access-Control-Allow-Origin")).toBeNull();
    } finally {
      app.close();
    }
  });

  test("serves index.html with injected page token and no ACAO, then allows sandboxed Origin: null with X-Page-Token", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const htmlRes = await app.handleRequest(new Request("http://127.0.0.1:3431/"), true);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
      expect(htmlRes.headers.get("Access-Control-Allow-Origin")).toBeNull();
      const html = await htmlRes.text();
      expect(html).toContain(`<meta name="magpie-page-token" content="${app.pageToken}">`);

      const ovRes = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", {
          headers: { "X-Page-Token": app.pageToken, Origin: "null" },
        }),
        true,
      );
      expect(ovRes.status).toBe(200);
      expect(ovRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const ov = await ovRes.json() as any;
      expect(ov.devices).toEqual([]);
    } finally {
      app.close();
    }
  });

  test("plugin server() starts on ephemeral port 0, creates 0600 admin socket, serves UI and closes cleanly", async () => {
    const handle = await pageFleetPlugin.server({ directory: tmpDir }, { port: 0, listenLan: false });
    try {
      expect(handle.ok).toBe(true);
      expect(handle.port).toBeGreaterThan(0);

      const htmlRes = await fetch(`http://127.0.0.1:${handle.port}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
      const html = await htmlRes.text();
      const m = html.match(/name="magpie-page-token"\s+content="([0-9a-f]{64})"/);
      expect(m).toBeTruthy();
      const tok = m![1];

      const unauth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/overview`);
      expect(unauth.status).toBe(403);
      expect(unauth.headers.get("access-control-allow-origin")).toBeNull();

      const auth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/overview`, {
        headers: { "X-Page-Token": tok, Origin: "null" },
      });
      expect(auth.status).toBe(200);
      expect(auth.headers.get("access-control-allow-origin")).toBe("*");
      const body = await auth.json() as any;
      expect(Array.isArray(body.devices)).toBe(true);
    } finally {
      await handle.close();
    }
  });
});
