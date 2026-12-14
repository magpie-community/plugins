// Only the policy path enters argv. Prompt and reply text stay on stdin.
import { pathToFileURL } from "node:url";

import { existsSync } from "node:fs";
const bundled = new URL("../magpie-smart-title/title-policy.mjs", import.meta.url);
const policy = process.argv[2] ? pathToFileURL(process.argv[2]) : existsSync(bundled) ? bundled : new URL("../../../title-policy.mjs", import.meta.url);
const { deriveTitle } = await import(policy);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
process.stdout.write(JSON.stringify(deriveTitle(input)));
