import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const registryFile = directory => join(directory, "relay-routes.json");
export const IDENTITY_HEADERS = {
  "X-Call-Compact-Session": "${sessionId}",
  "X-Call-Compact-Thread": "${threadId}",
  "X-Call-Compact-Subagent": "${subagentId}",
};

export async function registryAt(directory) {
  try { return JSON.parse(await readFile(registryFile(directory), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return {}; throw error; }
}
