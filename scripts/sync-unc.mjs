#!/usr/bin/env node
import { copyFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const source = "scripts/unc.mjs";

export const uncTargets = [
  "packages/agy-cli/unc.mjs",
  "packages/agy-tui/unc.mjs",
  "packages/zen-free/unc.mjs",
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const target of uncTargets) copyFileSync(resolve(root, source), resolve(root, target));
}
