// Adapted from cyscjl/agy-colab-panel (MIT License) for standalone multi-account Colab Console.
import { execFile } from 'node:child_process';
import { readFile as fsReadFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { win32 as win32Path } from 'node:path';
import { promisify } from 'node:util';
import { httpsRequestThroughProxy, normalizeProxyUrl } from './proxy.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_VERIFY_URL = 'https://colaboratory.googleapis.com/';
export const COMMON_PROXY_PORTS = Object.freeze([7897, 7890, 10808, 10809, 1080, 20171]);

const ENV_PROXY_KEYS = Object.freeze([
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy',
]);
const SOURCE_RANK = Object.freeze({ system: 0, env: 1, port: 2 });
const WIN_INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

export function isWslEnvironment({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'linux') return false;
  if (env?.WSL_DISTRO_NAME || env?.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(os.release());
  } catch {
    return false;
  }
}

const defaultPort = (proto) => (proto === 'https:' ? 443 : (proto === 'socks5:' || proto === 'socks5h:' ? 1080 : 80));
const formatHost = (host) => (host.includes(':') && !host.startsWith('[') ? `[${host}]` : host);
const canonicalHost = (host) => (host === 'localhost' ? '127.0.0.1' : host);
const hostPortKey = ({ host, port }) => `${canonicalHost(host)}:${port}`;
const dedupKeyFor = ({ protocol, host, port }) =>
  `${protocol === 'socks5h' ? 'socks5' : protocol}://${formatHost(canonicalHost(host))}:${port}`;

export function sanitizeProxyCandidate(raw, { defaultProtocol = '', allowSocksAlias = false } = {}) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value || value.length > 512 || /[\x00-\x1f\x7f\s]/.test(value)) return null;

  if (value.includes('://')) {
    if (allowSocksAlias && /^socks:\/\//i.test(value)) value = `socks5://${value.slice(8)}`;
  } else {
    if (!defaultProtocol || /[?#]/.test(value)) return null;
    value = `${defaultProtocol}//${value}`;
  }

  let parsed;
  try { parsed = new URL(value); } catch { return null; }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) return null;

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === '0.0.0.0' || host === '::') return null;

  const port = parsed.port ? Number(parsed.port) : defaultPort(parsed.protocol);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  const url = `${parsed.protocol}//${formatHost(host)}:${port}`;
  return normalizeProxyUrl(url) ? { url, protocol: parsed.protocol.slice(0, -1), host, port } : null;
}

function buildHostPortCandidate(rawHost, rawPort, defaultProtocol, source) {
  const hostStr = String(rawHost ?? '').trim();
  const portNum = Number(rawPort);
  if (!hostStr || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  let input;
  if (hostStr.includes('://')) {
    try {
      const parsed = new URL(hostStr);
      parsed.username = '';
      parsed.password = '';
      if (!parsed.port) parsed.port = String(portNum);
      input = parsed.toString();
    } catch { return null; }
  } else {
    const clean = hostStr.replace(/^\[|\]$/g, '');
    input = `${defaultProtocol}//${net.isIP(clean) === 6 ? `[${clean}]` : hostStr}:${portNum}`;
  }
  const cand = sanitizeProxyCandidate(input, { allowSocksAlias: true });
  return cand ? { ...cand, source } : null;
}

function dedupeCandidates(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item) continue;
    const key = dedupKeyFor(item);
    if (!seen.has(key)) { seen.add(key); out.push(item); }
  }
  return out;
}

