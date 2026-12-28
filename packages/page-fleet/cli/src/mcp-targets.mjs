// MCP target writers for 9 AI coding clients. Each client receives a single `magpie`
// Streamable HTTP entry pointing at the Magpie MCP hub with its per-(device, agent) key.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { stringify as stringifyToml } from 'smol-toml';
import { equal, get, hash, parse, render, stable } from './core.mjs';

export const MCP_TARGETS = [
  'claude',
  'claude-desktop',
  'cursor',
  'zed',
  'codex',
  'pi',
  'harness',
  'antigravity',
  'devin',
];

export const TARGET_TO_AGENT = {
  claude: 'claude',
  'claude-desktop': 'claude-desktop',
  cursor: 'cursor',
  zed: 'zed',
  codex: 'codex',
  pi: 'pi',
  harness: 'dsh',
  antigravity: 'antigravity',
  devin: 'devin',
};

export const MCP_REMOTE = 'mcp-remote@0.16.5';
export const DESKTOP_AUTH_ENV = 'MAGPIE_DESKTOP_AUTH';

const DSH_MCP = '@deepseek-ai/dsh-mcp-client';
const CODEX_KEEP = ['enabled', 'startup_timeout_sec', 'tool_timeout_sec', 'enabled_tools', 'disabled_tools'];

const CREATE = {
  claude: false,
  'claude-desktop': true,
  cursor: true,
  zed: true,
  codex: false,
  pi: true,
  harness: false,
  antigravity: true,
  devin: true,
};

const BASE = {
  claude: ['mcpServers'],
  'claude-desktop': ['mcpServers'],
  cursor: ['mcpServers'],
  zed: ['context_servers'],
  pi: ['mcpServers'],
  antigravity: ['mcpServers'],
  devin: ['mcpServers'],
};

const URL_KEY = { antigravity: 'serverUrl' };
const urlKey = target => URL_KEY[target] || 'url';
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`MCP: ${msg}`); };

export function mcpTargetFiles({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const dshHome = env.DSH_HOME || path.join(home, '.dsh');
  const desktopPatch = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
  return {
    claude: path.join(home, '.claude.json'),
    'claude-desktop': platform === 'win32'
      ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : path.join(config, 'Claude', 'claude_desktop_config.json'),
    cursor: path.join(home, '.cursor', 'mcp.json'),
    zed: platform === 'win32'
      ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Zed', 'settings.json')
      : path.join(config, 'zed', 'settings.json'),
    codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'),
    pi: path.join(home, '.pi', 'agent', 'mcp.json'),
    harness: path.join(dshHome, 'cordis.patch.yml'),
    harnessDesktop: desktopPatch,
    antigravity: path.join(env.ANTIGRAVITY_HOME || path.join(home, '.gemini', 'config'), 'mcp_config.json'),
    devin: platform === 'win32'
      ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'devin', 'mcp_config.json')
      : path.join(config, 'devin', 'mcp_config.json'),
  };
}

export function npxCommand({ platform = process.platform, execPath = process.execPath } = {}) {
  if (platform === 'win32') return 'npx';
  const local = path.join(path.dirname(execPath), 'npx');
  return fs.existsSync(local) ? local : 'npx';
}

const desktopUrlOf = entry =>
  Array.isArray(entry?.args) && entry.args.some(a => /^mcp-remote(@|$)/.test(a))
    ? entry.args.find(a => /^https?:\/\//.test(a))
    : undefined;

const desktopEntry = (url, npx) => ({
  command: npx,
  args: [
    '-y',
    MCP_REMOTE,
    url,
    ...(url.startsWith('http:') ? ['--allow-http'] : []),
    '--header',
    `Authorization:\${${DESKTOP_AUTH_ENV}}`,
  ],
});

const httpEntryOf = (target, url, auth) => {
  if (target === 'antigravity') return { serverUrl: url, headers: { Authorization: auth } };
  if (target === 'devin') return { url, transport: 'http', headers: { Authorization: auth } };
  if (target === 'claude' || target === 'pi') return { type: 'http', url, headers: { Authorization: auth } };
  return { url, headers: { Authorization: auth } };
};

function isOurHubUrl(url, hubUrl) {
  if (typeof url !== 'string') return false;
  if (url === hubUrl) return true;
  return /^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1)[^/]*\/mcp\/magpie\/hub$/.test(url);
}

/**
 * Classify existing MCP entries into add/update/remove/conflicts.
 * `prevEntryHash` is the sha256 of the `magpie` entry last written by magpie-fleet (if any).
 */
