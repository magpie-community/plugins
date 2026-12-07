// Adapted from cyscjl/agy-colab-panel (MIT License) for standalone multi-account Colab Console.
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_PROXY_BYPASS = 'localhost,127.0.0.1,::1';
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const UNSAFE_CHARS = /[\x00-\x1f\x7f\s'"`\\;$|&<>]/;
const UNSAFE_BYPASS_CHARS = /[\x00-\x1f\x7f'"`\\$|&<>]/;
const REQUIRED_LOOPBACK = ['localhost', '127.0.0.1', '::1'];
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
const SYSTEM_PROXY_TTL_MS = 30_000;
const systemProxyCache = new WeakMap();

export function hasProxyEnv(env) {
  return Object.entries(env || {}).some(([key, value]) =>
    PROXY_ENV_KEYS.includes(key.toUpperCase()) && typeof value === 'string' && value.trim());
}

async function readSystemProxies() {
  const { readSystemProxyCandidates } = await import('./proxy-detect.mjs');
  return readSystemProxyCandidates({ timeoutMs: 750, signal: AbortSignal.timeout(750) });
}

export function cachedSystemProxyUrls(reader = process.env.NODE_TEST_CONTEXT ? null : readSystemProxies) {
  if (!reader) return [];
  const now = Date.now();
  let cached = systemProxyCache.get(reader);
  if (!cached || now >= cached.expiresAt) {
    cached = {
      expiresAt: now + SYSTEM_PROXY_TTL_MS,
      urls: null,
    };
    cached.urls = Promise.resolve().then(reader)
      .then((candidates) => [...new Set(candidates.map((candidate) => normalizeProxyUrl(candidate.url)).filter(Boolean))])
      .catch(() => [])
      .then((urls) => (cached.urls = urls));
    systemProxyCache.set(reader, cached);
  }
  return cached.urls;
}

export function normalizeProxyUrl(raw = '') {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 256 || UNSAFE_CHARS.test(trimmed)) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
  if (!parsed.hostname) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  }
  const auth = (parsed.username || parsed.password)
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
    : '';
  const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[')
    ? `[${parsed.hostname}]`
    : parsed.hostname;
  const port = parsed.port ? `:${parsed.port}` : '';
  return `${parsed.protocol}//${auth}${host}${port}`;
}

function safeDecodeUriComponent(raw = '') {
  try {
    return decodeURIComponent(raw);
  } catch {
    return String(raw || '');
  }
}

function formatHostPort(host, port) {
  const clean = String(host || '').replace(/^\[|\]$/g, '');
  const bracketed = clean.includes(':') ? `[${clean}]` : clean;
  return `${bracketed}:${port}`;
}

function parseIpv6Bytes(ip) {
  const clean = String(ip || '').replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIP(clean) !== 6) return null;
  const sides = clean.split('::');
  if (sides.length > 2) return null;
  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || net.isIP(tok) !== 4) return null;
        const octets = tok.split('.').map(Number);
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        const val = Number.parseInt(tok, 16);
        if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
        groups.push(val);
      }
    }
    return groups;
  };
  const left = parsePart(sides[0]);
  const right = sides.length === 2 ? parsePart(sides[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 ? missing !== 0 : missing < 0) return null;
  const full = sides.length === 2 ? [...left, ...new Array(missing).fill(0), ...right] : left;
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) out.writeUInt16BE(full[i], i * 2);
  return out;
}

function buildSocks5ConnectPacket(targetHost, targetPort) {
  const clean = String(targetHost || '').replace(/^\[|\]$/g, '');
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    const parts = clean.split('.').map((n) => Number(n) & 0xff);
    const req = Buffer.alloc(10);
    req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x01;
    for (let i = 0; i < 4; i++) req[4 + i] = parts[i];
    req.writeUInt16BE(targetPort, 8);
    return req;
  }
  if (ipVer === 6) {
    const addr = parseIpv6Bytes(clean);
    if (addr) {
      const req = Buffer.alloc(22);
      req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x04;
      addr.copy(req, 4);
      req.writeUInt16BE(targetPort, 20);
      return req;
    }
  }
  const domainBytes = Buffer.from(clean, 'ascii');
  const req = Buffer.alloc(7 + domainBytes.length);
  req[0] = 0x05;
  req[1] = 0x01; // CONNECT
  req[2] = 0x00;
  req[3] = 0x03; // DOMAINNAME
  req[4] = domainBytes.length;
  domainBytes.copy(req, 5);
  req.writeUInt16BE(targetPort, 5 + domainBytes.length);
  return req;
}

function tlsServernameOption(host) {
  const clean = String(host || '').replace(/^\[|\]$/g, '');
  return clean && net.isIP(clean) === 0 ? { servername: clean } : {};
}

export function maskProxyUrl(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const normalized = normalizeProxyUrl(trimmed);
  const candidate = normalized || trimmed;
  try {
    const parsed = new URL(candidate);
    if (!parsed.username && !parsed.password) return normalized || trimmed;
    const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[')
      ? `[${parsed.hostname}]`
      : parsed.hostname;
    const port = parsed.port ? `:${parsed.port}` : '';
    const suffix = normalized ? '' : `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`;
    return `${parsed.protocol}//***@${host}${port}${suffix}`;
  } catch {
    return trimmed.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#]+@/i, '$1***@');
  }
}

export function isValidProxyUrl(raw = '') {
  if (typeof raw !== 'string') return false;
  if (!raw.trim()) return true;
  return normalizeProxyUrl(raw) !== null;
}

export function normalizeProxyBypass(raw = '') {
  if (typeof raw !== 'string') return null;
  if (raw.length > 512 || UNSAFE_BYPASS_CHARS.test(raw)) return null;
  const parts = raw
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set();
  const ordered = [];
  const push = (item) => {
    const clean = item === '[::1]' ? '::1' : item;
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    ordered.push(clean);
  };
  for (const required of REQUIRED_LOOPBACK) push(required);
  for (const part of parts) push(part);
  const combined = ordered.join(',');
  if (combined.length > 480) return null;
  return combined;
}

export function isValidProxyBypass(raw = '') {
  return normalizeProxyBypass(raw) !== null;
}

function defaultPortForProtocol(protocol) {
  if (protocol === 'https:') return 443;
  if (protocol === 'socks5:' || protocol === 'socks5h:') return 1080;
  return 80;
}

const CROSS_ORIGIN_STRIP_HEADERS = new Set([
  'authorization',
  'x-goog-api-key',
  'ocp-apim-subscription-key',
  'ocp-apim-subscription-region',
  'x-api-key',
  'api-key',
  'cookie',
  'proxy-authorization',
]);

function ipv4ToInt(ip) {
  const raw = String(ip || '');
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value >>> 0;
}

function globMatchesHost(pattern, host) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(host);
}