export function parseWindowsRegProxy(output = '') {
  const text = String(output || '');
  const enableMatch = text.match(/^[ \t]+ProxyEnable[ \t]+REG_\w+[ \t]+([^\r\n]+?)[ \t]*$/im);
  if (!enableMatch) return [];
  const rawEnable = enableMatch[1].trim();
  const enabled = /^0x/i.test(rawEnable) ? Number.parseInt(rawEnable, 16) : Number.parseInt(rawEnable, 10);
  if (enabled !== 1) return [];

  const server = text.match(/^[ \t]+ProxyServer[ \t]+REG_\w+[ \t]+([^\r\n]+?)[ \t]*$/im)?.[1]?.trim() || '';
  if (!server) return [];
  if (!server.includes('=')) {
    const item = sanitizeProxyCandidate(server, { defaultProtocol: 'http:', allowSocksAlias: true });
    return item ? [{ ...item, source: 'system' }] : [];
  }

  const buckets = { https: [], http: [], socks: [] };
  for (const part of server.split(';')) {
    const m = part.trim().match(/^([a-z0-9]+)\s*=\s*(.+)$/i);
    if (!m) continue;
    const scheme = m[1].toLowerCase();
    const bucket = scheme === 'https' || scheme === 'http' ? scheme : (/^socks(?:5h?)?$/.test(scheme) ? 'socks' : '');
    if (!bucket) continue;
    const defaultProtocol = bucket === 'socks' ? (scheme === 'socks5h' ? 'socks5h:' : 'socks5:') : 'http:';
    const item = sanitizeProxyCandidate(m[2].trim(), { defaultProtocol, allowSocksAlias: true });
    if (item) buckets[bucket].push({ ...item, source: 'system' });
  }
  return dedupeCandidates([...buckets.https, ...buckets.http, ...buckets.socks]);
}

export function parseMacScutilProxy(output = '') {
  const map = Object.create(null);
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = line.match(/^[ \t]*([A-Za-z][A-Za-z0-9_]*)[ \t]*:[ \t]*(.+?)[ \t]*$/);
    if (m && !m[2].startsWith('<')) map[m[1]] = m[2];
  }
  return dedupeCandidates([
    map.HTTPSEnable === '1' ? buildHostPortCandidate(map.HTTPSProxy, map.HTTPSPort, 'http:', 'system') : null,
    map.HTTPEnable === '1' ? buildHostPortCandidate(map.HTTPProxy, map.HTTPPort, 'http:', 'system') : null,
    map.SOCKSEnable === '1' ? buildHostPortCandidate(map.SOCKSProxy, map.SOCKSPort, 'socks5:', 'system') : null,
  ]);
}

function unquoteGVariant(raw) {
  const s = String(raw ?? '').trim();
  return ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) ? s.slice(1, -1).trim() : s;
}

export function parseGsettingsProxy(values = {}) {
  if (unquoteGVariant(values?.mode).toLowerCase() !== 'manual') return [];
  const specs = [
    [values?.https?.host ?? values?.httpsHost, values?.https?.port ?? values?.httpsPort, 'http:'],
    [values?.http?.host ?? values?.httpHost, values?.http?.port ?? values?.httpPort, 'http:'],
    [values?.socks?.host ?? values?.socksHost, values?.socks?.port ?? values?.socksPort, 'socks5:'],
  ];
  return dedupeCandidates(specs.map(([rawHost, rawPort, proto]) => {
    const host = unquoteGVariant(rawHost);
    const portStr = unquoteGVariant(rawPort).replace(/^(?:u?int(?:16|32|64))\s+/i, '').trim();
    const port = /^\d{1,5}$/.test(portStr) ? Number(portStr) : 0;
    return host && port >= 1 && port <= 65535 ? buildHostPortCandidate(host, port, proto, 'system') : null;
  }));
}

