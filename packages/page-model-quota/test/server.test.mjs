import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../lib/server.mjs";

// The page carries its service's key, so only magpie's window may put it
// in a frame: a website that laid it over its own could have it clicked.
test("only magpie's window may frame the page", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "model-quota-"));
  const s = await startServer({ port: 0, configDir });
  try {
    const page = await fetch(`http://127.0.0.1:${s.port}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);
    assert.equal(
      page.headers.get("content-security-policy"),
      `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
    );
  } finally {
    await s.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});
