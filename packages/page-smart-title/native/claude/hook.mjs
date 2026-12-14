import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { updateClaude } from "./adapter.mjs";

const state = new URL("./state/", import.meta.url);
const store = {
  async read(id) {
    try { return JSON.parse(await readFile(new URL(id + ".json", state), "utf8")); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
  },
  async write(id, value) {
    await mkdir(state, { recursive: true, mode: 0o700 });
    const tmp = new URL(randomUUID() + ".tmp", state);
    await writeFile(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(tmp, new URL(id + ".json", state));
  },
};

try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  const output = await updateClaude(input, sdk, store);
  if (output) process.stdout.write(JSON.stringify(output));
} catch {
  // An unavailable SDK or unwritable session must never block the user's turn.
  process.stderr.write("Smart Title: Claude Code session name was not updated.\n");
}
