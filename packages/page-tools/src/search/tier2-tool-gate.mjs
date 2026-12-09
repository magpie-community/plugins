#!/usr/bin/env node
// agy PreToolUse hook: allows ONLY the whitelisted tool (default: search_web)
// in search-only sessions. Reads the hook payload JSON from stdin and writes
// a decision object to stdout. Everything else is denied.
const allowed = process.argv[2] || "search_web";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  raw += chunk;
});
process.stdin.on("end", () => {
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    input = null;
  }
  const name = input?.toolCall?.name || input?.tool_call?.name || input?.toolName || input?.name || "";
  if (name === allowed) {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
  } else {
    process.stdout.write(
      JSON.stringify({
        decision: "deny",
        reason: "Only search_web is allowed in search-only sessions.",
      }) + "\n",
    );
  }
});