export function readEnvProxyCandidates(env = process.env) {
  const out = [];
  for (const key of ENV_PROXY_KEYS) {
    const raw = env?.[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const item = sanitizeProxyCandidate(raw);
    if (item) out.push({ ...item, source: 'env' });
  }
  return dedupeCandidates(out);
}

export async function readWslHostIp({ readFile = fsReadFile } = {}) {
  try {
    for (const line of String(await readFile('/proc/net/route', 'utf8') || '').split(/\r?\n/).slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4 || cols[1] !== '00000000' || !/^[0-9a-fA-F]{8}$/.test(cols[2]) || cols[2] === '00000000') continue;
      const flags = Number.parseInt(cols[3], 16);
      if (Number.isFinite(flags) && (flags & 0x2) === 0) continue;
      const ip = [6, 4, 2, 0].map((i) => Number.parseInt(cols[2].slice(i, i + 2), 16)).join('.');
      if (!ip.startsWith('127.') && ip !== '0.0.0.0') return ip;
    }
  } catch {}
  try {
    for (const line of String(await readFile('/etc/resolv.conf', 'utf8') || '').split(/\r?\n/)) {
      const m = line.replace(/#.*$/, '').trim().match(/^nameserver\s+(\d{1,3}(?:\.\d{1,3}){3})$/);
      if (!m) continue;
      const parts = m[1].split('.').map(Number);
      if (!parts.some((n) => n > 255) && parts[0] !== 127 && m[1] !== '0.0.0.0') return m[1];
    }
  } catch {}
  return '';
}

async function execQuiet(execFileFn, file, args, { timeoutMs = 1500, signal } = {}) {
  if (signal?.aborted) return { stdout: '', code: 'ABORT_ERR' };
  try {
    const res = await execFileFn(file, args, { timeout: Math.max(1, timeoutMs), windowsHide: true, encoding: 'utf8', signal });
    return { stdout: typeof res === 'string' ? res : String(res?.stdout || ''), code: '' };
  } catch (err) {
    return { stdout: '', code: err?.code || 'ERR' };
  }
}

export async function readSystemProxyCandidates({
  platform = process.platform, env = process.env, isWsl, wslHostIp,
  timeoutMs = 1500, signal, execFile: execFileFn = execFileAsync, readFile: readFileFn = fsReadFile,
} = {}) {
  if (signal?.aborted) return [];
  const wsl = typeof isWsl === 'boolean' ? isWsl : isWslEnvironment({ platform, env });

  if (platform === 'win32') {
    const sysRoot = String(env?.SystemRoot || env?.SYSTEMROOT || env?.systemroot || '').trim();
    const regExe = sysRoot ? win32Path.join(sysRoot, 'System32', 'reg.exe') : 'reg.exe';
    const { stdout } = await execQuiet(execFileFn, regExe, ['query', WIN_INET_KEY], { timeoutMs, signal });
    return parseWindowsRegProxy(stdout);
  }
  if (platform === 'darwin') {
    const { stdout } = await execQuiet(execFileFn, '/usr/sbin/scutil', ['--proxy'], { timeoutMs, signal });
    return parseMacScutilProxy(stdout);
  }
  if (platform === 'linux' && wsl) {
    const queryWslReg = async () => {
      const first = await execQuiet(execFileFn, 'reg.exe', ['query', WIN_INET_KEY], { timeoutMs, signal });
      if (first.stdout || first.code !== 'ENOENT') return first.stdout;
      return (await execQuiet(execFileFn, '/mnt/c/Windows/System32/reg.exe', ['query', WIN_INET_KEY], { timeoutMs, signal })).stdout;
    };
    const [hostIp, regOut] = await Promise.all([
      wslHostIp !== undefined ? Promise.resolve(wslHostIp) : readWslHostIp({ readFile: readFileFn }),
      queryWslReg(),
    ]);
    const expanded = [];
    for (const item of parseWindowsRegProxy(regOut)) {
      expanded.push(item);
      if (hostIp && canonicalHost(item.host) === '127.0.0.1') {
        const mapped = sanitizeProxyCandidate(`${item.protocol}://${hostIp}:${item.port}`);
        if (mapped) expanded.push({ ...mapped, source: 'system' });
      }
    }
    return dedupeCandidates(expanded);
  }
  if (platform === 'linux') {
    const { stdout: mode } = await execQuiet(execFileFn, 'gsettings', ['get', 'org.gnome.system.proxy', 'mode'], { timeoutMs, signal });
    if (unquoteGVariant(mode).toLowerCase() !== 'manual') return [];
    const queries = [
      ['get', 'org.gnome.system.proxy.https', 'host'], ['get', 'org.gnome.system.proxy.https', 'port'],
      ['get', 'org.gnome.system.proxy.http', 'host'], ['get', 'org.gnome.system.proxy.http', 'port'],
      ['get', 'org.gnome.system.proxy.socks', 'host'], ['get', 'org.gnome.system.proxy.socks', 'port'],
    ];
    const [httpsHost, httpsPort, httpHost, httpPort, socksHost, socksPort] = await Promise.all(
      queries.map((args) => execQuiet(execFileFn, 'gsettings', args, { timeoutMs, signal }).then((r) => r.stdout))
    );
    return parseGsettingsProxy({ mode, httpsHost, httpsPort, httpHost, httpPort, socksHost, socksPort });
  }
  return [];
}

function createBudget(timeoutMs, outerSignal) {
  const controller = new AbortController();
  const startedAt = Date.now();
  const maxMs = Math.max(1, Number(timeoutMs) || 4500);
  const onOuterAbort = () => controller.abort(outerSignal.reason || new Error('aborted'));
  let timer = null;
  if (outerSignal?.aborted) {
    onOuterAbort();
  } else {
    if (outerSignal) outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    timer = setTimeout(() => controller.abort(new Error('timeout')), maxMs);
    timer.unref?.();
  }
  return {
    signal: controller.signal,
    remainingMs: () => Math.max(0, maxMs - (Date.now() - startedAt)),
    dispose() {
      if (timer) { clearTimeout(timer); timer = null; }
      outerSignal?.removeEventListener('abort', onOuterAbort);
    },
  };
}

export function isTcpPortOpen(host, port, { timeoutMs = 250, signal } = {}) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const onAbort = () => done(false);
    const done = (open) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      socket.setTimeout(0);
      try { socket.destroy(); } catch {}
      resolve(open);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(Math.max(1, timeoutMs));
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
}

