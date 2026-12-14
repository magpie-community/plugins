// Fleet remote binding, desired-state fetch, report submission, and MCP/model probes.
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { equal, parse, privateDir, read, transaction, withLock } from './core.mjs';

export const REMOTE_FILE = 'remote.json';
export const STATE_FILE = 'state.json';

const DEVICE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,}$/;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

export function fingerprint(token) {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
}

export function defaultConfigDir(override, env = process.env, home = os.homedir()) {
  return path.resolve(override || env.MAGPIE_FLEET_HOME || path.join(home, '.magpie-fleet'));
}

export function validateBundle(raw) {
  if (!object(raw)) throw new Error('Invalid bundle: JSON object expected');
  const allowed = new Set(['fleetUrl', 'device', 'token']);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) throw new Error(`Invalid bundle: unexpected field '${k}'`);
  }
  if (typeof raw.device !== 'string' || !DEVICE_RE.test(raw.device)) {
    throw new Error('Invalid bundle: device name must be lowercase letters, digits and dashes (max 32)');
  }
  if (typeof raw.fleetUrl !== 'string') {
    throw new Error('Invalid bundle: missing fleetUrl');
  }
  let u;
  try { u = new URL(raw.fleetUrl); } catch { throw new Error('Invalid bundle: malformed fleetUrl'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Invalid bundle: fleetUrl must use https:// (or http:// for loopback only)');
  }
  if (u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname)) {
    throw new Error('Invalid bundle: fleetUrl must be a bare origin');
  }
  if (u.protocol === 'http:' && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) {
    throw new Error('Invalid bundle: non-loopback fleetUrl must use HTTPS');
  }
  if (typeof raw.token !== 'string' || !TOKEN_RE.test(raw.token)) {
    throw new Error('Invalid bundle: invalid device token');
  }
  return { fleetUrl: u.origin, device: raw.device, token: raw.token };
}

export function loadRemote(dir) {
  const bytes = read(path.join(dir, REMOTE_FILE));
  if (!bytes) throw new Error('No remote configured; run magpie-fleet remote set --bundle -');
  return validateBundle(parse(bytes, 'json'));
}

export function setRemote(dir, bytes) {
  const remote = validateBundle(parse(bytes, 'json'));
  privateDir(dir);
  return withLock(dir, () => {
    const file = path.join(dir, REMOTE_FILE);
    const before = read(file);
    const after = Buffer.from(JSON.stringify(remote, null, 2) + '\n');
    const prev = before ? parse(before, 'json') : null;
    const txId = prev && equal(prev, remote)
      ? null
      : transaction(dir, [{ file, before, after, mode: 0o600 }]);
    return {
      device: remote.device,
      fleetUrl: remote.fleetUrl,
      fingerprint: fingerprint(remote.token),
      transaction: txId,
    };
  });
}

export function showRemote(dir) {
  const r = loadRemote(dir);
  return {
    device: r.device,
    fleetUrl: r.fleetUrl,
    fingerprint: fingerprint(r.token),
  };
}

export function loadState(dir) {
  const file = path.join(dir, STATE_FILE);
  const before = read(file);
  if (!before) return { file, before: null, state: { version: 1, appliedVersion: null, files: {} } };
  const parsed = parse(before, 'json');
  return {
    file,
    before,
    state: {
      version: 1,
      appliedVersion: parsed?.appliedVersion ?? null,
      updatedAt: parsed?.updatedAt ?? null,
      files: object(parsed?.files) ? parsed.files : {},
    },
  };
}

export function localIPv4Addresses() {
  const out = new Set();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const e of entries || []) {
      if (e.family === 'IPv4' && !e.internal && e.address) out.add(e.address);
    }
  }
  return out;
}

/**
 * On a host where host-to-own-LAN-IP hairpinning is blocked, rewrite URLs
 * targeting this machine's own NIC IPv4 to 127.0.0.1.
 */
export function resolveHostLocalUrl(rawUrl, localIPs = localIPv4Addresses()) {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' && localIPs.has(u.hostname)) {
      u.hostname = '127.0.0.1';
      return u.href.replace(/\/$/, rawUrl.endsWith('/') ? '/' : '');
    }
  } catch {}
  return rawUrl;
}