export function shouldBypassProxy(url, bypassCsv = DEFAULT_PROXY_BYPASS) {
  let parsed;
  try {
    parsed = url instanceof URL ? url : new URL(String(url));
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^\[|\]$|\.$/g, '').toLowerCase();
  if (!host) return false;
  const ipv4 = ipv4ToInt(host);
  if (
    host === 'localhost' || host === '::1' || host.endsWith('.localhost') || (ipv4 >>> 24) === 127 ||
    /^::ffff:7f[\da-f]{2}:/.test(host)
  ) {
    return true;
  }
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'ws:') &&
    (host.endsWith('.local') || (ipv4 >>> 24) === 10 || (ipv4 >>> 20) === 0xac1 ||
      (ipv4 >>> 16) === 0xc0a8 || (ipv4 >>> 16) === 0xa9fe ||
      (net.isIPv6(host) && /^(?:f[cd]|fe[89ab])/.test(host)))
  ) {
    return true;
  }
  const targetPort = parsed.port
    ? String(parsed.port)
    : (parsed.protocol === 'http:' || parsed.protocol === 'ws:' ? '80' : '443');
  const rules = String(bypassCsv || '')
    .split(/[,;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const rawRule of rules) {
    if (rawRule === '*') return true;
    let ruleHost = rawRule;
    let rulePort = '';
    if (!ruleHost.includes('/')) {
      const m = ruleHost.match(/^(\[[^\]]+\]|[^:]+):(\d{1,5})$/);
      if (m) {
        ruleHost = m[1];
        rulePort = m[2];
      }
    }
    ruleHost = ruleHost.replace(/^\[|\]$/g, '');
    if (!ruleHost) continue;
    if (rulePort && rulePort !== targetPort) continue;
    if (ruleHost.includes('/')) {
      const segments = ruleHost.split('/');
      if (segments.length !== 2) continue;
      const [base, prefixStr] = segments;
      if (!/^\d{1,2}$/.test(prefixStr)) continue;
      const prefix = Number(prefixStr);
      const targetInt = ipv4ToInt(host);
      const baseInt = ipv4ToInt(base);
      if (targetInt !== null && baseInt !== null && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        if ((targetInt & mask) === (baseInt & mask)) return true;
      }
      continue;
    }
    if (ruleHost.startsWith('*.')) {
      const suffix = ruleHost.slice(2);
      if (suffix && host.endsWith(`.${suffix}`)) return true;
      continue;
    }
    if (ruleHost.startsWith('.')) {
      const suffix = ruleHost.slice(1);
      if (suffix && (host === suffix || host.endsWith(`.${suffix}`))) return true;
      continue;
    }
    if (ruleHost.includes('*')) {
      if (globMatchesHost(ruleHost, host)) return true;
      continue;
    }
    if (host === ruleHost) return true;
  }
  return false;
}

// ==================== Powertools 免 TUN 检测与智能退让 ====================

function combineBypassLists(...lists) {
  const joined = lists
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean)
    .join(',');
  return normalizeProxyBypass(joined) || DEFAULT_PROXY_BYPASS;
}

function readEnvProxyUrl(env = process.env, protocol = 'https:') {
  const keys = protocol === 'http:'
    ? ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy']
    : PROXY_ENV_KEYS;
  for (const key of keys) {
    const raw = env?.[key];
    if (typeof raw === 'string' && raw.trim()) {
      const normalized = normalizeProxyUrl(raw);
      if (normalized) return normalized;
    }
  }
  return '';
}

export function detectPowertoolsProxy({ home = homedir(), env = process.env } = {}) {
  const envBypass = [env?.NO_PROXY, env?.no_proxy].find((v) => typeof v === 'string' && v.trim()) || '';
  const managedSpec = typeof env?.AGY_POWERTOOLS_PROXY_SPEC === 'string'
    ? env.AGY_POWERTOOLS_PROXY_SPEC.trim()
    : '';

  // 1. 优先检测 Powertools 持久化配置（无需重启客户端即可立即感知最新免 TUN 开关状态）
  let settingsDetected = null;
  try {
    const settingsPath = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'settings.json');
    if (existsSync(settingsPath)) {
      const saved = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (saved?.proxyEnabled && saved?.proxyUrl) {
        const normalized = normalizeProxyUrl(saved.proxyUrl);
        if (normalized) {
          settingsDetected = {
            detected: true,
            source: 'powertools',
            reason: managedSpec ? 'env+settings' : 'settings',
            activeInEnv: Boolean(managedSpec),
            proxyUrl: normalized,
            displayUrl: maskProxyUrl(normalized),
            bypass: combineBypassLists(saved.proxyBypass, envBypass),
          };
        }
      } else if (saved && saved.proxyEnabled === false) {
        // 用户已在 Powertools 中明确关闭免 TUN（即便当前进程仍残留旧环境变量，也应尊重最新开关）
        return {
          detected: false,
          source: '',
          reason: '',
          activeInEnv: Boolean(managedSpec),
          proxyUrl: '',
          displayUrl: '',
          bypass: combineBypassLists(envBypass),
        };
      }
    }
  } catch {}

  if (settingsDetected) return settingsDetected;

  // 2. 回退检测进程中 Powertools 注入的免 TUN 标记环境变量
  if (managedSpec) {
    const specParts = managedSpec.split('|');
    const envUrl = readEnvProxyUrl(env) || normalizeProxyUrl(specParts[0] || '') || '';
    if (envUrl) {
      return {
        detected: true,
        source: 'powertools',
        reason: 'env',
        activeInEnv: true,
        proxyUrl: envUrl,
        displayUrl: maskProxyUrl(envUrl),
        bypass: combineBypassLists(specParts[1] || '', envBypass),
      };
    }
  }

  return {
    detected: false,
    source: '',
    reason: '',
    activeInEnv: false,
    proxyUrl: '',
    displayUrl: '',
    bypass: combineBypassLists(envBypass),
  };
}

