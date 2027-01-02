// e2e for #2810 in Chromium and WebKit, zh and en, at 1440 and 600 px: a file pasted into the composer (with the file name
// as text beside it, as a file manager copies it), a file dropped, and any file picked with the attachment button all
// become attachments; a PDF shows the "can't read PDFs" note for an Agent that gets its path; the sent message carries
// the PDF as application/pdf. Uses `playwright` from NODE_PATH and the mock Agent, in a throwaway data directory.
// Run: node scripts/e2e-attach.mjs   (E2E_PORT to move off 3519; SHOTS=<dir> to keep screenshots)
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require("playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.E2E_PORT || 3519);
const SHOTS = process.env.SHOTS || "";
const tmp = mkdtempSync(join(tmpdir(), "ac-e2e-attach-"));
const XDG = join(tmp, "xdg");
const PROJ = join(tmp, "proj");
mkdirSync(PROJ, { recursive: true });
writeFileSync(join(PROJ, "a.txt"), "alpha\n");
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const docx = join(tmp, "notes.docx");
writeFileSync(docx, "PK\x03\x04");

let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${extra ? "  " + extra : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const daemon = spawn(process.execPath, [join(root, "daemon/dist/main.js"), "--port", String(PORT), "--data", XDG], {
  env: { ...process.env, AGENT_CONSOLE_MOCK: "1", AGENT_CONSOLE_MOCK_START_MS: "200" },
  stdio: ["ignore", "ignore", "inherit"],
});
let token = null;
for (let i = 0; i < 100 && !token; i++) {
  try { token = JSON.parse(readFileSync(join(XDG, "magpie/agent-console/daemon.json"), "utf8")).token; } catch { await sleep(200); }
}
if (!token) throw new Error("daemon did not start");

async function run(engine, name, lang, width) {
  const browser = await engine.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const tag = `${name} ${lang} ${width}px`;
  try {
    await page.goto(`http://127.0.0.1:${PORT}/?lang=${lang}#t=${encodeURIComponent(token)}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__ws && window.__ws.getState() === "open", null, { timeout: 15000 });
    const call = (m, p) => page.evaluate(([m, p]) => window.__ws.call(m, p), [m, p]);
    await call("settings.set", { patch: { defaultProvider: "mock" } });
    await page.waitForFunction(() => window.__stores?.useData?.getState?.().loaded === true, null, { timeout: 20000 });
    const list = await call("projects.list", {});
    const proj = (Array.isArray(list) ? list : list.projects ?? []).find((p) => p.path === PROJ) ?? (await call("projects.create", { path: PROJ }));
    const t = await call("threads.create", { projectId: proj.id, provider: "mock" });
    const threadId = t.id ?? t.thread?.id;
    await page.evaluate(([p, id]) => window.__stores.useUi.getState().select(p, id), [proj.id, threadId]);
    await page.waitForSelector(".cp-ta", { timeout: 8000 });

    // 1. Paste a PDF the way a file manager copies it: the file, and its name as text
    await page.focus(".cp-ta");
    await page.evaluate((pdf) => {
      const dt = new DataTransfer();
      dt.items.add(new File([pdf], "report.pdf", { type: "application/pdf" }));
      dt.setData("text/plain", "report.pdf");
      document.querySelector(".cp-ta").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PDF);
    await page.waitForFunction(() => [...document.querySelectorAll(".att:not(.up) .att-name")].some((n) => n.textContent === "report.pdf"), null, { timeout: 8000 });
    check(`${tag}: pasted PDF is an attachment`, true);
    check(`${tag}: its name isn't pasted as text`, (await page.$eval(".cp-ta", (t) => t.value)) === "");
    const note = await page.$eval(".att-note", (n) => n.textContent).catch(() => "");
    check(`${tag}: PDF note for an Agent that gets the path`, /PDF/.test(note), JSON.stringify(note));

    // 2. Drop a zip
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["PK\x03\x04"], "bundle.zip", { type: "application/zip" }));
      document.querySelector(".composer").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => [...document.querySelectorAll(".att:not(.up) .att-name")].some((n) => n.textContent === "bundle.zip"), null, { timeout: 8000 });
    check(`${tag}: dropped zip is an attachment`, true);

    // 3. Pick a .docx with the attachment button (the picker takes any file now)
    check(`${tag}: picker has no type filter`, (await page.$eval("input[type=file]", (i) => i.getAttribute("accept"))) === null);
    await (await page.$("input[type=file]")).setInputFiles(docx);
    await page.waitForFunction(() => [...document.querySelectorAll(".att:not(.up) .att-name")].some((n) => n.textContent === "notes.docx"), null, { timeout: 8000 });
    check(`${tag}: picked docx is an attachment`, true);
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}-${lang}-${width}.png`) }); }

    // 4. Send: the message carries the PDF as application/pdf and the timeline shows three file chips
    await page.fill(".cp-ta", "files");
    await page.keyboard.press("Enter");
    let um = null;
    for (let i = 0; i < 50 && !um; i++) {
      const g = await call("threads.get", { id: threadId });
      um = g.events.filter((e) => e.type === "user_message").pop() ?? null;
      if (!um) await sleep(200);
    }
    const mimes = (um?.attachments ?? []).map((a) => `${a.name}=${a.mime}`).sort();
    check(`${tag}: sent with their types`, JSON.stringify(mimes) === JSON.stringify(["bundle.zip=application/octet-stream", "notes.docx=application/octet-stream", "report.pdf=application/pdf"]), JSON.stringify(mimes));
    await page.waitForFunction(() => document.querySelectorAll(".um .mention-name").length >= 3, null, { timeout: 8000 }).catch(() => {});
    check(`${tag}: timeline shows them as file chips, no broken images`, (await page.$$(".um .mention-name")).length >= 3 && (await page.$$(".um .um-img")).length === 0);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${lang}-${width}-sent.png`) });
    check(`${tag}: no page errors`, errors.length === 0, errors.join(" | "));
  } catch (e) {
    check(`${tag}: ran`, false, String(e?.message ?? e).slice(0, 300));
  } finally {
    await browser.close();
  }
}

try {
  for (const [engine, name] of [[chromium, "chromium"], [webkit, "webkit"]]) {
    for (const lang of ["zh", "en"]) for (const width of [1440, 600]) await run(engine, name, lang, width);
  }
} finally {
  daemon.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
