import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

const PROTOCOL = '2025-03-26';
const SECURITY = 'BRIDGE_SECURITY_OR_HANDSHAKE_ERROR';
const MAX_DESCRIPTOR_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 1_048_576;
const descriptorCredentials = new WeakMap();
const RETRY_STATUSES = new Set([401, 403, 404]);
const DIAGNOSTICS = {
  MIKIRHINO_NOT_INSTALLED: {
    en: ['MikiRhino installation was not detected.', 'In Rhino PackageManager, install miki-rhino, or visit https://github.com/mikidaren/MikiRhino/releases, then restart Rhino.'],
    'zh-CN': ['未检测到 MikiRhino 安装。', '在 Rhino PackageManager 中安装 miki-rhino，或前往 https://github.com/mikidaren/MikiRhino/releases 安装，然后重启 Rhino。'],
  },
  RHINO_NOT_RUNNING_OR_NO_DOCUMENT: {
    en: ['Rhino is not running, the bridge descriptor is stale, or no document is open.', 'Start Rhino 8.20+ or Rhino 9 with MikiRhino enabled and open a .3dm document.'],
    'zh-CN': ['Rhino 未运行、桥接发现文件已过期，或当前没有打开的文档。', '启动已启用 MikiRhino 的 Rhino 8.20+ 或 Rhino 9，并打开一个 .3dm 文档。'],
  },
  BRIDGE_NOT_STARTED: {
    en: ['MikiRhino configuration exists, but no active bridge descriptor was found.', 'Run MikiRhinoMcpStart in Rhino, or enable Auto-start MCP bridge in the MikiRhino panel settings.'],
    'zh-CN': ['已检测到 MikiRhino 配置，但未发现活动的 MCP 桥接。', '在 Rhino 中运行 MikiRhinoMcpStart，或在 MikiRhino 面板设置中开启“自动启动 MCP 桥接”。'],
  },
  [SECURITY]: {
    en: ['The MikiRhino bridge failed its security checks or MCP handshake.', 'Stop and restart the MikiRhino MCP bridge in Rhino, then retry the connection.'],
    'zh-CN': ['MikiRhino 桥接未通过安全校验或 MCP 握手。', '在 Rhino 中停止并重新启动 MikiRhino MCP 桥接，然后重新连接。'],
  },
};

function localeOf(locale) { return locale === 'zh-CN' ? 'zh-CN' : 'en'; }

/** Remove credentials before text crosses into logs, an error, a UI or an LLM. */
export function redactBridgeSecrets(text, tokenOrTokens = []) {
  let result = typeof text === 'string' ? text : String(text ?? '');
  const tokens = typeof tokenOrTokens === 'string' ? [tokenOrTokens] : Array.from(tokenOrTokens || []);
  const variants = new Set();
  for (const token of tokens) if (typeof token === 'string' && token) {
    variants.add(token);
    variants.add(JSON.stringify(token).slice(1, -1));
    try { variants.add(encodeURIComponent(token)); } catch { /* A raw token is still redacted. */ }
  }
  for (const token of [...variants].sort((a, b) => b.length - a.length)) result = result.split(token).join('[REDACTED]');
  return result
    .replace(/\bAuthorization\b\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,;}]+)/gi, 'Authorization: [REDACTED]')
    .replace(/\bBearer\s+[^\s"',;\]}]+/gi, 'Bearer [REDACTED]');
}

function safeValue(value, secrets, seen = new WeakSet(), depth = 0) {
  if (typeof value === 'string') return redactBridgeSecrets(value, secrets);
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (value === undefined) return undefined;
  if (typeof value !== 'object') return '[REDACTED]';
  if (depth > 100 || seen.has(value)) return '[TRUNCATED]';
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => safeValue(entry, secrets, seen, depth + 1));
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      const cleanKey = redactBridgeSecrets(key, secrets);
      const cleanValue = /^authorization$/i.test(key) && typeof entry === 'string'
        ? '[REDACTED]' : safeValue(entry, secrets, seen, depth + 1);
      Object.defineProperty(result, cleanKey, { value: cleanValue, enumerable: true, writable: true, configurable: true });
    }
    return result;
  } catch { return '[REDACTED]'; }
  finally { seen.delete(value); }
}