export function detectExternalNoTunProxy({ home = homedir(), env = process.env, protocol = 'https:' } = {}) {
  const pt = detectPowertoolsProxy({ home, env });
  if (pt.detected && pt.proxyUrl) {
    return {
      detected: true,
      source: 'powertools',
      reason: pt.reason,
      activeInEnv: pt.activeInEnv,
      proxyUrl: pt.proxyUrl,
      displayUrl: pt.displayUrl,
      bypass: pt.bypass,
      powertools: pt,
    };
  }

  // 若 Powertools 已在设置中明确关闭但当前进程仍残留旧的 AGY_POWERTOOLS_PROXY_SPEC，不误判为外部免 TUN
  if (!pt.activeInEnv) {
    const envUrl = readEnvProxyUrl(env, protocol);
    if (envUrl) {
      const envBypass = [env?.NO_PROXY, env?.no_proxy].find((v) => typeof v === 'string' && v.trim()) || '';
      return {
        detected: true,
        source: 'env',
        reason: 'env',
        activeInEnv: true,
        proxyUrl: envUrl,
        displayUrl: maskProxyUrl(envUrl),
        bypass: combineBypassLists(envBypass),
        powertools: pt,
      };
    }
  }

  return {
    detected: false,
    source: '',
    reason: '',
    activeInEnv: pt.activeInEnv,
    proxyUrl: '',
    displayUrl: '',
    bypass: pt.bypass,
    powertools: pt,
  };
}

export function resolveEffectiveColabProxy({
  config = {},
  home = homedir(),
  env = process.env,
  protocol = 'https:',
} = {}) {
  const envBypass = [env?.NO_PROXY, env?.no_proxy].find((v) => typeof v === 'string' && v.trim()) || '';

  // 1. 智能退让：检测到 Powertools 或其他插件/启动器已注入免 TUN 代理，自动退让并直接复用
  const external = detectExternalNoTunProxy({ home, env, protocol });
  if (external.detected && external.proxyUrl) {
    return {
      source: external.source, // 'powertools' | 'env'
      backedOff: true,
      proxyUrl: external.proxyUrl,
      displayUrl: external.displayUrl,
      bypass: external.bypass,
      external,
      powertools: external.powertools,
    };
  }

  // 2. Colab 面板独立免 TUN 代理
  const selfUrl = normalizeProxyUrl(config?.proxy_url || '') || '';
  const selfBypass = combineBypassLists(config?.proxy_bypass, envBypass);
  if (config?.proxy_enabled && selfUrl) {
    return {
      source: 'self',
      backedOff: false,
      proxyUrl: selfUrl,
      displayUrl: maskProxyUrl(selfUrl),
      bypass: selfBypass,
      external,
      powertools: external.powertools,
    };
  }

  // 3. 未显式配置时，交由操作系统代理自动回退 -> 直连
  return {
    source: 'system_fallback',
    backedOff: false,
    proxyUrl: '',
    displayUrl: '',
    bypass: selfBypass,
    external,
    powertools: external.powertools,
  };
}

export async function inspectColabProxyState({
  config = {},
  home = homedir(),
  env = process.env,
  includeSystemPreview = true,
} = {}) {
  const effective = resolveEffectiveColabProxy({ config, home, env });
  const rawSelfUrl = typeof config?.proxy_url === 'string' ? config.proxy_url.trim() : '';
  const normalizedSelfUrl = normalizeProxyUrl(rawSelfUrl) || '';
  const selfBypass = normalizeProxyBypass(config?.proxy_bypass ?? DEFAULT_PROXY_BYPASS) || DEFAULT_PROXY_BYPASS;

  let systemProxyDisplay = '';
  if (includeSystemPreview && effective.source === 'system_fallback') {
    try {
      const sysUrls = await cachedSystemProxyUrls();
      if (Array.isArray(sysUrls) && sysUrls.length > 0) {
        systemProxyDisplay = maskProxyUrl(sysUrls[0]);
      }
    } catch {}
  }

  let effectiveMode = effective.source;
  let effectiveDisplayUrl = effective.displayUrl;
  if (effectiveMode === 'system_fallback') {
    if (systemProxyDisplay) {
      effectiveMode = 'system';
      effectiveDisplayUrl = systemProxyDisplay;
    } else {
      effectiveMode = 'direct';
      effectiveDisplayUrl = '';
    }
  }

  return {
    backed_off: effective.backedOff,
    backoff_source: effective.backedOff ? effective.external.source : '', // 'powertools' | 'env' | ''
    backoff_reason: effective.backedOff ? effective.external.reason : '',
    external_display_url: effective.backedOff ? effective.external.displayUrl : '',
    powertools_detected: effective.powertools.detected,
    powertools_display_url: effective.powertools.displayUrl,
    powertools_active_in_env: effective.powertools.activeInEnv,
    self_enabled: Boolean(config?.proxy_enabled),
    self_url: maskProxyUrl(normalizedSelfUrl || rawSelfUrl),
    self_has_credentials: Boolean(normalizedSelfUrl && maskProxyUrl(normalizedSelfUrl) !== normalizedSelfUrl),
    self_bypass: selfBypass,
    effective_mode: effectiveMode, // 'powertools' | 'env' | 'self' | 'system' | 'direct'
    effective_display_url: effectiveDisplayUrl,
    effective_bypass: effective.bypass,
  };
}

// ==================== 代理连通性探测 ====================