function classifyEntries(existing, serverName, hubUrl, urlOfEntry, prevEntryHash) {
  const add = [];
  const update = [];
  const remove = [];
  const conflicts = [];

  const curHub = existing[serverName];
  if (curHub === undefined) {
    add.push(serverName);
  } else {
    const curUrl = urlOfEntry(curHub);
    const curHash = hash(stable(curHub));
    if (isOurHubUrl(curUrl, hubUrl) || (prevEntryHash && curHash === prevEntryHash)) {
      update.push(serverName);
    } else {
      conflicts.push(serverName);
    }
  }

  return { add, update, remove, conflicts };
}

function planJsonMcp(target, file, before, { serverName, hubUrl, auth, acceptDrift, npx, prevHash }) {
  const doc = parse(before ?? Buffer.from('{}\n'), 'json');
  const base = BASE[target];
  const existing = get(doc, base) || {};
  if (!object(existing)) fail(`${file}: ${base.join('.')} is not an object`);
  const key = urlKey(target);
  const urlOfEntry = target === 'claude-desktop'
    ? desktopUrlOf
    : entry => entry?.[key] ?? (key === 'url' ? undefined : entry?.url);

  const p = classifyEntries(existing, serverName, hubUrl, urlOfEntry, prevHash);
  const operations = [];

  const writeHub = p.add.includes(serverName) || p.update.includes(serverName) || (acceptDrift && p.conflicts.includes(serverName));
  if (writeHub) {
    if (target === 'claude-desktop') {
      for (const [field, value] of Object.entries(desktopEntry(hubUrl, npx))) {
        operations.push({ keys: [...base, serverName, field], value });
      }
      operations.push({ keys: [...base, serverName, 'env', DESKTOP_AUTH_ENV], value: auth });
      if (path.isAbsolute(npx) && existing[serverName]?.env?.PATH === undefined) {
        operations.push({
          keys: [...base, serverName, 'env', 'PATH'],
          value: [path.dirname(npx), '/usr/bin', '/bin'].join(':'),
        });
      }
      for (const field of ['type', 'url', 'headers']) {
        if (existing[serverName]?.[field] !== undefined) {
          operations.push({ keys: [...base, serverName, field], remove: true });
        }
      }
    } else {
      const desired = httpEntryOf(target, hubUrl, auth);
      for (const [field, value] of Object.entries(desired)) {
        operations.push({ keys: [...base, serverName, field], value });
      }
      if (key !== 'url' && existing[serverName]?.url !== undefined) {
        operations.push({ keys: [...base, serverName, 'url'], remove: true });
      }
    }
  }

  const after = render(before ?? Buffer.from('{}\n'), 'json', operations) ?? before;
  const afterDoc = parse(after ?? Buffer.from('{}\n'), 'json');
  const prevHubEntry = existing[serverName];
  const nextHubEntry = get(afterDoc, [...base, serverName]);
  const nextEntryHash = nextHubEntry !== undefined ? hash(stable(nextHubEntry)) : null;
  const changed = (before?.toString('utf8') ?? null) !== (after?.toString('utf8') ?? null);
  const actualUpdate = p.update.filter(id => id !== serverName || !equal(prevHubEntry, nextHubEntry));
  return { ...p, update: actualUpdate, after, changed, nextEntryHash };
}

