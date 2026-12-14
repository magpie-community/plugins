// Model target writers for `pi` and `dsh` (DeepSeek Harness).
// Model traffic routes directly to the configured remote Magpie gateway (/agent/<agent>/v1).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { equal, get, hash, parse, render, stable } from './core.mjs';
import { filterHarnessCompat } from './harness-compat.mjs';

export const MODEL_TARGETS = ['pi', 'dsh'];

const PI_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const DSH_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const DSH_KEY_ENV = 'MAGPIE_GATEWAY_KEY';
const DSH_PI_ROW = 'llm-pi-ai';
const DSH_PI_PLUGIN = '@deepseek-ai/dsh-llm-pi-ai';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

export function modelTargetFiles({ home = os.homedir(), env = process.env } = {}) {
  const piDir = path.join(home, '.pi', 'agent');
  const dshHome = env.DSH_HOME || path.join(home, '.dsh');
  return {
    piDir,
    piModels: path.join(piDir, 'models.json'),
    piSettings: path.join(piDir, 'settings.json'),
    dshHome,
    dshPatch: path.join(dshHome, 'cordis.patch.yml'),
    dshDesktopPatch: path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'),
    dshProfilePatches: listDshProfilePatches(dshHome),
    dshCredentials: path.join(dshHome, '.credentials.yaml'),
    dshEnv: path.join(dshHome, '.env'),
  };
}

function listDshProfilePatches(dshHome) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(dshHome, 'profiles'), { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort();
  } catch {
    return [];
  }
  return names.map(name => path.join(dshHome, 'profiles', name, 'cordis.patch.yml'));
}

function dshPatchHasRoute(buf, providerIds) {
  if (!buf) return false;
  try {
    const doc = parseDocument(buf.toString('utf8'));
    const items = doc.contents?.items;
    if (!Array.isArray(items)) return false;
    const row = items.find(item => item?.get?.('id') === DSH_PI_ROW);
    const providers = row?.getIn?.(['config', 'providers'])?.toJSON?.() ?? {};
    return providerIds.some(id => id in providers);
  } catch {
    return false;
  }
}

function buildPiThinkingMap(levels) {
  if (!Array.isArray(levels) || !levels.length) return undefined;
  const set = new Set(levels.map(l => String(l).toLowerCase()));
  const out = {};
  for (const level of PI_LEVELS) {
    out[level] = set.has(level) ? level : null;
  }
  return out;
}

function buildDshReasoningEfforts(model) {
  const levels = Array.isArray(model.reasoningLevels) ? model.reasoningLevels : [];
  if (!model.reasoning && !levels.length) return false;
  if (!levels.length) return undefined;
  const out = {};
  for (const l of levels) {
    const clean = String(l).toLowerCase();
    if (clean === 'off' || clean === 'none') out.off = null;
    // dsh's llm-pi-ai schema rejects the whole plugin entry on an unknown level (e.g. `ultra`).
    else if (DSH_LEVELS.has(clean)) out[clean] = clean;
  }
  return Object.keys(out).some(k => k !== 'off') ? out : false;
}

function piBaseUrl(template) {
  return template.replace('{agent}', 'pi');
}

function dshBaseUrl(template) {
  return template.replace('{agent}', 'dsh');
}