function probeHttpConnect(parsed, { host, port, targetHost, targetPort, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    const startedAt = Date.now();
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve({ ...result, latencyMs: Date.now() - startedAt });
    };
    const connectOpts = { host, port };
    const socket = parsed.protocol === 'https:'
      ? tls.connect({ ...connectOpts, ...tlsServernameOption(host) })
      : net.createConnection(connectOpts);
    socket.setTimeout(timeoutMs);

    const onConnected = () => {
      const target = formatHostPort(targetHost, targetPort);
      const headers = [
        `CONNECT ${target} HTTP/1.1`,
        `Host: ${target}`,
        'Proxy-Connection: keep-alive',
      ];
      if (parsed.username || parsed.password) {
        const creds = `${safeDecodeUriComponent(parsed.username)}:${safeDecodeUriComponent(parsed.password)}`;
        headers.push(`Proxy-Authorization: Basic ${Buffer.from(creds, 'utf8').toString('base64')}`);
      }
      socket.write(headers.join('\r\n') + '\r\n\r\n');
    };

    if (parsed.protocol === 'https:') socket.once('secureConnect', onConnected);
    else socket.once('connect', onConnected);

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      const idx = buffer.indexOf('\r\n');
      if (idx === -1) {
        if (buffer.length > 4096) finish({ ok: false, reachable: true, tunnelOk: false, error: '代理返回了无效的响应头' });
        return;
      }
      const statusLine = buffer.slice(0, idx).trim();
      const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})(?:\s+(.*))?$/i);
      if (!match) {
        finish({ ok: false, reachable: true, tunnelOk: false, error: `代理响应异常：${statusLine.slice(0, 64)}` });
        return;
      }
      const code = Number(match[1]);
      if (code >= 200 && code < 300) {
        finish({ ok: true, reachable: true, tunnelOk: true, statusCode: code });
      } else if (code === 407) {
        finish({ ok: false, reachable: true, tunnelOk: false, statusCode: code, error: '代理需要身份验证（HTTP 407）' });
      } else {
        finish({ ok: false, reachable: true, tunnelOk: false, statusCode: code, error: `代理拒绝转发目标地址（HTTP ${code}）` });
      }
    });

    socket.once('timeout', () => finish({ ok: false, reachable: false, tunnelOk: false, error: `代理连接超时（${host}:${port}）` }));
    socket.once('error', (err) => finish({ ok: false, reachable: false, tunnelOk: false, error: `无法连接代理 ${host}:${port}（${err.code || err.message}）` }));
    socket.once('end', () => finish({ ok: false, reachable: true, tunnelOk: false, error: '代理提前断开了连接' }));
  });
}

function probeSocks5Connect(parsed, { host, port, targetHost, targetPort, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    const startedAt = Date.now();
    const hasAuth = Boolean(parsed.username || parsed.password);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve({ ...result, latencyMs: Date.now() - startedAt });
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);

    let stage = 'greeting';
    let buf = Buffer.alloc(0);

    const sendConnect = () => {
      stage = 'connect';
      socket.write(buildSocks5ConnectPacket(targetHost, targetPort));
    };

    socket.once('connect', () => {
      const methods = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
      socket.write(methods);
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting' && buf.length >= 2) {
        const ver = buf[0], method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05) {
          finish({ ok: false, reachable: true, tunnelOk: false, error: '目标端口不是有效的 SOCKS5 代理' });
          return;
        }
        if (method === 0x00) {
          sendConnect();
        } else if (method === 0x02 && hasAuth) {
          stage = 'auth';
          const u = Buffer.from(safeDecodeUriComponent(parsed.username), 'utf8');
          const p = Buffer.from(safeDecodeUriComponent(parsed.password), 'utf8');
          const authBuf = Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]);
          socket.write(authBuf);
        } else {
          finish({ ok: false, reachable: true, tunnelOk: false, error: 'SOCKS5 代理需要用户名密码认证或不支持当前认证方式' });
          return;
        }
      }
      if (stage === 'auth' && buf.length >= 2) {
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          finish({ ok: false, reachable: true, tunnelOk: false, error: 'SOCKS5 代理认证失败' });
          return;
        }
        sendConnect();
      }
      if (stage === 'connect' && buf.length >= 4) {
        const ver = buf[0], rep = buf[1];
        if (ver !== 0x05) {
          finish({ ok: false, reachable: true, tunnelOk: false, error: 'SOCKS5 代理返回格式异常' });
          return;
        }
        if (rep === 0x00) {
          finish({ ok: true, reachable: true, tunnelOk: true });
        } else {
          finish({ ok: false, reachable: true, tunnelOk: false, error: `SOCKS5 转发失败（错误码 0x${rep.toString(16).padStart(2, '0')}）` });
        }
      }
    });

    socket.once('timeout', () => finish({ ok: false, reachable: false, tunnelOk: false, error: `代理连接超时（${host}:${port}）` }));
    socket.once('error', (err) => finish({ ok: false, reachable: false, tunnelOk: false, error: `无法连接代理 ${host}:${port}（${err.code || err.message}）` }));
    socket.once('end', () => finish({ ok: false, reachable: true, tunnelOk: false, error: 'SOCKS5 代理提前断开了连接' }));
  });
}

export async function probeProxyConnectivity(rawUrl, {
  timeoutMs = 4500,
  targetHost = 'colaboratory.googleapis.com',
  targetPort = 443,
} = {}) {
  const normalized = normalizeProxyUrl(rawUrl);
  if (!normalized) {
    return { ok: false, reachable: false, tunnelOk: false, error: '代理地址无效，请使用 http://、https:// 或 socks5:// 开头', url: '' };
  }
  const parsed = new URL(normalized);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : defaultPortForProtocol(parsed.protocol);
  const res = parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:'
    ? await probeSocks5Connect(parsed, { host, port, targetHost, targetPort, timeoutMs })
    : await probeHttpConnect(parsed, { host, port, targetHost, targetPort, timeoutMs });
  return { ...res, url: maskProxyUrl(normalized) };
}

// ==================== HTTP / HTTPS / SOCKS5 隧道请求引擎 ====================

