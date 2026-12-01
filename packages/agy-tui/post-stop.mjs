// agy's PostInvocation hook for a turn with caller tools.
// Written into .agents/plugins/magpie-stop/hooks.json so agy merges it with
// .agents/hooks.json without modifying default-agent.mjs or tool-gate.mjs.
// Once our local MCP server handles one or more tools/call requests in the
// current invocation, it writes the marker file passed as argv[2]; this hook
// then terminates the loop immediately so agy never makes a second model call.
// Nothing but node:fs: it runs on every invocation.
import fs from "node:fs"

const marker = process.argv[2]
const called = Boolean(marker) && fs.existsSync(marker)
process.stdout.write(JSON.stringify(called ? { terminationBehavior: "terminate" } : {}))
