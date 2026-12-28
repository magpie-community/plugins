import type { Database } from "bun:sqlite";
import { readModelKeys, type FleetConfig } from "./config.ts";
import { getAgentKeys, listDevices, type ReportRow } from "./db.ts";
import { computeDesiredVersion, type ModelCatalogService } from "./models.ts";
import type { LedgerPoller } from "./ledger.ts";

interface AggRow {
  device: string;
  agent: string;
  calls_24h: number;
  calls_7d: number;
  failures_24h: number;
  failures_7d: number;
  tokens_24h: number;
  tokens_7d: number;
  last_ts: string | null;
}

function queryAggregates(db: Database, source: "mcp" | "model", since24h: number, since7d: number): AggRow[] {
  return db
    .query(
      `SELECT
         device,
         agent,
         SUM(CASE WHEN ts_ms >= ? THEN 1 ELSE 0 END) AS calls_24h,
         SUM(CASE WHEN ts_ms >= ? THEN 1 ELSE 0 END) AS calls_7d,
         SUM(CASE WHEN ts_ms >= ? AND failed = 1 THEN 1 ELSE 0 END) AS failures_24h,
         SUM(CASE WHEN ts_ms >= ? AND failed = 1 THEN 1 ELSE 0 END) AS failures_7d,
         SUM(CASE WHEN ts_ms >= ? THEN input_tokens + output_tokens + cache_read + cache_write ELSE 0 END) AS tokens_24h,
         SUM(CASE WHEN ts_ms >= ? THEN input_tokens + output_tokens + cache_read + cache_write ELSE 0 END) AS tokens_7d,
         MAX(ts) AS last_ts
       FROM usage_events
       WHERE source = ? AND device != ''
       GROUP BY device, agent`,
    )
    .all(since24h, since7d, since24h, since7d, since24h, since7d, source) as AggRow[];
}

function formatReport(r: ReportRow | null) {
  if (!r) return null;
  let targets: unknown[] = [];
  try {
    targets = JSON.parse(r.targets_json);
  } catch {}
  return {
    id: r.id,
    device: r.device,
    receivedAt: r.received_at,
    cliVersion: r.cli_version,
    version: r.version,
    startedAt: r.started_at,
    durationMs: r.duration_ms,
    dryRun: r.dry_run === 1,
    result: r.result,
    error: r.error,
    targets,
  };
}