function openHttpConnectTunnel(parsedProxy, { host, port, targetHost, targetPort, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error('已取消'));
      return;
    }
    let settled = false;
    const socket = parsedProxy.protocol === 'https:'
      ? tls.connect({ host, port, ...tlsServernameOption(host) })
      : net.createConnection({ host, port });
    const onAbort = () => done(signal.reason || new Error('已取消'));
    const done = (err, sock) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) { try { socket.destroy(); } catch {} reject(err); }
      else resolve(sock);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(timeoutMs);
    const onConnected = () => {
      const target = formatHostPort(targetHost, targetPort);
      const lines = [
        `CONNECT ${target} HTTP/1.1`,
        `Host: ${target}`,
        'Proxy-Connection: keep-alive',
      ];
      if (parsedProxy.username || parsedProxy.password) {
        const creds = `${safeDecodeUriComponent(parsedProxy.username)}:${safeDecodeUriComponent(parsedProxy.password)}`;
        lines.push(`Proxy-Authorization: Basic ${Buffer.from(creds, 'utf8').toString('base64')}`);
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
    };
    if (parsedProxy.protocol === 'https:') socket.once('secureConnect', onConnected);
    else socket.once('connect', onConnected);
    let headerBuf = Buffer.alloc(0);
    const onData = (chunk) => {
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const endIdx = headerBuf.indexOf('\r\n\r\n');
      if (endIdx === -1) {
        if (headerBuf.length > 8192) done(new Error('代理响应头过大'));
        return;
      }
      socket.off('data', onData);
      const statusLine = headerBuf.subarray(0, headerBuf.indexOf('\r\n')).toString('latin1').trim();
      const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const code = match ? Number(match[1]) : 0;
      if (code < 200 || code >= 300) {
        const err = new Error(`代理拒绝连接 (HTTP ${code || 'invalid'})`);
        if (code === 407) err.statusCode = 407;
        done(err);
        return;
      }
      const leftover = headerBuf.subarray(endIdx + 4);
      if (leftover.length) socket.unshift(leftover);
      socket.setTimeout(0);
      done(null, socket);
    };
    socket.on('data', onData);
    socket.once('timeout', () => done(new Error('代理连接超时')));
    socket.once('error', (err) => done(err));
    socket.once('end', () => done(new Error('代理提前断开连接')));
  });
}

function openSocks5Tunnel(parsedProxy, { host, port, targetHost, targetPort, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error('已取消'));
      return;
    }
    let settled = false;
    const hasAuth = Boolean(parsedProxy.username || parsedProxy.password);
    const socket = net.createConnection({ host, port });
    const onAbort = () => done(signal.reason || new Error('已取消'));
    const done = (err, sock) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) { try { socket.destroy(); } catch {} reject(err); }
      else resolve(sock);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(timeoutMs);
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    const sendConnect = () => {
      stage = 'connect';
      socket.write(buildSocks5ConnectPacket(targetHost, targetPort));
    };
    socket.once('connect', () => {
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting' && buf.length >= 2) {
        const ver = buf[0], method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05) { done(new Error('SOCKS5 代理响应无效')); return; }
        if (method === 0x00) sendConnect();
        else if (method === 0x02 && hasAuth) {
          stage = 'auth';
          const u = Buffer.from(safeDecodeUriComponent(parsedProxy.username), 'utf8');
          const p = Buffer.from(safeDecodeUriComponent(parsedProxy.password), 'utf8');
          socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
        } else {
          const err = new Error('SOCKS5 代理认证方式不支持');
          err.needsAuth = true;
          done(err);
          return;
        }
      }
      if (stage === 'auth' && buf.length >= 2) {
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          const err = new Error('SOCKS5 代理认证失败');
          err.needsAuth = true;
          done(err);
          return;
        }
        sendConnect();
      }
      if (stage === 'connect' && buf.length >= 4) {
        if (buf[0] !== 0x05 || buf[1] !== 0x00) { done(new Error(`SOCKS5 转发失败 (0x${buf[1].toString(16)})`)); return; }
        const atyp = buf[3];
        const needed = atyp === 1 ? 10 : atyp === 4 ? 22 : atyp === 3 ? (buf.length >= 5 ? 7 + buf[4] : 999) : 999;
        if (buf.length < needed) return;
        const leftover = buf.subarray(needed);
        socket.off('data', onData);
        if (leftover.length) socket.unshift(leftover);
        socket.setTimeout(0);
        done(null, socket);
      }
    };
    socket.on('data', onData);
    socket.once('timeout', () => done(new Error('SOCKS5 代理超时')));
    socket.once('error', (err) => done(err));
    socket.once('end', () => done(new Error('SOCKS5 代理提前断开')));
  });
}

async function openProxiedTcpOrTlsSocket(proxyUrl, { targetHost, targetPort, secure, timeoutMs = 15000, signal, tlsOptions }) {
  const normalizedProxy = normalizeProxyUrl(proxyUrl);
  if (!normalizedProxy) throw new Error('代理地址格式无效');
  const parsedProxy = new URL(normalizedProxy);
  const proxyHost = parsedProxy.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = parsedProxy.port ? Number(parsedProxy.port) : defaultPortForProtocol(parsedProxy.protocol);
  const socks = parsedProxy.protocol === 'socks5:' || parsedProxy.protocol === 'socks5h:';
  const rawSocket = await (socks ? openSocks5Tunnel : openHttpConnectTunnel)(parsedProxy, {
    host: proxyHost,
    port: proxyPort,
    targetHost,
    targetPort,
    timeoutMs,
    signal,
  });
  if (signal?.aborted) {
    rawSocket.destroy();
    throw (signal.reason || new Error('已取消'));
  }
  if (!secure) return rawSocket;

  const tlsSocket = tls.connect({ ...(tlsOptions || {}), socket: rawSocket, ...tlsServernameOption(targetHost) });
  await new Promise((resolve, reject) => {
    let settled = false;
    const onTlsErr = (err) => {
      cleanup();
      tlsSocket.destroy();
      if (!settled) { settled = true; reject(err); }
    };
    const onSecureConnect = () => {
      cleanup();
      tlsSocket.off('error', onTlsErr);
      if (!settled) { settled = true; resolve(); }
    };
    const onAbort = () => {
      cleanup();
      tlsSocket.destroy();
      if (!settled) { settled = true; reject(signal.reason || new Error('已取消')); }
    };
    const timer = setTimeout(() => {
      cleanup();
      tlsSocket.destroy();
      if (!settled) { settled = true; reject(new Error('TLS 握手超时')); }
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      tlsSocket.off('secureConnect', onSecureConnect);
    };
    tlsSocket.once('error', onTlsErr);
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    tlsSocket.once('secureConnect', onSecureConnect);
  });
  return tlsSocket;
}

function toRequestBodyBuffer(body) {
  if (body == null) return null;
  if (Buffer.isBuffer(body)) return body;
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  return Buffer.from(String(body), 'utf8');
}

function normalizeRequestHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function' && typeof headers.entries === 'function') {
    for (const [k, v] of headers.entries()) {
      if (v !== undefined && v !== null) out[String(k)] = String(v);
    }
    return out;
  }
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2 && entry[1] !== undefined && entry[1] !== null) {
        out[String(entry[0])] = String(entry[1]);
      }
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

