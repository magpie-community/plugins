#!/usr/bin/env node
import { stateDirectory, listSessions } from "../src/store.mjs";
import { editSession } from "../src/activity.mjs";
import { configureRelay } from "../src/provider-relay.mjs";
import { optionsOf } from "../src/options.mjs";

const args = process.argv.slice(2);
const index = args.indexOf("--state-dir");
const directory = stateDirectory(index < 0 ? "" : args.splice(index, 2)[1]);
const json = args.includes("--json");
const command = args[0] || "status";

if (command === "status") {
  const sessions = await listSessions(directory);
  if (json) console.log(JSON.stringify({ directory, sessions }, null, 2));
  else {
    console.log(`State: ${directory}`);
    if (!sessions.length) console.log("No counted sessions yet.");
    for (const item of sessions) {
      console.log(`${item.key}  ${item.agent}:${item.session}${item.subagent ? `/${item.subagent}` : ""}  ${item.version === 2 ? item.role : "legacy"}  ${item.count}/${item.interval}  cycles=${item.cycle}  signals=${item.signals}  ${item.provider}`);
    }
  }
} else if (command === "restore-relay") {
  await configureRelay(optionsOf({ enabled: false, stateDir: directory }), directory);
  console.log("Restored original Magpie provider endpoints. Client addresses were unchanged.");
} else if (command === "reset" && args[1]) {
  const selector = args[1];
  const matches = (await listSessions(directory)).filter(item => item.key === selector || `${item.agent}:${item.session}${item.subagent ? `/${item.subagent}` : ""}` === selector);
  if (matches.length !== 1) throw new Error("Use the exact record key shown by status; the match must be unique.");
  await editSession(directory, matches[0].key, "reset");
  console.log(`Reset ${selector}`);
} else {
  console.log("Usage: magpie-call-compact status [--json] [--state-dir <path>]\n       magpie-call-compact reset <agent:session> [--state-dir <path>]\n       magpie-call-compact restore-relay [--state-dir <path>]");
  process.exitCode = 1;
}
