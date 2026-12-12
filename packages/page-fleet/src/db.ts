import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";

export interface DeviceRow {
  name: string;
  token_hash: string;
  token_fp: string;
  agents_json: string;
  created_at: string;
  updated_at: string;
  last_pull_at: string | null;
  last_pull_version: string | null;
}

export interface AgentKeyRow {
  device: string;
  agent: string;
  magpie_key_id: string;
  magpie_key_name: string;
  secret: string;
  created_at: string;
}

export interface ReportRow {
  id: number;
  device: string;
  received_at: string;
  cli_version: string | null;
  version: string | null;
  started_at: string | null;
  duration_ms: number | null;
  dry_run: number;
  result: string;
  error: string | null;
  targets_json: string;
}

export interface UsageEventRow {
  source: "mcp" | "model";
  id: string;
  seq: number;
  ts: string;
  ts_ms: number;
  device: string;
  agent: string;
  caller_key_name: string;
  server_or_provider: string;
  tool_or_model: string;
  status: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  cache_read: number;
  cache_write: number;
  ms: number;
  err: string;
}

export function openFleetDb(dbPath: string): Database {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}

  // SQLite creates the database and its WAL/SHM files with the process
  // umask. Keep every file private because agent_keys.secret is stored here.
  const previousUmask = process.umask(0o077);
  let db: Database;
  try {
    db = new Database(dbPath, { create: true });
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
  } finally {
    process.umask(previousUmask);
  }

  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try { fs.chmodSync(file, 0o600); } catch {}
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      name TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      token_fp TEXT NOT NULL,
      agents_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_pull_at TEXT,
      last_pull_version TEXT
    );

    CREATE TABLE IF NOT EXISTS agent_keys (
      device TEXT NOT NULL,
      agent TEXT NOT NULL,
      magpie_key_id TEXT NOT NULL,
      magpie_key_name TEXT NOT NULL,
      secret TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (device, agent),
      FOREIGN KEY (device) REFERENCES devices(name) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS pulls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device TEXT NOT NULL,
      pulled_at TEXT NOT NULL,
      version TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pulls_device_time ON pulls(device, pulled_at DESC);

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device TEXT NOT NULL,
      received_at TEXT NOT NULL,
      cli_version TEXT,
      version TEXT,
      started_at TEXT,
      duration_ms INTEGER,
      dry_run INTEGER NOT NULL,
      result TEXT NOT NULL,
      error TEXT,
      targets_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_device_id ON reports(device, id DESC);
    CREATE INDEX IF NOT EXISTS idx_reports_received ON reports(received_at DESC);

    CREATE TABLE IF NOT EXISTS ledger_cursors (
      source TEXT PRIMARY KEY,
      cursor TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      source TEXT NOT NULL,
      id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      ts TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      device TEXT NOT NULL,
      agent TEXT NOT NULL,
      caller_key_name TEXT NOT NULL,
      server_or_provider TEXT NOT NULL,
      tool_or_model TEXT NOT NULL,
      status INTEGER NOT NULL,
      failed INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read INTEGER NOT NULL DEFAULT 0,
      cache_write INTEGER NOT NULL DEFAULT 0,
      ms INTEGER NOT NULL DEFAULT 0,
      err TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (source, id)
    );
    CREATE INDEX IF NOT EXISTS idx_usage_source_ts ON usage_events(source, ts_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_usage_dev_agent_ts ON usage_events(device, agent, source, ts_ms DESC);
  `);

  return db;
}

export function listDevices(db: Database): DeviceRow[] {
  return db.query("SELECT * FROM devices ORDER BY name ASC").all() as DeviceRow[];
}

export function getDevice(db: Database, name: string): DeviceRow | null {
  return (db.query("SELECT * FROM devices WHERE name = ?").get(name) as DeviceRow | null) ?? null;
}

export function getAgentKeys(db: Database, device: string): AgentKeyRow[] {
  return db.query("SELECT * FROM agent_keys WHERE device = ? ORDER BY agent ASC").all(device) as AgentKeyRow[];
}

export function recordPull(db: Database, device: string, version: string, nowIso: string): void {
  db.query("INSERT INTO pulls (device, pulled_at, version) VALUES (?, ?, ?)").run(device, nowIso, version);
  db.query("UPDATE devices SET last_pull_at = ?, last_pull_version = ? WHERE name = ?").run(nowIso, version, device);
}

export function insertReport(
  db: Database,
  report: {
    device: string;
    receivedAt: string;
    cliVersion: string | null;
    version: string | null;
    startedAt: string | null;
    durationMs: number | null;
    dryRun: boolean;
    result: string;
    error: string | null;
    targets: unknown[];
  },
): number {
  const res = db
    .query(
      `INSERT INTO reports (device, received_at, cli_version, version, started_at, duration_ms, dry_run, result, error, targets_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      report.device,
      report.receivedAt,
      report.cliVersion,
      report.version,
      report.startedAt,
      report.durationMs,
      report.dryRun ? 1 : 0,
      report.result,
      report.error,
      JSON.stringify(report.targets),
    );
  return Number(res.lastInsertRowid);
}

export function getCursor(db: Database, source: "mcp" | "model"): string | null {
  const row = db.query("SELECT cursor FROM ledger_cursors WHERE source = ?").get(source) as { cursor: string } | null;
  return row?.cursor ?? null;
}

export function setCursor(db: Database, source: "mcp" | "model", cursor: string, nowIso: string): void {
  db.query(
    `INSERT INTO ledger_cursors (source, cursor, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
  ).run(source, cursor, nowIso);
}

export function clearUsageSource(db: Database, source: "mcp" | "model"): void {
  db.query("DELETE FROM usage_events WHERE source = ?").run(source);
  db.query("DELETE FROM ledger_cursors WHERE source = ?").run(source);
}

export function applyUsageBatch(
  db: Database,
  source: "mcp" | "model",
  rows: UsageEventRow[],
  deletedIds: string[],
  nextCursor: string,
  nowIso: string,
): void {
  const upsert = db.query(`
    INSERT INTO usage_events (
      source, id, seq, ts, ts_ms, device, agent, caller_key_name,
      server_or_provider, tool_or_model, status, failed,
      input_tokens, output_tokens, cache_read, cache_write, ms, err
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, id) DO UPDATE SET
      seq = excluded.seq,
      ts = excluded.ts,
      ts_ms = excluded.ts_ms,
      device = excluded.device,
      agent = excluded.agent,
      caller_key_name = excluded.caller_key_name,
      server_or_provider = excluded.server_or_provider,
      tool_or_model = excluded.tool_or_model,
      status = excluded.status,
      failed = excluded.failed,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      cache_read = excluded.cache_read,
      cache_write = excluded.cache_write,
      ms = excluded.ms,
      err = excluded.err
    WHERE excluded.seq >= usage_events.seq
  `);
  const del = db.query("DELETE FROM usage_events WHERE source = ? AND id = ?");

  const tx = db.transaction(() => {
    for (const r of rows) {
      upsert.run(
        r.source,
        r.id,
        r.seq,
        r.ts,
        r.ts_ms,
        r.device,
        r.agent,
        r.caller_key_name,
        r.server_or_provider,
        r.tool_or_model,
        r.status,
        r.failed,
        r.input_tokens,
        r.output_tokens,
        r.cache_read,
        r.cache_write,
        r.ms,
        r.err,
      );
    }
    for (const id of deletedIds) {
      del.run(source, id);
    }
    setCursor(db, source, nextCursor, nowIso);
  });
  tx();
}