function decorateProxyHeaders(rawHeaders) {
  const headers = { ...(rawHeaders || {}) };
  const getVal = (name) => {
    const key = String(name || '').toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(headers, key)) return null;
    const v = headers[key];
    if (v === undefined) return null;
    return Array.isArray(v) ? v.join(', ') : String(v);
  };
  Object.defineProperties(headers, {
    get: { value: getVal, enumerable: false, configurable: true },
    has: { value: (name) => getVal(name) !== null, enumerable: false, configurable: true },
    getSetCookie: {
      value() {
        const v = headers['set-cookie'];
        return Array.isArray(v) ? [...v] : (typeof v === 'string' ? [v] : []);
      },
      enumerable: false,
      configurable: true,
    },
    entries: {
      value: function* () {
        for (const [k, v] of Object.entries(headers)) {
          yield [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')];
        }
      },
      enumerable: false,
      configurable: true,
    },
    keys: {
      value: function* () {
        for (const k of Object.keys(headers)) yield k;
      },
      enumerable: false,
      configurable: true,
    },
    values: {
      value: function* () {
        for (const [, v] of headers.entries()) yield v;
      },
      enumerable: false,
      configurable: true,
    },
    forEach: {
      value(cb, thisArg) {
        for (const [k, v] of headers.entries()) cb.call(thisArg, v, k, headers);
      },
      enumerable: false,
      configurable: true,
    },
    [Symbol.iterator]: {
      value() { return headers.entries(); },
      enumerable: false,
      configurable: true,
    },
  });
  return headers;
}

function toWebBodyStream(res, socket) {
  const webBody = Readable.toWeb(res);
  Object.defineProperties(webBody, {
    destroyed: {
      get: () => Boolean(res.destroyed || socket?.destroyed),
      enumerable: false,
      configurable: true,
    },
    socket: {
      get: () => res.socket || socket,
      enumerable: false,
      configurable: true,
    },
  });
  return webBody;
}

async function requestThroughProxy(targetUrl, proxyUrl, {
  method = 'GET',
  headers = {},
  body = undefined,
  redirect = 'follow',
  timeoutMs = 45000,
  signal,
  maxRedirects = 6,
  tlsOptions,
  allowHttp = false,
  bypass,
  direct,
} = {}) {
  const normalizedProxy = normalizeProxyUrl(proxyUrl);
  if (!normalizedProxy) throw new Error('代理地址格式无效');
  const parsedProxy = new URL(normalizedProxy);
  const proxyHost = parsedProxy.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = parsedProxy.port ? Number(parsedProxy.port) : defaultPortForProtocol(parsedProxy.protocol);
  const socks = parsedProxy.protocol === 'socks5:' || parsedProxy.protocol === 'socks5h:';
  let currentUrl = String(targetUrl);
  let reqMethod = String(method || 'GET').toUpperCase();
  const reqHeaders = normalizeRequestHeaders(headers);
  for (const key of Object.keys(reqHeaders)) {
    if (['proxy-authorization', 'proxy-connection'].includes(key.toLowerCase())) delete reqHeaders[key];
  }
  let bodyBuf = ['GET', 'HEAD'].includes(reqMethod) ? null : toRequestBodyBuffer(body);

  const sendProxiedHop = async (parsedTarget, secure) => {
    const targetHost = parsedTarget.hostname.replace(/^\[|\]$/g, '');
    const targetPort = parsedTarget.port ? Number(parsedTarget.port) : secure ? 443 : 80;
    const forward = !secure && !socks;
    const socket = forward
      ? null
      : await openProxiedTcpOrTlsSocket(normalizedProxy, { targetHost, targetPort, secure, timeoutMs, signal, tlsOptions });

    const transport = secure || (forward && parsedProxy.protocol === 'https:') ? https : http;
    const agent = new transport.Agent({ keepAlive: false });
    if (socket) agent.createConnection = () => socket;
    let req;
    let headerTimer;
    let resRef = null;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(headerTimer);
      signal?.removeEventListener('abort', onAbort);
      try { agent.destroy(); } catch {}
      socket?.destroy();
    };
    const onAbort = () => {
      const err = signal.reason || new Error('请求超时');
      if (resRef && !resRef.destroyed) {
        try { resRef.destroy(err); } catch {}
      }
      try { req?.destroy(err); } catch {}
      cleanup();
    };
    const outHeaders = { ...reqHeaders };
    const hasHeader = (name) => Object.keys(outHeaders).some((k) => k.toLowerCase() === name);
    if (forward) {
      if (!hasHeader('host')) outHeaders.Host = parsedTarget.host;
      if (parsedProxy.username || parsedProxy.password) {
        const creds = `${safeDecodeUriComponent(parsedProxy.username)}:${safeDecodeUriComponent(parsedProxy.password)}`;
        outHeaders['Proxy-Authorization'] = `Basic ${Buffer.from(creds, 'utf8').toString('base64')}`;
      }
    }
    if (!hasHeader('user-agent')) outHeaders['User-Agent'] = 'agy-colab-panel';
    if (!hasHeader('connection')) outHeaders.Connection = 'close';
    if (bodyBuf !== null && !hasHeader('content-length') && !hasHeader('transfer-encoding')) {
      outHeaders['Content-Length'] = String(bodyBuf.length);
    }
    const reqPath = parsedTarget.pathname + parsedTarget.search;
    const res = await new Promise((resolve, reject) => {
      let settled = false;
      req = transport.request({
        hostname: forward ? proxyHost : targetHost,
        port: forward ? proxyPort : targetPort,
        path: forward ? parsedTarget.origin + reqPath : reqPath,
        method: reqMethod,
        headers: outHeaders,
        agent,
        ...(forward && transport === https ? { servername: tlsServernameOption(proxyHost).servername || '', ca: tlsOptions?.ca } : {}),
      });
      req.on('error', (err) => {
        cleanup();
        if (!settled) { settled = true; reject(err); }
      });
      req.once('response', (response) => {
        clearTimeout(headerTimer);
        resRef = response;
        response.once('error', cleanup);
        if (!settled) { settled = true; resolve(response); }
      });
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      headerTimer = setTimeout(() => req.destroy(new Error('请求超时')), timeoutMs);
      req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
      if (bodyBuf && bodyBuf.length) req.write(bodyBuf);
      req.end();
    }).catch((error) => {
      cleanup();
      throw error;
    });
    const status = res.statusCode || 0;
    if (forward && status === 407) {
      res.resume();
      cleanup();
      const err = new Error('代理认证失败 (HTTP 407)');
      err.statusCode = 407;
      throw err;
    }
    const responseSocket = res.socket || socket;
    res.once('end', cleanup);
    res.once('close', cleanup);
    const respHeaders = decorateProxyHeaders(res.headers);
    const bodyStream = toWebBodyStream(res, responseSocket);
    let consumed = false;
    const readAllBuffer = async () => {
      consumed = true;
      const chunks = [];
      for await (const chunk of bodyStream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    };
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: res.statusMessage || '',
      url: currentUrl,
      headers: respHeaders,
      body: bodyStream,
      get bodyUsed() {
        return consumed || bodyStream.locked;
      },
      async arrayBuffer() {
        const buf = await readAllBuffer();
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
      async text() {
        return (await readAllBuffer()).toString('utf8');
      },
      async json() {
        return JSON.parse(await this.text());
      },
    };
  };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (signal?.aborted) throw (signal.reason || new Error('已取消'));
    const parsedTarget = URL.parse(currentUrl);
    const secure = parsedTarget?.protocol === 'https:';
    if (!secure && !(allowHttp && parsedTarget?.protocol === 'http:')) {
      const err = new Error('仅支持 HTTPS 地址');
      err.noFallback = true;
      throw err;
    }
    let response;
    if (hop > 0 && direct && shouldBypassProxy(parsedTarget, bypass)) {
      try {
        response = await direct(currentUrl, {
          method: reqMethod, headers: reqHeaders, body: bodyBuf, redirect: 'manual', timeoutMs, signal,
        });
      } catch {
        signal?.throwIfAborted();
        const err = new Error('直连重定向请求失败');
        err.noFallback = true;
        throw err;
      }
    } else {
      response = await sendProxiedHop(parsedTarget, secure);
    }
    const { status } = response;
    const location = response.headers?.get?.('location') || response.headers?.location;
    if ([301, 302, 303, 307, 308].includes(status) && location && redirect !== 'manual') {
      await Promise.resolve(response.body?.cancel?.()).catch(() => {});
      if (redirect === 'error') {
        const err = new Error('不允许重定向');
        err.noFallback = true;
        throw err;
      }
      const nextUrl = URL.parse(location, currentUrl);
      if (!nextUrl || !['http:', 'https:'].includes(nextUrl.protocol) || (secure && nextUrl.protocol === 'http:')) {
        const err = new Error(secure ? '仅支持 HTTPS 地址' : '重定向地址无效');
        err.noFallback = true;
        throw err;
      }
      if (nextUrl.origin !== parsedTarget.origin) {
        for (const k of Object.keys(reqHeaders)) {
          if (CROSS_ORIGIN_STRIP_HEADERS.has(k.toLowerCase())) {
            delete reqHeaders[k];
          }
        }
      }
      if ((status === 303 && reqMethod !== 'GET' && reqMethod !== 'HEAD') || ([301, 302].includes(status) && reqMethod === 'POST')) {
        reqMethod = 'GET';
        bodyBuf = null;
        for (const k of Object.keys(reqHeaders)) {
          if (['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location'].includes(k.toLowerCase())) {
            delete reqHeaders[k];
          }
        }
      }
      currentUrl = nextUrl.toString();
      continue;
    }
    return response;
  }
  const err = new Error('重定向次数过多');
  err.noFallback = true;
  throw err;
}

