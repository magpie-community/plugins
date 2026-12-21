// #2810: any file can be attached, and a PDF reaches Claude Code as a PDF document; the other Agents get its path, with a notice.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { attachmentKind } from "../../daemon/src/util/attachmentKinds.js";
import { buildClaudeContent, CLAUDE_MAX_PDF_BYTES } from "../../daemon/src/providers/claude/content.js";
import { buildCodexInput } from "../../daemon/src/providers/codex/input.js";
import { buildAcpPrompt } from "../../daemon/src/providers/acp/prompt.js";
import { AttachmentStore } from "../../daemon/src/store/attachments.js";
import { createHttpServer } from "../../daemon/src/http.js";
import type { Config } from "../../daemon/src/config.js";

// The smallest PDF a reader opens: one empty page
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);
let dir: string, pdf: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "att-pdf-"));
  pdf = join(dir, "report.pdf");
  writeFileSync(pdf, PDF);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a PDF attachment", () => {
  it("is its own kind", () => {
    expect(attachmentKind("application/pdf")).toBe("pdf");
    expect(attachmentKind("Application/PDF")).toBe("pdf");
  });

  it("reaches Claude Code as a base64 PDF document block, before the text", async () => {
    const r = await buildClaudeContent("summarize", [{ path: pdf, mime: "application/pdf" }]);
    expect(r.blocks).toEqual([
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF.toString("base64") }, title: "report.pdf", context: pdf },
      { type: "text", text: "summarize" },
    ]);
    expect(r.warnings).toEqual([]);
  });

  it("over 20 MB goes to Claude Code by path, with a warning", async () => {
    const big = join(dir, "big.pdf");
    writeFileSync(big, "");
    truncateSync(big, CLAUDE_MAX_PDF_BYTES + 1);
    const r = await buildClaudeContent("hi", [{ path: big, mime: "application/pdf" }]);
    expect(r.blocks).toEqual([{ type: "text", text: `hi\n\nAttached file: ${big}` }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("20 MB");
  });

  it("goes to Codex by path, with a warning", async () => {
    const r = await buildCodexInput("hi", [{ path: pdf, mime: "application/pdf" }]);
    expect(r.items).toEqual([{ type: "text", text: `hi\n\nAttached file: ${pdf}` }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("report.pdf");
  });

  it("goes to an ACP Agent by path even with embeddedContext, with a warning", async () => {
    const r = await buildAcpPrompt("hi", [{ path: pdf, mime: "application/pdf" }], { image: true, audio: true, embeddedContext: true });
    expect(r.blocks).toEqual([
      { type: "text", text: `hi\n\nAttached file: ${pdf}` },
      { type: "resource_link", uri: expect.stringMatching(/^file:.*report\.pdf$/), name: "report.pdf", mimeType: "application/pdf", size: PDF.length },
    ]);
    expect(r.warnings).toHaveLength(1);
  });
});

describe("the attachment store takes any file", () => {
  it("types a saved file from its suffix", async () => {
    const store = new AttachmentStore(join(dir, "store"));
    expect((await store.save("a.pdf", PDF)).mime).toBe("application/pdf");
    expect((await store.save("a.png", Buffer.from("x"))).mime).toBe("image/png");
    expect((await store.save("a.md", Buffer.from("x"))).mime).toBe("text/plain; charset=utf-8");
    expect((await store.save("Makefile", Buffer.from("x"))).mime).toBe("text/plain; charset=utf-8");
    for (const name of ["a.zip", "a.docx", "logo.svg", "a.c++"]) {
      const a = await store.save(name, Buffer.from("x"));
      expect(a.mime).toBe("application/octet-stream");
      expect(a.name).toBe(name);
      expect(a.path).toMatch(/[\\/]a_[0-9a-z]+\.[a-z0-9]+$/);
    }
    for (const name of ["setup.exe", "run.BAT", "x.ps1", "lib.dll", "a.jar"]) await expect(store.save(name, Buffer.from("x"))).rejects.toThrow();
    // ".c++" isn't a plain suffix: kept as .bin on disk, read back by id with the same type
    const odd = await store.save("x.c++", Buffer.from("x"));
    expect(odd.path.endsWith(".bin")).toBe(true);
    expect((await new AttachmentStore(join(dir, "store")).get(odd.id))?.mime).toBe("application/octet-stream");
  });

  it("uploads a PDF and a zip, and serves them back only as downloads", async () => {
    const appDir = join(dir, "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "index.html"), "x");
    const c: Config = { port: 0, dataDir: dir, token: "tok", version: "0.0.0", idleExitMinutes: 60, buildStamp: "0" };
    const server = createHttpServer(c, appDir, new AttachmentStore(join(dir, "attachments")));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    c.port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${c.port}`;
    try {
      for (const [name, body, mime] of [
        ["report.pdf", PDF, "application/pdf"],
        ["bundle.zip", Buffer.from("PK\x03\x04"), "application/octet-stream"],
        ["logo.svg", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "application/octet-stream"],
      ] as const) {
        const up = await fetch(`${base}/api/upload?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "x-agent-console": "tok" }, body });
        expect(up.status).toBe(200);
        const r = (await up.json()) as { id: string; mime: string; name: string };
        expect(r.mime).toBe(mime);
        expect(r.name).toBe(name);
        const got = await fetch(`${base}/attachments/${r.id}?t=tok`);
        expect(got.status).toBe(200);
        expect(got.headers.get("content-type")).toBe(mime);
        expect(got.headers.get("content-disposition")).toBe("attachment");
        expect(got.headers.get("x-content-type-options")).toBe("nosniff");
        expect(Buffer.from(await got.arrayBuffer()).equals(body)).toBe(true);
      }
      // An image is still shown inline
      const up = await fetch(`${base}/api/upload?name=a.png`, { method: "POST", headers: { "x-agent-console": "tok" }, body: "x" });
      const img = await fetch(`${base}/attachments/${((await up.json()) as { id: string }).id}?t=tok`);
      expect(img.headers.get("content-disposition")).toBe(null);
    } finally {
      server.close();
    }
  });
});