export async function buildOverview(
  db: Database,
  cfg: FleetConfig,
  modelsSvc: ModelCatalogService,
  poller: LedgerPoller,
) {
  const now = Date.now();
  const since24h = now - 24 * 60 * 60 * 1000;
  const since7d = now - 7 * 24 * 60 * 60 * 1000;
  const devices = listDevices(db);
  const mcpAggs = queryAggregates(db, "mcp", since24h, since7d);
  const modelAggs = queryAggregates(db, "model", since24h, since7d);

  const mcpByDevice = new Map<string, Map<string, AggRow>>();
  for (const row of mcpAggs) {
    let m = mcpByDevice.get(row.device);
    if (!m) {
      m = new Map();
      mcpByDevice.set(row.device, m);
    }
    m.set(row.agent, row);
  }

  const modelByDevice = new Map<string, Map<string, AggRow>>();
  for (const row of modelAggs) {
    let m = modelByDevice.get(row.device);
    if (!m) {
      m = new Map();
      modelByDevice.set(row.device, m);
    }
    m.set(row.agent, row);
  }

  const modelKeys = readModelKeys(cfg.modelKeysFile);
  const hubUrl = `${cfg.magpiePublicUrl}/mcp/magpie/hub`;

  const deviceViews = await Promise.all(
    devices.map(async (d) => {
      let agents: string[] = [];
      try {
        agents = JSON.parse(d.agents_json);
      } catch {}
      const keys = getAgentKeys(db, d.name);
      const keyMap: Record<string, string> = {};
      for (const k of keys) keyMap[k.agent] = "present";

      const modelSection = await modelsSvc.resolveForDevice(d.name, false);
      const currentVersion = computeDesiredVersion({
        device: d.name,
        models: modelSection,
        mcp: { serverName: "magpie", url: hubUrl, keys: keyMap },
      });

      const lastApply = (db
        .query("SELECT * FROM reports WHERE device = ? AND dry_run = 0 ORDER BY id DESC LIMIT 1")
        .get(d.name) as ReportRow | null) ?? null;
      const lastDryRun = (db
        .query("SELECT * FROM reports WHERE device = ? AND dry_run = 1 ORDER BY id DESC LIMIT 1")
        .get(d.name) as ReportRow | null) ?? null;
      const lastReport = (db
        .query("SELECT * FROM reports WHERE device = ? ORDER BY id DESC LIMIT 1")
        .get(d.name) as ReportRow | null) ?? null;

      const appliedVersion = lastApply && lastApply.result === "ok" ? lastApply.version : null;

      const devMcp = mcpByDevice.get(d.name) ?? new Map<string, AggRow>();
      const devModel = modelByDevice.get(d.name) ?? new Map<string, AggRow>();

      const agentNames = Array.from(
        new Set([...agents, ...devMcp.keys(), ...devModel.keys()].filter(Boolean)),
      ).sort();

      const agentStats: Record<
        string,
        {
          provisioned: boolean;
          mcp: { calls24h: number; calls7d: number; failures24h: number; failures7d: number; lastCallAt: string | null };
          model: {
            requests24h: number;
            requests7d: number;
            tokens24h: number;
            tokens7d: number;
            failures24h: number;
            failures7d: number;
            lastRequestAt: string | null;
          };
        }
      > = {};

      let mcpCalls24h = 0,
        mcpCalls7d = 0,
        mcpFails24h = 0,
        mcpFails7d = 0;
      let modelReqs24h = 0,
        modelReqs7d = 0,
        modelTokens24h = 0,
        modelTokens7d = 0,
        modelFails24h = 0,
        modelFails7d = 0;

      for (const a of agentNames) {
        const m = devMcp.get(a);
        const l = devModel.get(a);
        mcpCalls24h += m?.calls_24h ?? 0;
        mcpCalls7d += m?.calls_7d ?? 0;
        mcpFails24h += m?.failures_24h ?? 0;
        mcpFails7d += m?.failures_7d ?? 0;
        modelReqs24h += l?.calls_24h ?? 0;
        modelReqs7d += l?.calls_7d ?? 0;
        modelTokens24h += l?.tokens_24h ?? 0;
        modelTokens7d += l?.tokens_7d ?? 0;
        modelFails24h += l?.failures_24h ?? 0;
        modelFails7d += l?.failures_7d ?? 0;

        agentStats[a] = {
          provisioned: agents.includes(a),
          mcp: {
            calls24h: m?.calls_24h ?? 0,
            calls7d: m?.calls_7d ?? 0,
            failures24h: m?.failures_24h ?? 0,
            failures7d: m?.failures_7d ?? 0,
            lastCallAt: m?.last_ts ?? null,
          },
          model: {
            requests24h: l?.calls_24h ?? 0,
            requests7d: l?.calls_7d ?? 0,
            tokens24h: l?.tokens_24h ?? 0,
            tokens7d: l?.tokens_7d ?? 0,
            failures24h: l?.failures_24h ?? 0,
            failures7d: l?.failures_7d ?? 0,
            lastRequestAt: l?.last_ts ?? null,
          },
        };
      }

      return {
        name: d.name,
        agents,
        tokenFp: d.token_fp,
        createdAt: d.created_at,
        lastPullAt: d.last_pull_at,
        lastPullVersion: d.last_pull_version,
        appliedVersion,
        currentVersion,
        inSync: Boolean(appliedVersion && appliedVersion === currentVersion),
        modelsAvailable: modelSection.available,
        lastSync: formatReport(lastApply),
        lastDryRun: formatReport(lastDryRun),
        lastReport: formatReport(lastReport),
        totals: {
          mcp: { calls24h: mcpCalls24h, calls7d: mcpCalls7d, failures24h: mcpFails24h, failures7d: mcpFails7d },
          model: {
            requests24h: modelReqs24h,
            requests7d: modelReqs7d,
            tokens24h: modelTokens24h,
            tokens7d: modelTokens7d,
            failures24h: modelFails24h,
            failures7d: modelFails7d,
          },
        },
        byAgent: agentStats,
      };
    }),
  );

  return {
    generatedAt: new Date(now).toISOString(),
    mcpHubUrl: hubUrl,
    modelsConfigured: Boolean(modelKeys),
    poller: poller.status,
    devices: deviceViews,
  };
}

export function queryReports(db: Database, device: string, limit: number) {
  const capped = Math.min(Math.max(limit || 50, 1), 200);
  const rows = device
    ? (db
        .query("SELECT * FROM reports WHERE device = ? ORDER BY id DESC LIMIT ?")
        .all(device, capped) as ReportRow[])
    : (db.query("SELECT * FROM reports ORDER BY id DESC LIMIT ?").all(capped) as ReportRow[]);
  return { reports: rows.map((r) => formatReport(r)) };
}

export function queryRequests(
  db: Database,
  filters: { device?: string; agent?: string; kind?: string; limit?: number },
) {
  const capped = Math.min(Math.max(filters.limit || 100, 1), 500);
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filters.device) {
    clauses.push("device = ?");
    params.push(filters.device);
  }
  if (filters.agent) {
    clauses.push("agent = ?");
    params.push(filters.agent);
  }
  if (filters.kind === "mcp" || filters.kind === "model") {
    clauses.push("source = ?");
    params.push(filters.kind);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .query(`SELECT * FROM usage_events ${where} ORDER BY ts_ms DESC LIMIT ?`)
    .all(...params, capped) as any[];

  return {
    requests: rows.map((r) => ({
      kind: r.source,
      id: r.id,
      ts: r.ts,
      device: r.device,
      agent: r.agent,
      callerKeyName: r.caller_key_name,
      serverOrProvider: r.server_or_provider,
      toolOrModel: r.tool_or_model,
      status: r.status,
      failed: r.failed === 1,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheRead: r.cache_read,
      cacheWrite: r.cache_write,
      ms: r.ms,
      err: r.err || undefined,
    })),
  };
}