function planPiModels({ desired, files, getBuffer, state, acceptDrift }) {
  const results = [];
  const modelsBefore = getBuffer(files.piModels);
  const settingsBefore = getBuffer(files.piSettings);
  const installed = modelsBefore !== null || settingsBefore !== null || fs.existsSync(files.piDir);

  if (!installed) {
    return [{
      target: 'pi',
      kind: 'models',
      file: files.piModels,
      skipped: 'client not configured on this machine',
      changed: false,
      add: [],
      update: [],
      remove: [],
      conflicts: [],
    }];
  }

  const mCfg = desired?.models;
  if (!mCfg?.available || !mCfg.baseUrlTemplate || !mCfg.apiKey || !Array.isArray(mCfg.models)) {
    return [{
      target: 'pi',
      kind: 'models',
      file: files.piModels,
      skipped: mCfg?.error || 'models unavailable from fleet',
      changed: false,
      add: [],
      update: [],
      remove: [],
      conflicts: [],
    }];
  }

  const providerId = mCfg.provider || 'magpie';
  const baseUrl = piBaseUrl(mCfg.baseUrlTemplate);
  const doc = parse(modelsBefore ?? Buffer.from('{}\n'), 'json');
  const providers = object(doc.providers) ? doc.providers : {};
  const existingProvider = providers[providerId];

  const prevHash = state?.files?.[path.resolve(files.piModels)]?.modelProviderHash ?? null;
  const curHash = existingProvider ? hash(stable(existingProvider)) : null;
  const ownedProvider =
    existingProvider === undefined ||
    existingProvider.baseUrl === baseUrl ||
    (prevHash && curHash === prevHash);

  const conflicts = ownedProvider ? [] : [providerId];

  const prevModelsById = new Map();
  if (Array.isArray(existingProvider?.models)) {
    for (const pm of existingProvider.models) {
      if (pm && typeof pm.id === 'string') prevModelsById.set(pm.id, pm);
    }
  }

  const desiredModels = mCfg.models.map(m => {
    const prev = prevModelsById.get(m.id) || prevModelsById.get(m.id.split('/').slice(1).join('/')) || {};
    const prevCompat = object(prev.compat) ? prev.compat : {};
    const thinkingLevelMap = buildPiThinkingMap(m.reasoningLevels);
    const entry = {
      ...prev,
      id: m.id,
      name: m.name || m.id,
      api: 'openai-completions',
      reasoning: Boolean(m.reasoning),
      input: Array.isArray(m.input) && m.input.length ? m.input : ['text'],
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      compat: { ...prevCompat, sendSessionAffinityHeaders: true },
    };
    if (thinkingLevelMap) entry.thinkingLevelMap = thinkingLevelMap;
    return entry;
  });

  const desiredProvider = {
    baseUrl,
    api: 'openai-completions',
    apiKey: mCfg.apiKey,
    models: desiredModels,
  };

  const operations = [];
  const shouldWrite = !conflicts.length || acceptDrift;
  if (shouldWrite) {
    operations.push({ keys: ['providers', providerId], value: desiredProvider });
  }

  const modelsAfter = render(modelsBefore ?? Buffer.from('{}\n'), 'json', operations) ?? modelsBefore;
  const modelsChanged = (modelsBefore?.toString('utf8') ?? null) !== (modelsAfter?.toString('utf8') ?? null);
  const add = existingProvider === undefined ? [providerId] : [];
  const update = existingProvider !== undefined && ownedProvider && modelsChanged ? [providerId] : [];

  const parsedAfter = parse(modelsAfter ?? Buffer.from('{}\n'), 'json');
  const nextProviderHash = get(parsedAfter, ['providers', providerId]) !== undefined
    ? hash(stable(get(parsedAfter, ['providers', providerId])))
    : null;

  results.push({
    target: 'pi',
    kind: 'models',
    file: files.piModels,
    before: modelsBefore,
    after: modelsAfter,
    changed: modelsChanged,
    add,
    update,
    remove: [],
    conflicts,
    nextModelHash: nextProviderHash,
  });

  if (settingsBefore !== null && shouldWrite) {
    const sDoc = parse(settingsBefore, 'json');
    const sOps = [];
    const modelIds = new Set(desiredModels.map(m => m.id));
    if (sDoc.defaultProvider === providerId && desiredModels.length && sDoc.defaultModel && !modelIds.has(sDoc.defaultModel)) {
      sOps.push({ keys: ['defaultModel'], value: desiredModels[0].id });
    }
    const settingsAfter = render(settingsBefore, 'json', sOps) ?? settingsBefore;
    const settingsChanged = settingsBefore.toString('utf8') !== settingsAfter.toString('utf8');
    if (settingsChanged) {
      results.push({
        target: 'pi',
        kind: 'models',
        file: files.piSettings,
        before: settingsBefore,
        after: settingsAfter,
        changed: true,
        add: [],
        update: ['defaultModel'],
        remove: [],
        conflicts: [],
      });
    }
  }

  return results;
}

