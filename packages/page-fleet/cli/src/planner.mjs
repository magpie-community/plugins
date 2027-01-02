// Unified planner and transaction executor combining MCP and model targets.
// Composes multi-target edits over shared files (such as $DSH_HOME/cordis.patch.yml)
// into a single atomic, rollback-able transaction.
import path from 'node:path';
import { equal, hash, read, transaction } from './core.mjs';
import { MCP_TARGETS, mcpTargetFiles, npxCommand, planMcpTarget } from './mcp-targets.mjs';
import { MODEL_TARGETS, modelTargetFiles, planModelTarget } from './model-targets.mjs';
import { loadState } from './remote.mjs';

export const ALL_TARGET_NAMES = Array.from(new Set([...MCP_TARGETS, ...MODEL_TARGETS]));

export function resolveSelection(targetArg) {
  if (!targetArg) {
    return { mcpTargets: [...MCP_TARGETS], modelTargets: [...MODEL_TARGETS] };
  }
  const items = targetArg.split(',').map(s => s.trim()).filter(Boolean);
  if (!items.length) throw new Error('Empty --target list');
  const mcpTargets = [];
  const modelTargets = [];
  for (const item of items) {
    if (item === 'dsh' || item === 'harness') {
      if (!mcpTargets.includes('harness')) mcpTargets.push('harness');
      if (!modelTargets.includes('dsh')) modelTargets.push('dsh');
    } else if (item === 'pi') {
      if (!mcpTargets.includes('pi')) mcpTargets.push('pi');
      if (!modelTargets.includes('pi')) modelTargets.push('pi');
    } else if (item.startsWith('mcp:')) {
      const t = item.slice(4);
      if (!MCP_TARGETS.includes(t)) throw new Error(`Unknown MCP target '${t}'`);
      if (!mcpTargets.includes(t)) mcpTargets.push(t);
    } else if (item.startsWith('models:')) {
      const t = item.slice(7);
      if (!MODEL_TARGETS.includes(t)) throw new Error(`Unknown model target '${t}'`);
      if (!modelTargets.includes(t)) modelTargets.push(t);
    } else if (MCP_TARGETS.includes(item)) {
      if (!mcpTargets.includes(item)) mcpTargets.push(item);
    } else if (MODEL_TARGETS.includes(item)) {
      if (!modelTargets.includes(item)) modelTargets.push(item);
    } else {
      throw new Error(`Unknown target '${item}' (use ${ALL_TARGET_NAMES.join(',')})`);
    }
  }
  return { mcpTargets, modelTargets };
}

export function planSync(dir, desired, options = {}) {
  const {
    target,
    acceptDrift = false,
    home,
    env,
    platform,
    mcpFiles = mcpTargetFiles({ home, env, platform }),
    modelFiles = modelTargetFiles({ home, env }),
    npx = npxCommand({ platform }),
  } = options;

  const { mcpTargets, modelTargets } = resolveSelection(target);
  const { file: stateFile, before: stateBefore, state } = loadState(dir);

  const originalBuffers = new Map();
  const virtualBuffers = new Map();
  const fileModes = new Map();

  const getBuffer = file => {
    const abs = path.resolve(file);
    if (!originalBuffers.has(abs)) {
      const buf = read(abs);
      originalBuffers.set(abs, buf);
      virtualBuffers.set(abs, buf);
    }
    return virtualBuffers.get(abs);
  };

  const setBuffer = (file, buf, mode) => {
    const abs = path.resolve(file);
    virtualBuffers.set(abs, buf);
    if (mode !== undefined) fileModes.set(abs, mode);
  };

  const items = [];
  const nextStateFiles = structuredClone(state.files || {});

  for (const t of mcpTargets) {
    const plans = planMcpTarget(t, {
      desired,
      files: mcpFiles,
      getBuffer,
      state,
      acceptDrift,
      npx,
    });
    for (const p of plans) {
      items.push(p);
      if (!p.skipped && p.changed && (!p.conflicts.length || acceptDrift)) {
        setBuffer(p.file, p.after);
      }
      if (!p.skipped && p.nextEntryHash !== undefined) {
        const abs = path.resolve(p.file);
        nextStateFiles[abs] = { ...(nextStateFiles[abs] || {}), mcpEntryHash: p.nextEntryHash };
      }
    }
  }

  for (const t of modelTargets) {
    const plans = planModelTarget(t, {
      desired,
      files: modelFiles,
      getBuffer,
      state,
      acceptDrift,
    });
    for (const p of plans) {
      items.push(p);
      if (!p.skipped && p.changed && (!p.conflicts.length || acceptDrift)) {
        setBuffer(p.file, p.after, p.mode);
      }
      if (!p.skipped && p.nextModelHash !== undefined) {
        const abs = path.resolve(p.file);
        nextStateFiles[abs] = { ...(nextStateFiles[abs] || {}), modelProviderHash: p.nextModelHash };
      }
    }
  }

  const fileEntries = [];
  for (const [abs, orig] of originalBuffers.entries()) {
    const next = virtualBuffers.get(abs);
    if (hash(orig) !== hash(next)) {
      const mode = fileModes.get(abs);
      fileEntries.push({ file: abs, before: orig, after: next, ...(mode !== undefined ? { mode } : {}) });
    }
  }

  const conflicts = acceptDrift ? [] : items.filter(i => !i.skipped && i.conflicts?.length);
  const hasChanges = fileEntries.length > 0 || conflicts.length > 0;

  return {
    desired,
    acceptDrift,
    items,
    conflicts,
    fileEntries,
    hasChanges,
    stateFile,
    stateBefore,
    state,
    nextStateFiles,
  };
}

