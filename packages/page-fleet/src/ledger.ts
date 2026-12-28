import crypto from "node:crypto";
import type { Database } from "bun:sqlite";
import { readAdminKey, readModelKeys, type FleetConfig } from "./config.ts";
import { applyUsageBatch, clearUsageSource, getCursor, listDevices, type UsageEventRow } from "./db.ts";

export interface PollSourceStatus {
  enabled: boolean;
  lastPollAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  ingestedTotal: number;
}

function parseTimestampMs(raw: unknown): { iso: string; ms: number } {
  if (typeof raw === "string" && raw) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return { iso: new Date(ms).toISOString(), ms };
  }
  const now = Date.now();
  return { iso: new Date(now).toISOString(), ms: now };
}

function parseIntSafe(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0;
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

function splitDeviceAgent(callerKeyName: string): { device: string; agent: string } {
  const trimmed = callerKeyName.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    return { device: trimmed.slice(0, slash), agent: trimmed.slice(slash + 1) };
  }
  return { device: "", agent: "" };
}

function isRowFailed(row: any): boolean {
  if (row?.canceled === true) return false;
  if (row?.failed === true) return true;
  if (typeof row?.err === "string" && row.err.trim().length > 0) return true;
  if (typeof row?.status === "number" && row.status >= 400) return true;
  return false;
}

function mcpRowId(row: any): string {
  const parts = [
    String(row.t || ""),
    String(row.callerKeyId || ""),
    String(row.callerKeyName || ""),
    String(row.host || ""),
    String(row.req || ""),
    String(row.ms ?? ""),
    String(row.ep || ""),
    String(row.err || ""),
  ];
  return "mcp_" + crypto.createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24);
}

export class LedgerPoller {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  readonly status: Record<"mcp" | "model", PollSourceStatus> = {
    mcp: { enabled: true, lastPollAt: null, lastSuccessAt: null, lastError: null, ingestedTotal: 0 },
    model: { enabled: false, lastPollAt: null, lastSuccessAt: null, lastError: null, ingestedTotal: 0 },
  };

  constructor(
    private readonly db: Database,
    private readonly cfg: FleetConfig,
  ) {}

  start(): void {
    void this.pollAll();
    this.timer = setInterval(() => {
      void this.pollAll();
    }, this.cfg.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.pollMcp();
      await this.pollModels();
    } finally {
      this.running = false;
    }
  }