function planCodexMcp(file, before, { serverName, hubUrl, auth, acceptDrift, prevHash }) {
  const text = before.toString('utf8');
  const doc = parse(before, 'toml');
  const existing = object(doc.mcp_servers) ? doc.mcp_servers : {};
  const p = classifyEntries(existing, serverName, hubUrl, entry => entry?.url, prevHash);

  const carriedOf = id =>
    Object.fromEntries(CODEX_KEEP.filter(k => existing[id]?.[k] !== undefined).map(k => [k, existing[id][k]]));
  const desiredHub = { url: hubUrl, http_headers: { Authorization: auth }, ...carriedOf(serverName) };

  const shouldWriteHub =
    (p.add.includes(serverName) || p.update.includes(serverName) || (acceptDrift && p.conflicts.includes(serverName))) &&
    !equal(existing[serverName], desiredHub);

  const touched = new Set(shouldWriteHub ? [serverName] : []);
  if (!touched.size) {
    const curHash = existing[serverName] ? hash(stable(existing[serverName])) : null;
    return { ...p, update: [], after: before, changed: false, nextEntryHash: curHash };
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const header = /^\s*\[\s*mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))(?:\.[^\]]*)?\s*\]\s*(?:#.*)?$/;
  const keep = [];
  let insertAt = -1;
  for (let i = 0; i < lines.length;) {
    const m = lines[i].match(header);
    const id = m && (m[1] ?? m[2]);
    if (!id || !touched.has(id)) {
      keep.push(lines[i]);
      i++;
      continue;
    }
    if (insertAt < 0) insertAt = keep.length;
    i++;
    while (i < lines.length && !/^\s*\[/.test(lines[i])) i++;
  }

  const blocks = [];
  if (shouldWriteHub) {
    const carried = carriedOf(serverName);
    const extra = Object.keys(carried).length ? stringifyToml(carried).trim().split(/\r?\n/) : [];
    blocks.push(
      `[mcp_servers.${serverName}]`,
      `url = ${JSON.stringify(hubUrl)}`,
      `http_headers = { Authorization = ${JSON.stringify(auth)} }`,
      ...extra,
      '',
    );
  }
  if (blocks.length) {
    if (insertAt < 0) {
      while (keep.length && keep.at(-1) === '') keep.pop();
      keep.push('');
      insertAt = keep.length;
    }
    keep.splice(insertAt, 0, ...blocks);
  }

  let outText = keep.join(eol).replace(/(\r?\n){3,}/g, eol + eol);
  if (outText && !outText.endsWith(eol)) outText += eol;
  const after = Buffer.from(outText);

  const expected = structuredClone(doc);
  expected.mcp_servers = { ...existing };
  if (shouldWriteHub) expected.mcp_servers[serverName] = desiredHub;
  if (!Object.keys(expected.mcp_servers).length) delete expected.mcp_servers;
  const parsedAfter = parse(after, 'toml');
  if (!equal(parsedAfter, expected)) {
    fail(`${file}: Codex rewrite would change unmanaged content; refusing`);
  }
  const nextEntryHash = parsedAfter.mcp_servers?.[serverName]
    ? hash(stable(parsedAfter.mcp_servers[serverName]))
    : null;
  const actualUpdate = shouldWriteHub && p.update.includes(serverName) ? [serverName] : [];
  return { ...p, update: actualUpdate, after, changed: before.toString('utf8') !== after.toString('utf8'), nextEntryHash };
}

function planHarnessMcp(file, before, { serverName, hubUrl, auth, acceptDrift, prevHash }) {
  const doc = parseDocument(before.toString('utf8'));
  if (doc.errors.length) fail(`${file}: invalid YAML (contents suppressed)`);
  const seq = doc.contents;
  if (!seq || !Array.isArray(seq.items)) fail(`${file}: not a patch layer (top-level sequence expected)`);

  const at = (node, key) => node?.get?.(key, true);
  const insertBlock = item => {
    const v = at(item, 'insert');
    return v && Array.isArray(v.items) ? v : null;
  };
  const containers = [seq, ...seq.items.map(insertBlock).filter(Boolean)];
  const existing = {};
  const where = {};
  for (const container of containers) {
    for (const item of container.items) {
      if (at(item, 'name')?.value !== DSH_MCP) continue;
      const config = at(item, 'config');
      const id = at(config, 'serverName')?.value;
      if (typeof id === 'string') {
        const cfgObj = config?.toJSON?.() ?? {};
        existing[id] = cfgObj;
        where[id] = { container, item };
      }
    }
  }

  const p = classifyEntries(existing, serverName, hubUrl, entry => entry?.url, prevHash);
  let mutated = false;

  let createdInsert = null;
  const insertTarget = () => {
    const found = seq.items.map(insertBlock).find(Boolean);
    if (found) return found;
    if (!createdInsert) {
      const node = doc.createNode({ insert: [] });
      seq.items.push(node);
      createdInsert = at(node, 'insert');
    }
    return createdInsert;
  };

  const inSync = id => {
    const cfg = where[id]?.item?.get('config')?.toJSON?.() ?? {};
    return cfg.transport === 'streamable-http' && cfg.url === hubUrl && equal(cfg.headers, { Authorization: auth });
  };

  const hubUpdated = (p.update.includes(serverName) || (acceptDrift && p.conflicts.includes(serverName))) && !inSync(serverName);
  if (hubUpdated) {
    const item = where[serverName].item;
    item.setIn(['config', 'transport'], 'streamable-http');
    item.setIn(['config', 'url'], hubUrl);
    item.setIn(['config', 'headers'], doc.createNode({ Authorization: auth }));
    mutated = true;
  } else if (p.add.includes(serverName)) {
    const ids = new Set(containers.flatMap(c => c.items.map(item => at(item, 'id')?.value)));
    let entryId = `mcp-${serverName}`;
    for (let n = 2; ids.has(entryId); n++) entryId = `mcp-${serverName}-${n}`;
    insertTarget().items.push(
      doc.createNode({
        id: entryId,
        name: DSH_MCP,
        config: {
          serverName,
          transport: 'streamable-http',
          url: hubUrl,
          headers: { Authorization: auth },
          failOnStartupError: false,
        },
      }),
    );
    mutated = true;
  }

  // A top-level patch entry only overrides a plugin the bundles already declare; a new
  // dsh-mcp-client instance is silently ignored unless it sits in an `insert` list.
  if (where[serverName]?.container === seq) {
    const { item } = where[serverName];
    seq.items = seq.items.filter(x => x !== item);
    insertTarget().items.push(item);
    mutated = true;
  }

  if (!mutated) {
    const curHash = existing[serverName] ? hash(stable(existing[serverName])) : null;
    return { ...p, update: [], after: before, changed: false, nextEntryHash: curHash };
  }

  const after = Buffer.from(doc.toString({ lineWidth: 0 }));
  const check = parseDocument(after.toString('utf8'));
  if (check.errors.length) fail(`${file}: rewrite produced invalid YAML; refusing`);

  const managedIds = new Set([serverName]);
  const foreign = d => {
    const isManaged = item =>
      at(item, 'name')?.value === DSH_MCP && managedIds.has(at(at(item, 'config'), 'serverName')?.value);
    return d.contents.items
      .map(item => {
        const block = insertBlock(item);
        if (!block) return isManaged(item) ? null : String(item);
        const rest = block.items.filter(x => !isManaged(x));
        return rest.length ? `insert:${rest.map(String).join('\n')}` : null;
      })
      .filter(x => x !== null);
  };
  if (!equal(foreign(parseDocument(before.toString('utf8'))), foreign(check))) {
    fail(`${file}: rewrite would change unmanaged entries; refusing`);
  }

  let nextEntryHash = null;
  const checkContainers = [check.contents, ...check.contents.items.map(insertBlock).filter(Boolean)];
  for (const c of checkContainers) {
    for (const item of c.items) {
      if (at(item, 'name')?.value === DSH_MCP && at(at(item, 'config'), 'serverName')?.value === serverName) {
        nextEntryHash = hash(stable(at(item, 'config')?.toJSON?.() ?? {}));
      }
    }
  }

  const actualUpdate = hubUpdated && p.update.includes(serverName) ? [serverName] : [];
  return { ...p, update: actualUpdate, after, changed: before.toString('utf8') !== after.toString('utf8'), nextEntryHash };
}

export function planMcpTarget(target, { desired, files, getBuffer, state, acceptDrift, npx }) {
  const agent = TARGET_TO_AGENT[target];
  if (!agent) fail(`unknown MCP target ${target}`);
  const key = desired?.mcp?.keys?.[agent];
  const fileList = target === 'harness'
    ? [files.harness, ...(files.harnessDesktop && getBuffer(files.harnessDesktop) !== null ? [files.harnessDesktop] : [])]
    : [files[target]];

  if (!key) {
    return [{
      target,
      kind: 'mcp',
      file: fileList[0],
      skipped: `no MCP key provisioned for agent ${agent}`,
      changed: false,
      add: [],
      update: [],
      remove: [],
      conflicts: [],
    }];
  }

  const serverName = desired.mcp.serverName || 'magpie';
  const hubUrl = desired.mcp.url;
  const auth = `Bearer ${key}`;
  const results = [];

  for (const file of fileList) {
    const before = getBuffer(file);
    if (before === null && !(CREATE[target] && fs.existsSync(path.dirname(file)))) {
      results.push({
        target,
        kind: 'mcp',
        file,
        skipped: 'client not configured on this machine',
        changed: false,
        add: [],
        update: [],
        remove: [],
        conflicts: [],
      });
      continue;
    }
    const prevHash = state?.files?.[path.resolve(file)]?.mcpEntryHash ?? null;
    const opts = { serverName, hubUrl, auth, acceptDrift, npx, prevHash };
    const plan = target === 'codex'
      ? planCodexMcp(file, before, opts)
      : target === 'harness'
        ? planHarnessMcp(file, before, opts)
        : planJsonMcp(target, file, before, opts);

    results.push({
      target,
      kind: 'mcp',
      file,
      before,
      ...plan,
    });
  }
  return results;
}
