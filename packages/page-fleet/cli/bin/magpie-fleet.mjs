#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { auditDataDir, journals, rollback, withLock } from '../src/core.mjs';
import {
  defaultConfigDir,
  fetchDesired,
  loadRemote,
  loadState,
  postReport,
  probeMcpHub,
  probeModels,
  setRemote,
  showRemote,
} from '../src/remote.mjs';
import {
  ALL_TARGET_NAMES,
  applySync,
  buildReportPayload,
  planSync,
  summarizePlan,
} from '../src/planner.mjs';

const VERSION = '0.1.0';

const HELP = `magpie-fleet ${VERSION} — sync Magpie models and unified MCP hub configuration

Usage:
  magpie-fleet remote set --bundle FILE|-       Validate and store device bundle (~/.magpie-fleet/remote.json)
  magpie-fleet remote show                      Show bound fleet URL, device name, and token fingerprint
  magpie-fleet check [--target LIST]            Fetch desired state, preview changes, probe MCP hub & models (exit 2 if changes)
  magpie-fleet sync [--dry-run] [--target LIST] [--accept-drift]
                                                Apply changes in one rollback-able transaction and report to fleet
  magpie-fleet status                           Show local binding, applied version, and backup state
  magpie-fleet backups                          List local transaction journals (never prints backup contents)
  magpie-fleet rollback [latest|TX_ID]          Restore a transaction (refuses if newer edits exist)

Options:
  --config-dir PATH       Override config directory (default: MAGPIE_FLEET_HOME or ~/.magpie-fleet)
  --target LIST           Comma-separated targets (${ALL_TARGET_NAMES.join(',')})
  --dry-run               Preview sync without writing local files (still posts dryRun report)
  --accept-drift          Replace conflicting unmanaged entries
  --json                  Machine-readable JSON output
  --version               Show version
  --help                  Show this help
`;

function readInput(source) {
  if (source === '-') return fs.readFileSync(0);
  const abs = path.resolve(source);
  if (!fs.existsSync(abs)) throw new Error(`Bundle file not found: ${abs}`);
  return fs.readFileSync(abs);
}

function formatPlanText(summary, extras = {}) {
  const lines = [];
  lines.push(`Device: ${summary.device}  Version: ${summary.version.slice(0, 12)}  Models: ${summary.modelsAvailable ? 'available' : 'unavailable'}`);
  for (const t of summary.targets) {
    if (t.skipped) {
      lines.push(`  [skip]     ${t.target} (${t.kind}) — ${t.skipped}`);
      continue;
    }
    const tag = t.conflicts?.length ? '[conflict]' : t.changed ? '[change]  ' : '[ok]      ';
    const parts = [];
    if (t.add?.length) parts.push(`+${t.add.join(',')}`);
    if (t.update?.length) parts.push(`~${t.update.join(',')}`);
    if (t.remove?.length) parts.push(`-${t.remove.join(',')}`);
    if (t.conflicts?.length) parts.push(`!conflict(${t.conflicts.join(',')})`);
    lines.push(`  ${tag} ${t.target} (${t.kind}) ${t.file}${parts.length ? '  ' + parts.join(' ') : ''}`);
  }
  if (extras.mcpProbe) {
    const p = extras.mcpProbe;
    lines.push(
      p.status === 'ok'
        ? `MCP hub probe: ok (${p.tools} tools across ${Object.keys(p.servers).length} servers, ${p.ms}ms via ${p.agent})`
        : `MCP hub probe: ${p.status}${p.reason ? ` (${p.reason})` : ''}${p.http ? ` HTTP ${p.http}` : ''}`,
    );
  }
  if (extras.modelProbe) {
    const m = extras.modelProbe;
    lines.push(
      m.status === 'ok'
        ? `Models probe: ok (${m.models} models, ${m.ms}ms)`
        : `Models probe: ${m.status}${m.reason ? ` (${m.reason})` : ''}`,
    );
  }
  if (extras.transaction) {
    lines.push(`Transaction: ${extras.transaction}`);
  }
  if (extras.reportStatus) {
    lines.push(`Fleet report: ${extras.reportStatus}`);
  }
  return lines.join('\n');
}