const REASONS = new Set([
  'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR', 'INVALID_SCHEMA', 'INVALID_ENDPOINT', 'STALE_PID',
  'HTTP_STATUS', 'NETWORK_ERROR', 'TIMEOUT', 'RESPONSE_TOO_LARGE', 'INVALID_RESPONSE',
  'INVALID_SESSION', 'RPC_ERROR', 'CANCELLED', 'CALL_OUTCOME_UNCERTAIN', 'SESSION_CHANGED',
  'CLOSED', 'INVALID_ARGUMENTS', 'DISCOVERY_UNAVAILABLE', 'INTERNAL_ERROR',
]);

/** Deliberately never retains an underlying exception, descriptor, request or headers. */
export class MikiBridgeError extends Error {
  constructor(code = SECURITY, options = {}) {
    const actualCode = Object.hasOwn(DIAGNOSTICS, code) ? code : SECURITY;
    const locale = localeOf(options.locale);
    const reason = REASONS.has(options.reason) ? options.reason : 'INTERNAL_ERROR';
    let [message, action] = DIAGNOSTICS[actualCode][locale];
    if (options.requiresUserDecision) {
      message = locale === 'zh-CN'
        ? '桥接会话已切换或断开；工具可能已执行，未自动重试。'
        : 'The bridge session changed or disconnected. The tool may have executed; it was not retried.';
      action = locale === 'zh-CN'
        ? '检查 Rhino 中的当前文档与操作结果，再由用户决定是否重试。'
        : 'Inspect the current Rhino document and operation result, then let the user decide whether to retry.';
    } else if (reason === 'CANCELLED') {
      message = locale === 'zh-CN' ? '已请求取消工具调用。' : 'Tool cancellation was requested.';
    }
    super(message);
    this.name = reason === 'CANCELLED' ? 'AbortError' : 'MikiBridgeError';
    this.code = actualCode;
    this.reason = reason;
    this.locale = locale;
    this.action = action;
    if (Number.isInteger(options.httpStatus)) this.httpStatus = options.httpStatus;
    if (typeof options.requiresUserDecision === 'boolean') this.requiresUserDecision = options.requiresUserDecision;
    if (typeof options.reconnected === 'boolean') this.reconnected = options.reconnected;
    if (Number.isInteger(options.rpcCode)) {
      this.rpcCode = options.rpcCode;
      this.rpcMessage = redactBridgeSecrets(options.rpcMessage || '', options.secrets);
      if (Object.hasOwn(options, 'rpcData')) this.rpcData = safeValue(options.rpcData, options.secrets);
    }
  }

  toJSON() {
    const result = { name: this.name, code: this.code, reason: this.reason, message: this.message, action: this.action, locale: this.locale };
    for (const key of ['httpStatus', 'requiresUserDecision', 'reconnected', 'rpcCode', 'rpcMessage', 'rpcData']) {
      if (Object.hasOwn(this, key)) result[key] = this[key];
    }
    return result;
  }
}

function errorFor(options, reason, extra = {}, code = SECURITY) {
  return new MikiBridgeError(code, { locale: options.locale, reason, ...extra });
}