export async function httpsRequestThroughProxy(targetUrl, proxyUrl, options = {}) {
  return requestThroughProxy(targetUrl, proxyUrl, { ...options, allowHttp: false });
}

export function createColabProxyFetcher({
  getConfig = () => ({}),
  home = homedir(),
  env = process.env,
  fallback = fetch,
  tlsOptions,
  readSystemProxies: systemProxyReader,
} = {}) {
  return async (url, options = {}) => {
    const rawUrl = String(url);
    const protocol = /^http:/i.test(rawUrl) ? 'http:' : 'https:';
    const resolved = resolveEffectiveColabProxy({ config: getConfig(), home, env, protocol });
    const bypass = resolved.bypass;
    if (!/^https?:/i.test(rawUrl) || shouldBypassProxy(rawUrl, bypass)) {
      return fallback(url, options);
    }
    const { signal } = options;
    signal?.throwIfAborted();
    let proxyUrls = resolved.proxyUrl ? [resolved.proxyUrl] : [];
    if (!resolved.proxyUrl && resolved.source === 'system_fallback') {
      const pending = cachedSystemProxyUrls(systemProxyReader);
      if (!signal) {
        proxyUrls = await pending;
      } else {
        const cancelled = Promise.withResolvers();
        const onAbort = () => cancelled.reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        try { proxyUrls = await Promise.race([pending, cancelled.promise]); }
        finally { signal.removeEventListener('abort', onAbort); }
      }
    }
    let proxyError;
    for (const proxyUrl of proxyUrls) {
      try {
        return await requestThroughProxy(rawUrl, proxyUrl, {
          method: options.method || 'GET',
          headers: options.headers,
          body: options.body,
          redirect: options.redirect || 'follow',
          timeoutMs: options.timeoutMs || 45000,
          signal,
          tlsOptions,
          allowHttp: true,
          bypass,
          direct: fallback,
        });
      } catch (proxyErr) {
        signal?.throwIfAborted();
        if (proxyErr?.noFallback) throw proxyErr;
        proxyError = proxyErr;
      }
    }
    try {
      return await fallback(url, options);
    } catch (error) {
      throw proxyError || error;
    }
  };
}

// ==================== 零依赖 RFC 6455 WebSocket 代理隧道 ====================

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeClientWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  const maskKey = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
    maskKey.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    maskKey.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    maskKey.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i] ^ maskKey[i & 3];
  return Buffer.concat([header, masked]);
}