export async function fetchDesired(remote, { timeoutMs = 15_000, localIPs } = {}) {
  const base = resolveHostLocalUrl(remote.fleetUrl, localIPs).replace(/\/+$/, '');
  const res = await fetch(`${base}/api/v1/desired`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${remote.token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Fleet rejected device token (HTTP ${res.status}); re-run remote set with a fresh bundle`);
  }
  if (!res.ok) {
    throw new Error(`Fleet desired fetch failed (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!object(data) || typeof data.version !== 'string' || !object(data.mcp) || typeof data.mcp.url !== 'string') {
    throw new Error('Fleet returned malformed desired payload');
  }
  const resolvedMcpUrl = resolveHostLocalUrl(data.mcp.url, localIPs);
  if (resolvedMcpUrl !== data.mcp.url) {
    data.mcp = { ...data.mcp, url: resolvedMcpUrl };
  }
  return data;
}

export async function postReport(remote, report, { timeoutMs = 10_000, localIPs } = {}) {
  const base = resolveHostLocalUrl(remote.fleetUrl, localIPs).replace(/\/+$/, '');
  const res = await fetch(`${base}/api/v1/reports`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${remote.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return await res.json();
}

async function mcpRpc(url, token, body, session, timeoutMs) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(session ? { 'Mcp-Session-Id': session } : {}),
  };
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let message = null;
  if (body.id !== undefined && res.ok) {
    const ct = res.headers.get('content-type') || '';
    const payloads = ct.includes('text/event-stream')
      ? text.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim())
      : [text];
    for (const p of payloads) {
      try {
        const m = JSON.parse(p);
        if (m.id === body.id) message = m;
      } catch {}
    }
  }
  return { status: res.status, session: res.headers.get('mcp-session-id') || session, message };
}

export async function probeMcpHub(desired, { timeoutMs = 20_000 } = {}) {
  const keys = desired?.mcp?.keys || {};
  const entries = Object.entries(keys).filter(([, v]) => typeof v === 'string' && v.length > 0);
  if (!entries.length) {
    return { status: 'skipped', reason: 'no MCP keys provisioned for this device' };
  }
  const [agent, key] = entries[0];
  const url = desired.mcp.url;
  const started = Date.now();
  try {
    const init = await mcpRpc(
      url,
      key,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'magpie-fleet-check', version: '0.1.0' },
        },
      },
      null,
      timeoutMs,
    );
    if (init.status === 401 || init.status === 403) {
      return { status: 'unauthorized', url, agent, http: init.status, ms: Date.now() - started };
    }
    if (!init.message?.result) {
      return { status: 'error', url, agent, stage: 'initialize', http: init.status, ms: Date.now() - started };
    }
    await mcpRpc(url, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.session, timeoutMs);
    const list = await mcpRpc(
      url,
      key,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      init.session,
      timeoutMs,
    );
    const tools = list.message?.result?.tools;
    if (!Array.isArray(tools)) {
      return { status: 'error', url, agent, stage: 'tools/list', http: list.status, ms: Date.now() - started };
    }
    const byServer = {};
    for (const t of tools) {
      const name = String(t?.name || '');
      const idx = name.indexOf('__');
      const srv = idx > 0 ? name.slice(0, idx) : '_hub';
      byServer[srv] = (byServer[srv] || 0) + 1;
    }
    return {
      status: 'ok',
      url,
      agent,
      tools: tools.length,
      servers: Object.keys(byServer).sort().reduce((acc, k) => ({ ...acc, [k]: byServer[k] }), {}),
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      status: 'unreachable',
      url,
      agent,
      reason: err.name === 'TimeoutError' ? 'timeout' : err.cause?.code || err.name,
      ms: Date.now() - started,
    };
  }
}

export async function probeModels(desired, { timeoutMs = 15_000 } = {}) {
  const m = desired?.models;
  if (!m?.available || !m.baseUrlTemplate || !m.apiKey) {
    return { status: 'unavailable', ...(m?.error ? { reason: m.error } : {}) };
  }
  const baseUrl = m.baseUrlTemplate.replace('{agent}', 'pi').replace(/\/+$/, '');
  const url = `${baseUrl}/models`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${m.apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      return { status: 'unauthorized', url, http: res.status, ms: Date.now() - started };
    }
    if (!res.ok) {
      return { status: 'error', url, http: res.status, ms: Date.now() - started };
    }
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
    return {
      status: 'ok',
      url,
      models: list.length,
      ...(m.stale ? { stale: true } : {}),
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      status: 'unreachable',
      url,
      reason: err.name === 'TimeoutError' ? 'timeout' : err.cause?.code || err.name,
      ms: Date.now() - started,
    };
  }
}