function upsertEnvVar(beforeBuf, key, value) {
  const raw = beforeBuf ? beforeBuf.toString('utf8') : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw ? raw.split(/\r?\n/) : [];
  if (lines.length && lines.at(-1) === '') lines.pop();
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  const formatted = `${key}=${/[\s#"'\\]/.test(value) ? JSON.stringify(value) : value}`;
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) {
      lines[i] = formatted;
      replaced = true;
      break;
    }
  }
  if (!replaced) lines.push(formatted);
  return Buffer.from(lines.join(eol) + eol);
}

function upsertDshCredentials(beforeBuf, keyName, secret) {
  const baseText = beforeBuf ? beforeBuf.toString('utf8') : 'version: 1\nrefs: {}\n';
  const doc = parseDocument(baseText);
  if (doc.errors.length) throw new Error('Invalid .credentials.yaml (contents suppressed)');
  const version = doc.get('version');
  if (version !== undefined && version !== 1) {
    return beforeBuf;
  }
  if (version === undefined) doc.set('version', 1);
  doc.setIn(['refs', keyName], secret);
  return Buffer.from(doc.toString({ lineWidth: 0 }));
}

function planDshPatchFile(file, before, { desired, state, acceptDrift }) {
  const mCfg = desired.models;
  const providerId = mCfg.provider || 'magpie';
  const baseURL = dshBaseUrl(mCfg.baseUrlTemplate);
  const doc = parseDocument(before.toString('utf8'));
  if (doc.errors.length) throw new Error(`${file}: invalid YAML (contents suppressed)`);
  const seq = doc.contents;
  if (!seq || !Array.isArray(seq.items)) {
    throw new Error(`${file}: not a patch layer (top-level sequence expected)`);
  }

  const at = (node, key) => node?.get?.(key, true);
  let piItem = null;
  let defaultItem = null;
  for (const item of seq.items) {
    const id = at(item, 'id')?.value;
    if (id === DSH_PI_ROW) piItem = item;
    if (id === 'agent-default-model') defaultItem = item;
  }

  const existingProviders = piItem?.getIn(['config', 'providers'])?.toJSON?.() ?? {};
  const existingProvider = existingProviders[providerId];

  const prevHash = state?.files?.[path.resolve(file)]?.modelProviderHash ?? null;
  const curHash = existingProvider ? hash(stable(existingProvider)) : null;
  const ownedProvider =
    existingProvider === undefined ||
    existingProvider.baseURL === baseURL ||
    (prevHash && curHash === prevHash);
  const conflicts = ownedProvider ? [] : [providerId];

  const prevModelsById = new Map();
  if (Array.isArray(existingProvider?.models)) {
    for (const pm of existingProvider.models) {
      if (pm && typeof pm.id === 'string') prevModelsById.set(pm.id, pm);
    }
  }

  const desiredModels = mCfg.models.map(m => {
    const prev = prevModelsById.get(m.id) || prevModelsById.get(m.id.split('/').slice(1).join('/')) || {};
    const entry = {
      id: m.id,
      name: m.name || m.id,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      input: Array.isArray(m.input) && m.input.length ? m.input : ['text'],
      compat: filterHarnessCompat(prev.compat, 'openai-completions'),
    };
    const efforts = buildDshReasoningEfforts(m);
    if (efforts !== undefined) entry.reasoningEfforts = efforts;
    return entry;
  });

  const desiredRoute = {
    displayName: 'Magpie',
    api: 'openai-completions',
    baseURL,
    apiKeyEnv: DSH_KEY_ENV,
    models: desiredModels,
  };

  const shouldWrite = !conflicts.length || acceptDrift;
  let mutated = false;

  if (shouldWrite) {
    if (!piItem) {
      piItem = doc.createNode({
        id: DSH_PI_ROW,
        name: DSH_PI_PLUGIN,
        config: { providers: {} },
      });
      seq.items.unshift(piItem);
      mutated = true;
    }
    if (!equal(existingProvider, desiredRoute)) {
      piItem.setIn(['config', 'providers', providerId], doc.createNode(desiredRoute));
      mutated = true;
    }

    if (defaultItem) {
      const defCfg = defaultItem.get('config')?.toJSON?.() ?? {};
      const modelIds = new Set(desiredModels.map(m => m.id));
      if (defCfg.provider === providerId && desiredModels.length && defCfg.model && !modelIds.has(defCfg.model)) {
        defaultItem.setIn(['config', 'model'], desiredModels[0].id);
        mutated = true;
      }
    }
  }

  const after = mutated ? Buffer.from(doc.toString({ lineWidth: 0 })) : before;
  if (mutated) {
    const check = parseDocument(after.toString('utf8'));
    if (check.errors.length) throw new Error(`${file}: rewrite produced invalid YAML; refusing`);
  }

  const changed = before.toString('utf8') !== after.toString('utf8');
  const nextModelHash = hash(stable(desiredRoute));

  return {
    target: 'dsh',
    kind: 'models',
    file,
    before,
    after,
    changed,
    add: existingProvider === undefined ? [providerId] : [],
    update: existingProvider !== undefined && ownedProvider && changed ? [providerId] : [],
    remove: [],
    conflicts,
    nextModelHash: shouldWrite ? nextModelHash : curHash,
  };
}