function isAuthChallengeError(err) {
  if (!err) return false;
  if (err.statusCode === 407 || err.needsAuth === true) return true;
  const msg = String(err.message || '');
  return /\bHTTP\s+407\b/i.test(msg) || /SOCKS5\b.*(?:auth|\u8ba4\u8bc1)/i.test(msg);
}

export async function verifyProxyCandidate(rawUrl, {
  verifyUrl = DEFAULT_VERIFY_URL, timeoutMs = 3000, signal, tlsOptions,
  requestThroughProxy = httpsRequestThroughProxy,
} = {}) {
  const normalized = normalizeProxyUrl(rawUrl);
  if (!normalized || signal?.aborted) return { verified: false, needsAuth: false, latencyMs: 0 };
  try { if (new URL(verifyUrl).protocol !== 'https:') return { verified: false, needsAuth: false, latencyMs: 0 }; }
  catch { return { verified: false, needsAuth: false, latencyMs: 0 }; }

  const startedAt = Date.now();
  const budget = createBudget(timeoutMs, signal);
  try {
    const res = await requestThroughProxy(verifyUrl, normalized, {
      method: 'HEAD', redirect: 'manual',
      timeoutMs: Math.max(1, budget.remainingMs()),
      signal: budget.signal, tlsOptions,
    });
    try { await res?.body?.cancel?.(); } catch {}
    try { res?.body?.socket?.destroy?.(); } catch {}
    const status = Number(res?.status || 0);
    return {
      verified: Number.isInteger(status) && status >= 100 && status < 600,
      needsAuth: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  } catch (err) {
    return { verified: false, needsAuth: isAuthChallengeError(err), latencyMs: Math.max(0, Date.now() - startedAt) };
  } finally {
    budget.dispose();
  }
}

function compareCandidates(a, b) {
  if (a.verified !== b.verified) return a.verified ? -1 : 1;
  const rankDiff = (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9);
  if (rankDiff !== 0) return rankDiff;
  return a.latencyMs !== b.latencyMs ? a.latencyMs - b.latencyMs : a.url.localeCompare(b.url);
}

export async function detectLocalProxies({
  platform = process.platform, env = process.env, isWsl,
  verifyUrl = DEFAULT_VERIFY_URL, ports = COMMON_PROXY_PORTS,
  timeoutMs = 4500, commandTimeoutMs = 1500, tcpTimeoutMs = 250, probeTimeoutMs = 3000,
  signal, tlsOptions, execFile: execFileFn = execFileAsync, readFile: readFileFn = fsReadFile,
  checkTcpPort = isTcpPortOpen, probe = verifyProxyCandidate,
} = {}) {
  const budget = createBudget(timeoutMs, signal);
  try {
    if (budget.signal.aborted) return { ok: true, candidates: [], recommended: null };
    const wsl = typeof isWsl === 'boolean' ? isWsl : isWslEnvironment({ platform, env });
    const wslHostIp = wsl ? await readWslHostIp({ readFile: readFileFn }) : '';
    const scanHosts = wsl && wslHostIp ? ['127.0.0.1', wslHostIp] : ['127.0.0.1'];
    const validPorts = [...new Set((Array.isArray(ports) ? ports : COMMON_PROXY_PORTS)
      .map(Number).filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535))];

    const envCandidates = readEnvProxyCandidates(env);
    const [systemCandidates, openEndpoints] = await Promise.all([
      readSystemProxyCandidates({
        platform, env, isWsl: wsl, wslHostIp,
        timeoutMs: Math.min(commandTimeoutMs, Math.max(1, budget.remainingMs())),
        signal: budget.signal, execFile: execFileFn, readFile: readFileFn,
      }),
      Promise.all(scanHosts.flatMap((host) => validPorts.map(async (port) => {
        const open = await checkTcpPort(host, port, {
          timeoutMs: Math.min(tcpTimeoutMs, Math.max(1, budget.remainingMs())),
          signal: budget.signal,
        });
        return open ? { host, port } : null;
      }))).then((list) => list.filter(Boolean)),
    ]);
    if (budget.signal.aborted) return { ok: true, candidates: [], recommended: null };

    const knownCandidates = dedupeCandidates([...systemCandidates, ...envCandidates]);
    const knownKeys = new Set(knownCandidates.map(dedupKeyFor));
    const knownHostPorts = new Set(knownCandidates.map(hostPortKey));

    const runProbe = async (cand) => {
      const remaining = budget.remainingMs();
      if (budget.signal.aborted || remaining <= 0) return null;
      let res;
      try {
        res = await probe(cand.url, { verifyUrl, timeoutMs: Math.min(probeTimeoutMs, remaining), signal: budget.signal, tlsOptions });
      } catch { return null; }
      const verified = res?.verified === true;
      const needsAuth = !verified && res?.needsAuth === true;
      if (!verified && !needsAuth) return null;
      return {
        url: cand.url, protocol: cand.protocol, host: cand.host, port: cand.port,
        source: cand.source, verified, needsAuth,
        latencyMs: Math.max(0, Math.round(Number(res?.latencyMs) || 0)),
      };
    };

    const probePortEndpoint = async ({ host, port }) => {
      for (const proto of ['http', 'socks5']) {
        const cand = sanitizeProxyCandidate(`${proto}://${formatHost(host)}:${port}`);
        if (!cand || knownKeys.has(dedupKeyFor(cand))) continue;
        const hit = await runProbe({ ...cand, source: 'port' });
        if (hit) return hit;
      }
      return null;
    };

    const unmappedOpen = openEndpoints.filter((ep) => !knownHostPorts.has(hostPortKey(ep)));
    const [knownResults, portResults] = await Promise.all([
      Promise.all(knownCandidates.map(runProbe)),
      Promise.all(unmappedOpen.map(probePortEndpoint)),
    ]);

    const hitHostPorts = new Set([...knownResults, ...portResults].filter(Boolean).map(hostPortKey));
    const fallbackOpen = openEndpoints.filter((ep) => knownHostPorts.has(hostPortKey(ep)) && !hitHostPorts.has(hostPortKey(ep)));
    const fallbackResults = fallbackOpen.length && !budget.signal.aborted
      ? await Promise.all(fallbackOpen.map(probePortEndpoint))
      : [];

    const bestByKey = new Map();
    for (const item of [...knownResults, ...portResults, ...fallbackResults]) {
      if (!item) continue;
      const key = dedupKeyFor(item);
      const existing = bestByKey.get(key);
      if (!existing || compareCandidates(item, existing) < 0) bestByKey.set(key, item);
    }
    const candidates = [...bestByKey.values()].sort(compareCandidates);
    return { ok: true, candidates, recommended: candidates.find((c) => c.verified) || null };
  } finally {
    budget.dispose();
  }
}