// A fixed script and literal environment value keep descriptor paths out of PowerShell code.
// Check every component's native attributes: lstat alone does not identify every reparse tag.
const WINDOWS_ACL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $target = $env:MIKI_BRIDGE_ACL_PATH
  $component = [System.IO.Path]::GetFullPath($target)
  while (-not [string]::IsNullOrEmpty($component)) {
    $attributes = [System.IO.File]::GetAttributes($component)
    if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { exit 2 }
    $parent = [System.IO.Directory]::GetParent($component)
    if ($null -eq $parent) { break }
    $component = $parent.FullName
  }
  $acl = Get-Acl -LiteralPath $target
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier])
  if (-not $acl.AreAccessRulesProtected -or $owner.Value -ne $identity.Value) { exit 3 }
  $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
  $currentUserCanRead = $false
  if ($rules.Count -eq 0) { exit 4 }
  foreach ($rule in $rules) {
    if ($rule.IsInherited -or $rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { exit 5 }
    $sid = $rule.IdentityReference.Value
    if ($sid -ne $identity.Value -and $sid -ne 'S-1-5-18') { exit 6 }
    if ($sid -eq $identity.Value -and (($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0)) {
      $currentUserCanRead = $true
    }
  }
  if (-not $currentUserCanRead) { exit 7 }
  Write-Output 'PRIVATE'
  exit 0
} catch { exit 8 }
`;

function privateWindowsFile(filename) {
  try {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // PowerShell 7's inherited module path can break Windows PowerShell cmdlet autoloading
    // when Node is the intermediate process. Let the child construct its own native paths.
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'));
    const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_SCRIPT], {
      encoding: 'utf8', timeout: 5_000, maxBuffer: 1_024, windowsHide: true,
      env: { ...environment, MIKI_BRIDGE_ACL_PATH: filename },
    });
    return !result.error && result.status === 0 && result.stdout.trim() === 'PRIVATE';
  } catch { return false; }
}

function discoveryPath(options) {
  if (options.discoveryPath !== undefined) {
    if (typeof options.discoveryPath !== 'string' || !options.discoveryPath || /[\u0000-\u001f\u007f]/u.test(options.discoveryPath)) {
      throw errorFor(options, 'DISCOVERY_UNAVAILABLE');
    }
    return path.resolve(options.discoveryPath);
  }
  if ((options.platform || process.platform) === 'win32') {
    const appData = options.appData ?? process.env.APPDATA;
    if (typeof appData !== 'string' || !appData) throw errorFor(options, 'DISCOVERY_UNAVAILABLE', {}, 'MIKIRHINO_NOT_INSTALLED');
    return path.resolve(appData, 'MikiRhino', 'mcp-bridge.json');
  }
  return path.resolve(options.homeDir || os.homedir(), '.config', 'miki-rhino', 'mcp-bridge.json');
}

function missingDescriptor(filename, options) {
  let installed = false;
  try { installed = fs.statSync(path.dirname(filename)).isDirectory(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  }
  return errorFor(options, 'DISCOVERY_UNAVAILABLE', {}, installed ? 'BRIDGE_NOT_STARTED' : 'MIKIRHINO_NOT_INSTALLED');
}

function inspectPath(filename, options) {
  const root = path.parse(filename).root;
  const components = filename.slice(root.length).split(path.sep).filter(Boolean);
  let component = root;
  let stat;
  for (let index = -1; index < components.length; index++) {
    if (index >= 0) component = path.join(component, components[index]);
    try { stat = fs.lstatSync(component); }
    catch (error) {
      if (error.code === 'ENOENT') throw missingDescriptor(filename, options);
      throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
    }
    if (stat.isSymbolicLink()) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
    if (index < components.length - 1 && !stat.isDirectory()) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  }
  if (!stat.isFile()) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  return stat;
}

function assertPermissions(stat, filename, options) {
  if ((options.platform || process.platform) === 'win32') {
    let safe = false;
    try { safe = (options.aclChecker || privateWindowsFile)(filename, stat) === true; }
    catch { /* Permission uncertainty is a security failure. */ }
    if (!safe) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  } else if (typeof process.getuid !== 'function' || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  }
}

function topLevelKeys(raw) {
  const keys = [];
  let depth = 0;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === '"') {
      const start = index++;
      while (index < raw.length) {
        if (raw[index] === '\\') index += 2;
        else if (raw[index] === '"') break;
        else index++;
      }
      if (depth === 1) {
        let next = index + 1;
        while (/\s/u.test(raw[next] || '') && next < raw.length) next++;
        if (raw[next] === ':') keys.push(JSON.parse(raw.slice(start, index + 1)));
      }
    } else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') depth--;
  }
  return keys;
}

function parseEndpoint(value, options) {
  if (typeof value !== 'string') throw errorFor(options, 'INVALID_ENDPOINT');
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/mcp$/u.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65_535) throw errorFor(options, 'INVALID_ENDPOINT');
  return {
    hostname: match[1] === '[::1]' ? '::1' : '127.0.0.1',
    host: `${match[1]}:${match[2]}`, port: Number(match[2]), path: '/mcp',
  };
}

function validTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/u.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second] = match.map((item, index) => index > 0 && index < 7 ? Number(item) : item);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && hour <= 23 && minute <= 59 && second <= 59
    && (match[7] === 'Z' || (Number(match[9]) <= 23 && Number(match[10]) <= 59));
}

const SCHEMA_KEYS = ['schemaVersion', 'product', 'version', 'pid', 'rhinoVersion', 'endpointUrl', 'authScheme', 'token', 'activeDocumentName', 'activeDocumentSerial', 'capabilities', 'updatedAtUtc'];

/** Discover a native descriptor. Credentials are held in a module-private WeakMap. */
export function discoverMikiRhinoBridge(options = {}) {
  let descriptor;
  try {
    const filename = discoveryPath(options);
    const before = inspectPath(filename, options);
    if (before.size > MAX_DESCRIPTOR_BYTES) throw errorFor(options, 'INVALID_SCHEMA');
    assertPermissions(before, filename, options);
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let raw;
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
      if (opened.size > MAX_DESCRIPTOR_BYTES) throw errorFor(options, 'INVALID_SCHEMA');
      if ((options.platform || process.platform) !== 'win32') assertPermissions(opened, filename, options);
      const buffer = Buffer.alloc(MAX_DESCRIPTOR_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = fs.readSync(fd, buffer, length, buffer.length - length, null);
        if (!read) break;
        length += read;
      }
      if (length > MAX_DESCRIPTOR_BYTES) throw errorFor(options, 'INVALID_SCHEMA');
      try { raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)); }
      catch { throw errorFor(options, 'INVALID_SCHEMA'); }
    } finally { fs.closeSync(fd); }
    const after = inspectPath(filename, options);
    if (after.dev !== before.dev || after.ino !== before.ino) throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
    try { descriptor = JSON.parse(raw); }
    catch { throw errorFor(options, 'INVALID_SCHEMA'); }
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) throw errorFor(options, 'INVALID_SCHEMA');
    const keys = topLevelKeys(raw);
    if (keys.length !== SCHEMA_KEYS.length || new Set(keys).size !== keys.length || keys.some((key) => !SCHEMA_KEYS.includes(key))) {
      throw errorFor(options, 'INVALID_SCHEMA');
    }
    const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
    if (descriptor.schemaVersion !== 1 || descriptor.product !== 'MikiRhino' || descriptor.authScheme !== 'Bearer'
      || !nonempty(descriptor.version) || !nonempty(descriptor.rhinoVersion)
      || !Number.isSafeInteger(descriptor.pid) || descriptor.pid <= 0
      || typeof descriptor.token !== 'string' || descriptor.token.length < 32 || /[\s\u0000-\u001f\u007f-\u009f]/u.test(descriptor.token)
      || typeof descriptor.activeDocumentName !== 'string'
      || !Number.isSafeInteger(descriptor.activeDocumentSerial) || descriptor.activeDocumentSerial < 0
      || !Array.isArray(descriptor.capabilities) || descriptor.capabilities.some((entry) => typeof entry !== 'string')
      || !validTimestamp(descriptor.updatedAtUtc)) throw errorFor(options, 'INVALID_SCHEMA');
    const endpoint = parseEndpoint(descriptor.endpointUrl, options);
    let alive;
    try { alive = (options.pidChecker || ((pid) => process.kill(pid, 0)))(descriptor.pid) !== false; }
    catch (error) {
      if (error.code === 'EPERM') alive = true;
      else if (error.code === 'ESRCH') alive = false;
      else throw errorFor(options, 'DISCOVERY_UNAVAILABLE');
    }
    if (!alive) throw errorFor(options, 'STALE_PID', {}, 'RHINO_NOT_RUNNING_OR_NO_DOCUMENT');
    const { token, ...metadata } = descriptor;
    const safeMetadata = safeValue(metadata, [token]);
    Object.freeze(safeMetadata.capabilities);
    Object.freeze(safeMetadata);
    descriptorCredentials.set(safeMetadata, { token, endpoint });
    return safeMetadata;
  } catch (error) {
    if (error instanceof MikiBridgeError) throw error;
    throw errorFor(options, 'BRIDGE_PERMISSION_OR_HANDSHAKE_ERROR');
  }
}

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function sessionHeader(value) { return typeof value === 'string' && /^[\x21-\x7e]{1,512}$/u.test(value); }

/** Native, direct-loopback MCP client. No ambient proxies, cookies, redirect or fetch layer. */
export class MikiRhinoBridgeClient {
  #options;
  #tokens = new Set();
  #state = null;
  #generation = 0;
  #nextRequestId = 0;
  #initializing = null;
  #recovering = null;
  #closing = null;
  #closed = false;
  #activeRequests = new Set();
  #cancellations = new Set();

  constructor(options = {}) {
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw errorFor(options, 'INVALID_ARGUMENTS');
    this.#options = { ...options, locale: localeOf(options.locale), timeoutMs };
  }

  get status() {
    if (!this.#state) return null;
    return Object.freeze(this.redact({ ...this.#state.descriptor, connected: this.#state.ready && !this.#closed, generation: this.#state.generation }));
  }

  redact(value) { return safeValue(value, this.#tokens); }

  #error(reason, extra = {}) { return errorFor(this.#options, reason, { ...extra, secrets: this.#tokens }); }

  initialize() {
    if (this.#closed) return Promise.reject(this.#error('CLOSED'));
    if (this.#recovering) return this.#recovering;
    if (this.#state?.ready) return Promise.resolve(this.redact(this.#state.result));
    if (!this.#initializing) {
      this.#initializing = this.#initializeWithRetry().finally(() => { this.#initializing = null; });
    }
    return this.#initializing;
  }

  async #initializeWithRetry() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await this.#establish(); }
      catch (error) {
        if (attempt || this.#closed || !RETRY_STATUSES.has(error.httpStatus)) throw error;
        await this.#retire(this.#state);
      }
    }
  }

  async #establish() {
    if (this.#closed) throw this.#error('CLOSED');
    const descriptor = discoverMikiRhinoBridge(this.#options);
    const { token, endpoint } = descriptorCredentials.get(descriptor);
    this.#tokens.add(token);
    const state = { descriptor, token, endpoint, generation: ++this.#generation, sessionId: null, ready: false, retired: false, result: null };
    this.#state = state;
    if (descriptor.activeDocumentSerial === 0) {
      throw errorFor(this.#options, 'DISCOVERY_UNAVAILABLE', {}, 'RHINO_NOT_RUNNING_OR_NO_DOCUMENT');
    }
    const id = ++this.#nextRequestId;
    try {
      const response = await this.#request(state, {
        jsonrpc: '2.0', id, method: 'initialize',
        params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'magpie-rhino', version: '1.0.0' } },
      });
      if (!sessionHeader(response.sessionId)) throw this.#error('INVALID_SESSION');
      state.sessionId = response.sessionId;
      const result = response.result;
      if (!isObject(result) || result.protocolVersion !== PROTOCOL || !isObject(result.serverInfo) || result.serverInfo.name !== 'miki-rhino') {
        throw this.#error('INVALID_RESPONSE');
      }
      if (this.#closed) throw this.#error('CLOSED');
      await this.#request(state, { jsonrpc: '2.0', method: 'notifications/initialized' }, { notification: true });
      if (this.#closed) throw this.#error('CLOSED');
      state.ready = true;
      state.result = this.redact(result);
      return this.redact(state.result);
    } catch (error) {
      await this.#retire(state);
      throw error instanceof MikiBridgeError ? error : this.#error('NETWORK_ERROR');
    }
  }

  async listTools(params = {}) {
    if (!isObject(params)) throw this.#error('INVALID_ARGUMENTS');
    await this.initialize();
    if (this.#closed) throw this.#error('CLOSED');
    if (this.#recovering) await this.#recovering;
    let state = this.#state;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.#request(state, { jsonrpc: '2.0', id: ++this.#nextRequestId, method: 'tools/list', params });
        if (!isObject(response.result) || !Array.isArray(response.result.tools)
          || (Object.hasOwn(response.result, 'nextCursor') && (typeof response.result.nextCursor !== 'string' || !response.result.nextCursor))) {
          throw this.#error('INVALID_RESPONSE');
        }
        return this.redact(response.result);
      } catch (error) {
        if (attempt || !RETRY_STATUSES.has(error.httpStatus) || this.#closed) throw error;
        await this.#recover(state);
        if (this.#closed) throw this.#error('CLOSED');
        state = this.#state;
      }
    }
  }

  async callTool(name, args = {}, { signal } = {}) {
    if (typeof name !== 'string' || !name.trim() || !isObject(args)) throw this.#error('INVALID_ARGUMENTS');
    if (signal !== undefined && (typeof signal?.addEventListener !== 'function' || typeof signal?.removeEventListener !== 'function' || typeof signal?.aborted !== 'boolean')) {
      throw this.#error('INVALID_ARGUMENTS');
    }
    if (signal?.aborted) throw this.#error('CANCELLED', { requiresUserDecision: false });
    const expectedGeneration = this.#state?.generation;
    const duringRecovery = Boolean(this.#recovering);
    await this.initialize();
    if (this.#closed) throw this.#error('CLOSED');
    const state = this.#state;
    // A call admitted for one document cannot move into a different generation while waiting.
    if (duringRecovery || this.#recovering || !state.ready || state.retired || (expectedGeneration !== undefined && expectedGeneration !== state.generation)) {
      throw this.#error('SESSION_CHANGED', { requiresUserDecision: true, reconnected: state.ready });
    }
    const requestId = ++this.#nextRequestId;
    try {
      const response = await this.#request(state, { jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name, arguments: args } }, {
        signal,
        onCancel: () => {
          const task = this.#request(state, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason: 'Cancelled by client' } }, { notification: true, timeoutMs: Math.min(this.#options.timeoutMs, 2_000) }).catch(() => {});
          this.#cancellations.add(task);
          task.finally(() => this.#cancellations.delete(task));
        },
      });
      return this.redact(response.result);
    } catch (error) {
      if (error.reason === 'CANCELLED' || error.reason === 'RPC_ERROR' || error.reason === 'INVALID_ARGUMENTS' || error.reason === 'CLOSED') throw error;
      let reconnected = false;
      try { await this.#recover(state); reconnected = Boolean(this.#state?.ready); }
      catch { /* Report the uncertain write, never substitute a retry or a raw recovery error. */ }
      throw this.#error('CALL_OUTCOME_UNCERTAIN', { requiresUserDecision: true, reconnected, httpStatus: error.httpStatus });
    }
  }

  #recover(failedState) {
    if (this.#closed) return Promise.reject(this.#error('CLOSED'));
    if (this.#recovering) return this.#recovering;
    if (this.#state?.ready && this.#state.generation !== failedState.generation) return Promise.resolve(this.redact(this.#state.result));
    if (this.#state) this.#state.ready = false;
    this.#recovering = (async () => {
      await this.#retire(failedState);
      return this.#establish();
    })().finally(() => { this.#recovering = null; });
    return this.#recovering;
  }

  async #retire(state) {
    if (!state || state.retired) return;
    state.retired = true;
    state.ready = false;
    if (!state.sessionId) return;
    try { await this.#request(state, null, { method: 'DELETE', notification: true, timeoutMs: Math.min(this.#options.timeoutMs, 2_000) }); }
    catch { /* Closing an expired or disconnected session is best effort. */ }
  }

  close() {
    if (!this.#closing) {
      this.#closed = true;
      this.#closing = (async () => {
        for (const request of [...this.#activeRequests]) if (!request.cleanup) request.stop();
        await Promise.allSettled([this.#initializing, this.#recovering, ...this.#cancellations].filter(Boolean));
        await this.#retire(this.#state);
      })();
    }
    return this.#closing;
  }

  #request(state, payload, options = {}) {
    const cleanup = options.method === 'DELETE' || payload?.method === 'notifications/cancelled';
    if (this.#closed && !cleanup) return Promise.reject(this.#error('CLOSED'));
    if (payload?.method === 'tools/call' && (!state.ready || state.retired || this.#recovering)) {
      return Promise.reject(this.#error('SESSION_CHANGED', { requiresUserDecision: true, reconnected: Boolean(this.#state?.ready) }));
    }
    if (options.signal?.aborted) return Promise.reject(this.#error('CANCELLED', { requiresUserDecision: false }));
    let body;
    try { body = payload === null ? undefined : JSON.stringify(payload); }
    catch { return Promise.reject(this.#error('INVALID_ARGUMENTS')); }
    const method = options.method || 'POST';
    const headers = {
      Authorization: `Bearer ${state.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL,
      Host: state.endpoint.host,
    };
    const initialize = payload?.method === 'initialize';
    if (state.sessionId && !initialize) headers['Mcp-Session-Id'] = state.sessionId;
    if (body !== undefined) headers['Content-Length'] = Buffer.byteLength(body);
    return new Promise((resolve, reject) => {
      let settled = false;
      let request;
      let response;
      let timer;
      const entry = { cleanup, stop: () => finish(this.#error('CLOSED')) };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        this.#activeRequests.delete(entry);
        if (error) reject(error); else resolve(value);
        response?.destroy();
        request?.destroy();
      };
      const abort = () => {
        if (settled) return;
        options.onCancel?.();
        finish(this.#error('CANCELLED', { requiresUserDecision: false }));
      };
      const parseMessage = (message, sessionId, ignoreOtherIds = false) => {
        if (!isObject(message) || message.jsonrpc !== '2.0') throw this.#error('INVALID_RESPONSE');
        if (ignoreOtherIds && message.id !== payload.id) return false;
        if (message.id !== payload.id || Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) throw this.#error('INVALID_RESPONSE');
        if (Object.hasOwn(message, 'error')) {
          if (!isObject(message.error) || !Number.isInteger(message.error.code) || typeof message.error.message !== 'string') throw this.#error('INVALID_RESPONSE');
          const extra = { rpcCode: message.error.code, rpcMessage: message.error.message };
          if (Object.hasOwn(message.error, 'data')) extra.rpcData = message.error.data;
          throw this.#error('RPC_ERROR', extra);
        }
        finish(null, { result: message.result, sessionId });
        return true;
      };
      try {
        request = http.request({
          hostname: state.endpoint.hostname, port: state.endpoint.port, path: state.endpoint.path,
          method, headers, agent: false,
          // Both hostname values are literal IP addresses; DNS and proxy variables are never consulted.
        }, (incoming) => {
          response = incoming;
          response.on('error', () => finish(this.#error('NETWORK_ERROR')));
          response.on('aborted', () => finish(this.#error('NETWORK_ERROR')));
          const status = response.statusCode;
          if (options.notification ? ![200, 202, 204].includes(status) : status !== 200) {
            finish(this.#error('HTTP_STATUS', { httpStatus: status })); return;
          }
          const receivedSession = response.headers['mcp-session-id'];
          if (receivedSession !== undefined && (!sessionHeader(receivedSession) || (!initialize && state.sessionId && receivedSession !== state.sessionId))) {
            finish(this.#error('INVALID_SESSION')); return;
          }
          // A server may allocate a session before its response body fails or the client exits.
          if (initialize && sessionHeader(receivedSession)) state.sessionId = receivedSession;
          if (options.notification) { finish(null, {}); return; }
          const contentLength = response.headers['content-length'];
          if (contentLength !== undefined && (!/^[0-9]+$/u.test(contentLength) || Number(contentLength) > MAX_RESPONSE_BYTES)) {
            finish(this.#error('RESPONSE_TOO_LARGE')); return;
          }
          const contentType = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          if (contentType !== 'application/json' && contentType !== 'text/event-stream') {
            finish(this.#error('INVALID_RESPONSE')); return;
          }
          response.setEncoding('utf8');
          let bytes = 0;
          let pending = '';
          let eventData = [];
          let firstChunk = true;
          const dispatch = () => {
            if (!eventData.length) return;
            const raw = eventData.join('\n'); eventData = [];
            parseMessage(JSON.parse(raw), receivedSession, true);
          };
          const line = (value) => {
            if (value === '') dispatch();
            else if (value === 'data') eventData.push('');
            else if (value.startsWith('data:')) eventData.push(value.slice(5).replace(/^ /u, ''));
          };
          const consume = (final = false) => {
            while (!settled) {
              const index = pending.search(/[\r\n]/u);
              if (index < 0 || (!final && pending[index] === '\r' && index === pending.length - 1)) break;
              const newline = pending[index] === '\r' && pending[index + 1] === '\n' ? 2 : 1;
              const value = pending.slice(0, index); pending = pending.slice(index + newline); line(value);
            }
            if (final && !settled) { if (pending) line(pending); pending = ''; dispatch(); }
          };
          response.on('data', (chunk) => {
            if (settled) return;
            bytes += Buffer.byteLength(chunk);
            if (bytes > MAX_RESPONSE_BYTES) { finish(this.#error('RESPONSE_TOO_LARGE')); return; }
            pending += firstChunk && contentType === 'text/event-stream' ? chunk.replace(/^\uFEFF/u, '') : chunk;
            firstChunk = false;
            if (contentType === 'text/event-stream') {
              try { consume(); }
              catch (error) { finish(error instanceof MikiBridgeError ? error : this.#error('INVALID_RESPONSE')); }
            }
          });
          response.on('end', () => {
            if (settled) return;
            try {
              if (contentType === 'application/json') parseMessage(JSON.parse(pending), receivedSession);
              else consume(true);
              if (!settled) finish(this.#error('INVALID_RESPONSE'));
            } catch (error) { finish(error instanceof MikiBridgeError ? error : this.#error('INVALID_RESPONSE')); }
          });
        });
        this.#activeRequests.add(entry);
        request.on('error', () => finish(this.#error('NETWORK_ERROR')));
        timer = setTimeout(() => finish(this.#error('TIMEOUT')), options.timeoutMs ?? this.#options.timeoutMs);
        options.signal?.addEventListener('abort', abort, { once: true });
        if (options.signal?.aborted) { abort(); return; }
        request.end(body);
      } catch { finish(this.#error('NETWORK_ERROR')); }
    });
  }
}

/** Perform one read-only, fully initialized/paginated diagnostic and close its session. */
export async function diagnoseBridgeStatus(options = {}) {
  const locale = localeOf(options.locale);
  let client;
  try {
    client = new MikiRhinoBridgeClient(options);
    await client.initialize();
    let toolCount = 0;
    let cursor;
    let generation = client.status.generation;
    let restarted = false;
    const cursors = new Set();
    for (let page = 0; page < 256; page++) {
      const result = await client.listTools(cursor ? { cursor } : {});
      if (client.status.generation !== generation) {
        if (restarted) throw errorFor(options, 'SESSION_CHANGED');
        restarted = true; generation = client.status.generation; toolCount = 0; cursor = undefined; cursors.clear();
        continue;
      }
      toolCount += result.tools.length;
      if (toolCount > 100_000) throw errorFor(options, 'RESPONSE_TOO_LARGE');
      if (!result.nextCursor) {
        const status = client.status;
        const messages = {
          en: `MikiRhino is ready. Rhino ${status.rhinoVersion}; document: ${status.activeDocumentName || 'Untitled'}; ${toolCount} tools available.`,
          'zh-CN': `MikiRhino 已就绪。Rhino ${status.rhinoVersion}；当前文档：${status.activeDocumentName || '未命名'}；可用工具：${toolCount} 个。`,
        };
        const actions = { en: 'Connect your MCP client to miki-rhino-mcp.', 'zh-CN': '将 MCP 客户端连接到 miki-rhino-mcp。' };
        return client.redact({ ok: true, code: 'OK', locale, message: messages[locale], action: actions[locale], messages, actions, status, toolCount });
      }
      if (cursors.has(result.nextCursor)) throw errorFor(options, 'INVALID_RESPONSE');
      cursors.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw errorFor(options, 'RESPONSE_TOO_LARGE');
  } catch (error) {
    const safe = error instanceof MikiBridgeError ? error : errorFor(options, 'INTERNAL_ERROR');
    const texts = DIAGNOSTICS[safe.code];
    const result = {
      ok: false, code: safe.code, locale, message: safe.message, action: safe.action,
      messages: { en: texts.en[0], 'zh-CN': texts['zh-CN'][0] },
      actions: { en: texts.en[1], 'zh-CN': texts['zh-CN'][1] },
      status: client?.status || null, toolCount: 0, error: safe.toJSON(),
    };
    return client ? client.redact(result) : result;
  } finally { if (client) await client.close(); }
}