function planDshModels({ desired, files, getBuffer, state, acceptDrift }) {
  const providerId = desired?.models?.provider || 'magpie';
  const profilePatches = (files.dshProfilePatches || [])
    .filter(f => path.resolve(f) !== path.resolve(files.dshDesktopPatch))
    .filter(f => dshPatchHasRoute(getBuffer(f), [providerId]));
  const patchFiles = [files.dshPatch, files.dshDesktopPatch, ...profilePatches].filter(f => getBuffer(f) !== null);
  if (!patchFiles.length) {
    return [{
      target: 'dsh',
      kind: 'models',
      file: files.dshPatch,
      skipped: 'client not configured on this machine',
      changed: false,
      add: [],
      update: [],
      remove: [],
      conflicts: [],
    }];
  }

  const mCfg = desired?.models;
  if (!mCfg?.available || !mCfg.baseUrlTemplate || !mCfg.apiKey || !Array.isArray(mCfg.models)) {
    return [{
      target: 'dsh',
      kind: 'models',
      file: patchFiles[0],
      skipped: mCfg?.error || 'models unavailable from fleet',
      changed: false,
      add: [],
      update: [],
      remove: [],
      conflicts: [],
    }];
  }

  const results = [];
  let hasConflict = false;
  for (const file of patchFiles) {
    const res = planDshPatchFile(file, getBuffer(file), { desired, state, acceptDrift });
    if (res.conflicts.length) hasConflict = true;
    results.push(res);
  }

  if (!hasConflict || acceptDrift) {
    const credsBefore = getBuffer(files.dshCredentials);
    const credsAfter = upsertDshCredentials(credsBefore, DSH_KEY_ENV, mCfg.apiKey);
    if ((credsBefore?.toString('utf8') ?? null) !== (credsAfter?.toString('utf8') ?? null)) {
      results.push({
        target: 'dsh',
        kind: 'models',
        file: files.dshCredentials,
        before: credsBefore,
        after: credsAfter,
        mode: 0o600,
        changed: true,
        add: credsBefore === null ? [DSH_KEY_ENV] : [],
        update: credsBefore !== null ? [DSH_KEY_ENV] : [],
        remove: [],
        conflicts: [],
      });
    }

    const envBefore = getBuffer(files.dshEnv);
    const envAfter = upsertEnvVar(envBefore, DSH_KEY_ENV, mCfg.apiKey);
    if ((envBefore?.toString('utf8') ?? null) !== envAfter.toString('utf8')) {
      results.push({
        target: 'dsh',
        kind: 'models',
        file: files.dshEnv,
        before: envBefore,
        after: envAfter,
        mode: 0o600,
        changed: true,
        add: envBefore === null ? [DSH_KEY_ENV] : [],
        update: envBefore !== null ? [DSH_KEY_ENV] : [],
        remove: [],
        conflicts: [],
      });
    }
  }

  return results;
}

export function planModelTarget(target, ctx) {
  if (target === 'pi') return planPiModels(ctx);
  if (target === 'dsh') return planDshModels(ctx);
  throw new Error(`Unknown model target: ${target}`);
}