async function openWebSocketThroughProxy(wsUrl, proxyUrl, { headers = {}, timeoutMs = 5000, signal, tlsOptions } = {}) {
  const parsed = new URL(wsUrl);
  const secure = parsed.protocol === 'wss:';
  if (!secure && parsed.protocol !== 'ws:') {
    throw new Error('仅支持 ws:// 或 wss:// 地址');
  }
  const targetHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const targetPort = parsed.port ? Number(parsed.port) : (secure ? 443 : 80);
  const socket = await openProxiedTcpOrTlsSocket(proxyUrl, {
    targetHost,
    targetPort,
    secure,
    timeoutMs,
    signal,
    tlsOptions,
  });

  const wsKey = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto.createHash('sha1').update(wsKey + WS_MAGIC_GUID).digest('base64');
  const reqPath = (parsed.pathname || '/') + (parsed.search || '');
  const extraHeaders = normalizeRequestHeaders(headers);
  const lines = [
    `GET ${reqPath} HTTP/1.1`,
    `Host: ${parsed.host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${wsKey}`,
    'Sec-WebSocket-Version: 13',
  ];
  for (const [k, v] of Object.entries(extraHeaders)) {
    const lower = k.toLowerCase();
    if (['host', 'upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version'].includes(lower)) continue;
    lines.push(`${k}: ${v}`);
  }

  let handshakeRemainder = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onErr);
      socket.off('close', onClose);
      if (err) { try { socket.destroy(); } catch {} reject(err); }
      else resolve();
    };
    const timer = setTimeout(() => done(new Error('ws_handshake_timeout')), timeoutMs);
    const onErr = (err) => done(err);
    const onClose = () => done(new Error('ws_handshake_closed'));
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) {
        if (buf.length > 16384) done(new Error('ws_handshake_too_large'));
        return;
      }
      const head = buf.subarray(0, idx).toString('latin1');
      handshakeRemainder = buf.subarray(idx + 4);
      const headLines = head.split('\r\n');
      const statusMatch = (headLines[0] || '').match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const code = statusMatch ? Number(statusMatch[1]) : 0;
      if (code !== 101) {
        done(new Error(`ws_upgrade_http_${code || 'invalid'}`));
        return;
      }
      let acceptVal = '';
      for (const line of headLines.slice(1)) {
        const sep = line.indexOf(':');
        if (sep === -1) continue;
        if (line.slice(0, sep).trim().toLowerCase() === 'sec-websocket-accept') {
          acceptVal = line.slice(sep + 1).trim();
        }
      }
      if (acceptVal !== expectedAccept) {
        done(new Error('ws_accept_mismatch'));
        return;
      }
      done(null);
    };
    socket.on('data', onData);
    socket.once('error', onErr);
    socket.once('close', onClose);
    socket.write(lines.join('\r\n') + '\r\n\r\n');
  });

  const listeners = { message: new Set(), error: new Set(), close: new Set() };
  let closed = false;
  let recvBuf = Buffer.alloc(0);
  let fragChunks = [];

  const emit = (type, payload) => {
    for (const fn of [...listeners[type]]) {
      try { fn(payload); } catch {}
    }
  };

  const closeSocket = () => {
    if (closed) return;
    closed = true;
    try { socket.write(encodeClientWsFrame(0x8, Buffer.alloc(0))); } catch {}
    try { socket.end(); } catch {}
    try { socket.destroy(); } catch {}
  };

  const drainFrames = () => {
    while (recvBuf.length >= 2) {
      const b0 = recvBuf[0];
      const b1 = recvBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (recvBuf.length < 4) return;
        payloadLen = recvBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (recvBuf.length < 10) return;
        const bigLen = recvBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(16 * 1024 * 1024)) {
          emit('error', new Error('ws_frame_too_large'));
          closeSocket();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (recvBuf.length < offset + maskLen + payloadLen) return;

      let payload = recvBuf.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const key = recvBuf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ key[i & 3];
        payload = unmasked;
      }
      recvBuf = recvBuf.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        closed = true;
        try { socket.destroy(); } catch {}
        emit('close', {});
        return;
      }
      if (opcode === 0x9) {
        try { socket.write(encodeClientWsFrame(0xA, payload)); } catch {}
        continue;
      }
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragChunks.push(Buffer.from(payload));
        if (fin) {
          const text = Buffer.concat(fragChunks).toString('utf8');
          fragChunks = [];
          emit('message', { data: text });
        }
      }
    }
  };

  socket.on('data', (chunk) => {
    recvBuf = Buffer.concat([recvBuf, chunk]);
    drainFrames();
  });
  socket.on('error', (err) => emit('error', err));
  socket.on('close', () => {
    if (!closed) closed = true;
    emit('close', {});
  });

  if (handshakeRemainder.length) {
    recvBuf = Buffer.concat([recvBuf, handshakeRemainder]);
    queueMicrotask(drainFrames);
  }

  return {
    send(text) {
      if (closed || socket.destroyed) throw new Error('ws_closed');
      socket.write(encodeClientWsFrame(0x1, Buffer.from(String(text), 'utf8')));
    },
    close: closeSocket,
    addEventListener(type, fn) {
      if (type === 'open') {
        queueMicrotask(() => { if (!closed) fn({}); });
        return;
      }
      listeners[type]?.add(fn);
    },
  };
}

export async function openColabWebSocket(wsUrl, {
  headers = {},
  timeoutMs = 5000,
  getConfig = () => ({}),
  home = homedir(),
  env = process.env,
  readSystemProxies: systemProxyReader,
} = {}) {
  const rawUrl = String(wsUrl);
  const protocol = /^ws:/i.test(rawUrl) ? 'http:' : 'https:';
  const resolved = resolveEffectiveColabProxy({ config: getConfig(), home, env, protocol });

  if (!shouldBypassProxy(rawUrl, resolved.bypass)) {
    let proxyUrls = resolved.proxyUrl ? [resolved.proxyUrl] : [];
    if (!resolved.proxyUrl && resolved.source === 'system_fallback') {
      try {
        proxyUrls = await cachedSystemProxyUrls(systemProxyReader);
      } catch {
        proxyUrls = [];
      }
    }
    for (const proxyUrl of proxyUrls) {
      try {
        return await openWebSocketThroughProxy(rawUrl, proxyUrl, { headers, timeoutMs });
      } catch {
        // 回退尝试下一个代理或直连
      }
    }
  }

  if (typeof WebSocket !== 'function') {
    throw new Error('ws_unsupported');
  }
  return new WebSocket(rawUrl, { headers });
}