export function summarizePlan(planned) {
  return {
    device: planned.desired.device,
    version: planned.desired.version,
    modelsAvailable: Boolean(planned.desired.models?.available),
    mcpUrl: planned.desired.mcp?.url,
    hasChanges: planned.hasChanges,
    targets: planned.items.map(i => (
      i.skipped
        ? { target: i.target, kind: i.kind, file: i.file, skipped: i.skipped }
        : {
            target: i.target,
            kind: i.kind,
            file: i.file,
            changed: i.changed,
            add: i.add || [],
            update: i.update || [],
            remove: i.remove || [],
            conflicts: i.conflicts || [],
          }
    )),
  };
}

export function applySync(dir, planned, { acceptDrift = false } = {}) {
  if (planned.conflicts.length && !acceptDrift) {
    const desc = planned.conflicts
      .map(c => `${c.target}:${c.kind}(${c.conflicts.join(',')})`)
      .join(' ');
    throw new Error(`Conflicting definitions not managed by magpie-fleet: ${desc}; review check, then pass --accept-drift`);
  }

  const nextState = {
    version: 1,
    appliedVersion: planned.desired.version,
    updatedAt: new Date().toISOString(),
    files: planned.nextStateFiles,
  };
  const stateChanged =
    planned.state.appliedVersion !== nextState.appliedVersion ||
    !equal(planned.state.files, nextState.files);

  if (!planned.fileEntries.length && !stateChanged) {
    return null;
  }

  const entries = [
    ...planned.fileEntries,
    {
      file: planned.stateFile,
      before: planned.stateBefore,
      after: Buffer.from(JSON.stringify(nextState, null, 2) + '\n'),
      mode: 0o600,
    },
  ];
  return transaction(dir, entries);
}

export function buildReportPayload({ cliVersion, planned, startedAt, durationMs, dryRun, txId, error }) {
  const targets = planned.items.map(i => {
    if (i.skipped) {
      return {
        target: i.target,
        kind: i.kind,
        status: 'skipped',
        file: i.file,
        message: i.skipped,
      };
    }
    if (i.conflicts?.length && !planned.acceptDrift) {
      return {
        target: i.target,
        kind: i.kind,
        status: 'conflict',
        file: i.file,
        message: `conflicts: ${i.conflicts.join(', ')}`,
      };
    }
    if (i.changed) {
      const parts = [];
      if (i.add?.length) parts.push(`+${i.add.join(',')}`);
      if (i.update?.length) parts.push(`~${i.update.join(',')}`);
      if (i.remove?.length) parts.push(`-${i.remove.join(',')}`);
      return {
        target: i.target,
        kind: i.kind,
        status: 'written',
        file: i.file,
        ...(txId ? { txId } : {}),
        message: `${dryRun ? 'dry-run ' : ''}${parts.join(' ')}`.trim() || undefined,
      };
    }
    return {
      target: i.target,
      kind: i.kind,
      status: 'unchanged',
      file: i.file,
    };
  });

  let result = 'ok';
  if (error) {
    result = 'error';
  } else if (targets.some(t => t.status === 'conflict' || t.status === 'error')) {
    result = 'partial';
  }

  return {
    cliVersion,
    version: planned.desired.version,
    startedAt,
    durationMs,
    dryRun: Boolean(dryRun),
    result,
    ...(error ? { error } : {}),
    targets,
  };
}