function printOut(data, asJson, textFormatter) {
  if (asJson || !textFormatter) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(textFormatter(data));
  }
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'config-dir': { type: 'string' },
      bundle: { type: 'string' },
      target: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'accept-drift': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
      version: { type: 'boolean' },
    },
  });

  if (v.version) {
    console.log(VERSION);
    return;
  }
  const cmd = positionals[0];
  if (v.help || !cmd || cmd === 'help') {
    console.log(HELP);
    return;
  }

  const dir = defaultConfigDir(v['config-dir']);

  if (cmd === 'remote') {
    const sub = positionals[1];
    if (sub === 'set') {
      if (!v.bundle) throw new Error('remote set requires --bundle FILE|-');
      const res = setRemote(dir, readInput(v.bundle));
      printOut(res, v.json);
      return;
    }
    if (sub === 'show') {
      printOut(showRemote(dir), v.json);
      return;
    }
    throw new Error('Unknown remote subcommand (use set|show)');
  }

  if (cmd === 'status') {
    let remote = null;
    try { remote = showRemote(dir); } catch {}
    const { state } = loadState(dir);
    const list = journals(dir);
    const out = {
      configDir: dir,
      dataDir: auditDataDir(dir),
      remote,
      appliedVersion: state.appliedVersion,
      updatedAt: state.updatedAt || null,
      latestTransaction: list[0] ? { id: list[0].id, status: list[0].status, files: list[0].entries.length } : null,
      transactionsCount: list.length,
    };
    printOut(out, v.json);
    return;
  }

  if (cmd === 'backups') {
    const list = journals(dir).map(j => ({
      id: j.id,
      status: j.status,
      files: j.entries.length,
    }));
    printOut(list, v.json);
    return;
  }

  if (cmd === 'rollback') {
    const txId = positionals[1] || 'latest';
    const restored = await withLock(dir, () => rollback(dir, txId));
    printOut({ restored }, v.json);
    return;
  }

  if (cmd === 'check') {
    const remote = loadRemote(dir);
    const desired = await fetchDesired(remote);
    const planned = planSync(dir, desired, { target: v.target, acceptDrift: v['accept-drift'] });
    const [mcpProbe, modelProbe] = await Promise.all([
      probeMcpHub(desired),
      probeModels(desired),
    ]);
    const summary = summarizePlan(planned);
    const payload = { ...summary, mcpProbe, modelProbe };
    printOut(payload, v.json, d => formatPlanText(d, { mcpProbe: d.mcpProbe, modelProbe: d.modelProbe }));
    if (planned.hasChanges) {
      process.exitCode = 2;
    }
    return;
  }

  if (cmd === 'sync') {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const remote = loadRemote(dir);
    const desired = await fetchDesired(remote);

    const run = async () => {
      const planned = planSync(dir, desired, { target: v.target, acceptDrift: v['accept-drift'] });
      const summary = summarizePlan(planned);
      let txId = null;
      let syncErr = null;

      if (!v['dry-run']) {
        const incomplete = journals(dir).find(j => ['pending', 'recovery-required'].includes(j.status));
        if (incomplete) {
          throw new Error(`Unfinished transaction ${incomplete.id}; run magpie-fleet rollback ${incomplete.id} first`);
        }
        try {
          txId = applySync(dir, planned, { acceptDrift: v['accept-drift'] });
        } catch (err) {
          syncErr = err;
        }
      }

      const reportPayload = buildReportPayload({
        cliVersion: VERSION,
        planned,
        startedAt,
        durationMs: Date.now() - t0,
        dryRun: Boolean(v['dry-run']),
        txId,
        error: syncErr ? syncErr.message : undefined,
      });

      let reportStatus = 'sent';
      try {
        await postReport(remote, reportPayload);
      } catch (err) {
        reportStatus = `failed (${err.message})`;
        console.error(`magpie-fleet: warning: failed to post sync report: ${err.message}`);
      }

      if (syncErr) {
        throw syncErr;
      }

      const out = {
        ...summary,
        dryRun: Boolean(v['dry-run']),
        applied: !v['dry-run'],
        ...(txId ? { transaction: txId } : {}),
        reportStatus,
      };
      printOut(out, v.json, d => formatPlanText(d, { transaction: d.transaction, reportStatus: d.reportStatus }));
      if (v['dry-run'] && planned.hasChanges) {
        process.exitCode = 2;
      }
    };

    if (v['dry-run']) await run();
    else await withLock(dir, run);
    return;
  }

  throw new Error(`Unknown command '${cmd}'; run magpie-fleet --help`);
}

main().catch(err => {
  console.error(`magpie-fleet: ${err.message}`);
  process.exitCode = 1;
});
