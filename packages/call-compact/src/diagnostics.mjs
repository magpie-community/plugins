import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

// Persist lifecycle metadata beyond the page's 48-event timeline. Keep a fixed
// field list so bodies, credentials and upstream error text cannot enter it.
export async function appendDiagnostics(directory, state, entries) {
  if (!entries.length) return;
  const folder = join(directory, "logs");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const row = {
      at: entry.at, type: entry.type, agent: state.agent, session: state.session,
      subagent: state.subagent, provider: state.provider, model: state.model,
      count: state.count, cycle: state.cycle, lastResponse: state.lastResponse,
      turnLimitPending: state.turnLimitPending === true,
    };
    for (const name of ["requestId", "protocol", "status", "responseStatus", "hasError", "upstreamRequestId", "reason", "errorCode", "errorType", "transportCode", "historyItems", "inputBytes", "maxOutputTokens", "toolCount", "itemTypes", "contentTypes"]) {
      if (entry[name] !== undefined) row[name] = entry[name];
    }
    if (entry.type === "compaction-start" || entry.type === "compaction-failed" || entry.type === "summary-returned") row.summaryModel = state.lastSummaryModel;
    await appendFile(join(folder, `events-${entry.at.slice(0, 10)}.jsonl`), JSON.stringify(row) + "\n", { mode: 0o600 });
  }
}