  /**
   * Magpie records MCP tool calls as probe rows (kind="mcp", source="mcp"), which the
   * cursor feed omits by design. Poll the offset/limit ledger filtered by purpose=kind:mcp
   * (ordered newest-first) up to the last seen watermark timestamp.
   */
  private async pollMcp(): Promise<void> {
    const st = this.status.mcp;
    st.lastPollAt = new Date().toISOString();
    const adminKey = readAdminKey(this.cfg.adminKeyFile);
    if (!adminKey) {
      st.enabled = false;
      st.lastError = "Admin key not available";
      return;
    }
    st.enabled = true;
    try {
      const prevWatermark = Number(getCursor(this.db, "mcp") || "0");
      const stopBeforeMs = Number.isFinite(prevWatermark) && prevWatermark > 0 ? prevWatermark - 60_000 : 0;
      const limit = 500;
      let offset = 0;
      let maxSeenMs = prevWatermark;

      for (let page = 0; page < 20; page++) {
        const url = `${this.cfg.magpieLocalUrl}/v1/magpie/usage/requests?period=30d&purpose=kind:mcp&offset=${offset}&limit=${limit}`;
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${adminKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as { rows?: any[]; total?: number };
        const rawRows = Array.isArray(data.rows) ? data.rows : [];
        if (!rawRows.length) break;

        const mapped: UsageEventRow[] = [];
        let reachedWatermark = false;
        for (const row of rawRows) {
          const { iso, ms } = parseTimestampMs(row.t);
          if (ms > maxSeenMs) maxSeenMs = ms;
          if (stopBeforeMs > 0 && ms < stopBeforeMs) {
            reachedWatermark = true;
            break;
          }
          const callerKeyName = String(row.callerKeyName || row.callerKeyLabel || "").trim();
          const { device, agent: keyAgent } = splitDeviceAgent(callerKeyName);
          const failed = isRowFailed(row);
          const server = String(row.host || row.provider || "").trim();
          const tool = String(row.req || row.model || "").trim();
          const status = typeof row.status === "number" && row.status > 0 ? row.status : failed ? 500 : 200;
          mapped.push({
            source: "mcp",
            id: mcpRowId(row),
            seq: ms,
            ts: iso,
            ts_ms: ms,
            device,
            agent: keyAgent || String(row.agent || "").trim(),
            caller_key_name: callerKeyName,
            server_or_provider: server,
            tool_or_model: tool,
            status,
            failed: failed ? 1 : 0,
            input_tokens: parseIntSafe(row.in),
            output_tokens: parseIntSafe(row.out),
            cache_read: parseIntSafe(row.cache_read),
            cache_write: parseIntSafe(row.cache_write),
            ms: parseIntSafe(row.ms),
            err: typeof row.err === "string" ? row.err.slice(0, 500) : "",
          });
        }

        if (mapped.length) {
          applyUsageBatch(this.db, "mcp", mapped, [], String(maxSeenMs), new Date().toISOString());
        }
        offset += rawRows.length;
        if (reachedWatermark || rawRows.length < limit || (typeof data.total === "number" && offset >= data.total)) {
          break;
        }
      }

      st.ingestedTotal = (
        this.db.query("SELECT COUNT(*) AS c FROM usage_events WHERE source = 'mcp'").get() as { c: number }
      ).c;
      st.lastSuccessAt = new Date().toISOString();
      st.lastError = null;
    } catch (err) {
      st.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private async pollModels(): Promise<void> {
    const st = this.status.model;
    st.lastPollAt = new Date().toISOString();
    const mk = readModelKeys(this.cfg.modelKeysFile);
    if (!mk || !mk.reader) {
      st.enabled = false;
      st.lastError = null;
      return;
    }
    st.enabled = true;
    const knownDevices = new Map<string, string>();
    for (const d of listDevices(this.db)) {
      knownDevices.set(d.name.toLowerCase(), d.name);
    }
    try {
      await this.drainFeed("model", mk.base, mk.reader, (row) => {
        const callerKeyName = String(row.callerKeyName || row.callerKeyLabel || "").trim();
        const matchedDevice = knownDevices.get(callerKeyName.toLowerCase()) ?? callerKeyName;
        const { iso, ms } = parseTimestampMs(row.t);
        const provider = String(row.provider || row.providerName || "").trim();
        const model = String(row.model || row.req || "").trim();
        const agent = String(row.agent || "").trim();
        return {
          source: "model",
          id: String(row.id),
          seq: parseIntSafe(row.seq),
          ts: iso,
          ts_ms: ms,
          device: matchedDevice,
          agent,
          caller_key_name: callerKeyName,
          server_or_provider: provider,
          tool_or_model: model,
          status: typeof row.status === "number" ? row.status : 200,
          failed: isRowFailed(row) ? 1 : 0,
          input_tokens: parseIntSafe(row.in),
          output_tokens: parseIntSafe(row.out),
          cache_read: parseIntSafe(row.cache_read),
          cache_write: parseIntSafe(row.cache_write),
          ms: parseIntSafe(row.ms),
          err: typeof row.err === "string" ? row.err.slice(0, 500) : "",
        };
      });
      st.ingestedTotal = (
        this.db.query("SELECT COUNT(*) AS c FROM usage_events WHERE source = 'model'").get() as { c: number }
      ).c;
      st.lastSuccessAt = new Date().toISOString();
      st.lastError = null;
    } catch (err) {
      st.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private async drainFeed(
    source: "mcp" | "model",
    baseUrl: string,
    token: string,
    mapRow: (row: any) => UsageEventRow | null,
  ): Promise<number> {
    let cursor = getCursor(this.db, source) || "start";
    let total = 0;
    let resetAttempted = false;

    for (let page = 0; page < 40; page++) {
      const url = `${baseUrl}/v1/magpie/usage/requests?cursor=${encodeURIComponent(cursor)}&limit=500`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 410 && !resetAttempted) {
        clearUsageSource(this.db, source);
        cursor = "start";
        resetAttempted = true;
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        rows?: any[];
        deleted?: Array<{ id?: string }>;
        next_cursor?: string;
        has_more?: boolean;
      };
      const rows: UsageEventRow[] = [];
      for (const raw of data.rows ?? []) {
        if (!raw || typeof raw.id !== "string") continue;
        const mapped = mapRow(raw);
        if (mapped) rows.push(mapped);
      }
      const deletedIds = (data.deleted ?? [])
        .map((d) => (typeof d?.id === "string" ? d.id : ""))
        .filter(Boolean);
      const nextCursor = typeof data.next_cursor === "string" && data.next_cursor ? data.next_cursor : cursor;
      applyUsageBatch(this.db, source, rows, deletedIds, nextCursor, new Date().toISOString());
      total += rows.length;
      cursor = nextCursor;
      if (!data.has_more) break;
    }
    return total;
  }
}
