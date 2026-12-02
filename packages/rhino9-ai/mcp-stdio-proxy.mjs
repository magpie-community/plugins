#!/usr/bin/env node
import {
  MikiRhinoBridgeClient,
  MikiBridgeError,
  diagnoseBridgeStatus,
} from './miki-bridge.mjs';

const MAX_LINE_BYTES = 1_048_576;
const MAX_PENDING_REQUESTS = 64;
const MAX_BUFFERED_OUTPUT_BYTES = 8_388_608;
const SHUTDOWN_TIMEOUT_MS = 2_500;
const USAGE = 'Usage: miki-rhino-mcp [--doctor [--zh|--en] [--json]] [--discovery-path PATH]\n';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function parseArguments(args) {
  const options = { locale: 'en', doctor: false, json: false, help: false };
  let language;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--doctor') options.doctor = true;
    else if (argument === '--json') options.json = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--zh' || argument === '--en') {
      if (language && language !== argument) throw new Error('Invalid arguments');
      language = argument;
      options.locale = argument === '--zh' ? 'zh-CN' : 'en';
    } else if (argument === '--discovery-path') {
      const value = args[++index];
      if (options.discoveryPath !== undefined || !nonempty(value) || value.startsWith('--') || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error('Invalid arguments');
      }
      options.discoveryPath = value;
    } else throw new Error('Invalid arguments');
  }
  if (options.json && !options.doctor) throw new Error('Invalid arguments');
  return options;
}

function readable(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

async function doctor(options) {
  const report = await diagnoseBridgeStatus(options);
  if (options.json) process.stdout.write(`${JSON.stringify(report)}\n`);
  else {
    const chinese = options.locale === 'zh-CN';
    const lines = [readable(report.message)];
    if (report.status) {
      lines.push(`${chinese ? 'Rhino 版本' : 'Rhino version'}: ${readable(report.status.rhinoVersion)}`);
      lines.push(`${chinese ? '当前文档' : 'Active document'}: ${readable(report.status.activeDocumentName) || (chinese ? '未命名' : 'Untitled')}`);
    }
    if (report.ok) lines.push(`${chinese ? '可用工具总数' : 'Available tools'}: ${report.toolCount}`);
    if (report.action) lines.push(`${chinese ? '下一步' : 'Next step'}: ${readable(report.action)}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  process.exitCode = report.ok ? 0 : 1;
}

function serve(options) {
  const client = new MikiRhinoBridgeClient(options);
  const pending = new Map();
  let state = 'new';
  let initializedNotification = false;
  let closing = false;
  let shutdownPromise;
  let fragments = [];
  let lineBytes = 0;
  let discardingLine = false;

  // Never stringify an exception or a raw input line. The client's redactor also
  // remembers prior descriptor generations after document/token rotation.
  function emit(message) {
    if (closing || process.stdout.destroyed) return;
    try {
      const safe = client.redact(message);
      const serialized = `${JSON.stringify(safe)}\n`;
      if (process.stdout.writableLength + Buffer.byteLength(serialized) > MAX_BUFFERED_OUTPUT_BYTES) {
        process.stderr.write('MCP output limit reached; closing the bridge.\n');
        void shutdown(1);
        return;
      }
      if (!process.stdout.write(serialized)) process.stdin.pause();
    } catch {
      process.stderr.write('Unable to encode a safe MCP response; closing the bridge.\n');
      void shutdown(1);
    }
  }

  function failure(id, code, message, data) {
    const error = { code, message };
    if (data !== undefined) error.data = data;
    emit({ jsonrpc: '2.0', id, error });
  }

  function reportError(id, error) {
    if (error instanceof MikiBridgeError) {
      if (error.reason === 'CANCELLED' || error.name === 'AbortError') {
        failure(id, -32800, options.locale === 'zh-CN' ? '请求已取消。' : 'Request cancelled.');
      } else if (Number.isInteger(error.rpcCode)) {
        failure(id, error.rpcCode, error.rpcMessage ?? error.message, error.rpcData);
      } else {
        failure(id, -32000, error.message, error.toJSON());
      }
      return;
    }
    failure(id, -32603, options.locale === 'zh-CN' ? '桥接请求失败，请在 Rhino 中重启 MikiRhino MCP 桥接。' : 'Bridge request failed. Restart the MikiRhino MCP bridge in Rhino.');
  }

  function invalidParameters(id) {
    failure(id, -32602, 'Invalid params');
  }

  async function handleRequest(message, record) {
    const { id, method, params } = message;
    if (method === 'initialize') {
      if (state !== 'new') {
        failure(id, -32600, 'The MCP session has already started initialization.');
        return;
      }
      if (!isObject(params) || !nonempty(params.protocolVersion) || !isObject(params.capabilities)
          || !isObject(params.clientInfo) || !nonempty(params.clientInfo.name) || !nonempty(params.clientInfo.version)) {
        invalidParameters(id);
        return;
      }
      state = 'initializing';
      initializedNotification = false;
      try {
        const result = await client.initialize();
        if (!closing) state = initializedNotification ? 'ready' : 'awaiting-initialized';
        emit({ jsonrpc: '2.0', id, result });
      } catch (error) {
        if (!closing) state = 'new';
        initializedNotification = false;
        throw error;
      }
      return;
    }

    if (method === 'ping') {
      if (params !== undefined && !isObject(params)) invalidParameters(id);
      else emit({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method !== 'tools/list' && method !== 'tools/call') {
      failure(id, -32601, 'Method not found');
      return;
    }
    if (state !== 'ready') {
      failure(id, -32002, 'Server not initialized');
      return;
    }

    if (method === 'tools/list') {
      if (params !== undefined && (!isObject(params) || (own(params, 'cursor') && typeof params.cursor !== 'string'))) {
        invalidParameters(id);
        return;
      }
      const result = await client.listTools(params ?? {});
      emit({ jsonrpc: '2.0', id, result });
      return;
    }

    if (!isObject(params) || !nonempty(params.name) || (own(params, 'arguments') && !isObject(params.arguments))) {
      invalidParameters(id);
      return;
    }
    record.controller = new AbortController();
    const result = await client.callTool(params.name, params.arguments ?? {}, { signal: record.controller.signal });
    emit({ jsonrpc: '2.0', id, result });
  }

  function handleNotification(message) {
    if (message.method === 'notifications/initialized') {
      if (message.params !== undefined && !isObject(message.params)) return;
      // initialize() already sent the native notification. This notification
      // completes only the caller-facing stdio lifecycle.
      if (state === 'initializing') initializedNotification = true;
      else if (state === 'awaiting-initialized') state = 'ready';
    } else if (message.method === 'notifications/cancelled') {
      if (!isObject(message.params) || !isId(message.params.requestId)) return;
      // Do not copy caller-controlled cancellation text to errors or HTTP.
      pending.get(message.params.requestId)?.controller?.abort();
    }
  }

  function receive(line) {
    if (closing || !line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch {
      failure(null, -32700, 'Parse error');
      return;
    }
    if (!isObject(message) || message.jsonrpc !== '2.0' || !nonempty(message.method)
        || (own(message, 'id') && !isId(message.id)) || own(message, 'result') || own(message, 'error')) {
      failure(null, -32600, 'Invalid Request');
      return;
    }
    if (!own(message, 'id')) {
      // Unknown notifications (including request-only methods without an ID)
      // are ignored and can never trigger a modifying operation.
      handleNotification(message);
      return;
    }
    if (message.method.startsWith('notifications/')) {
      failure(message.id, -32600, 'Notifications must not contain an id.');
      return;
    }
    if (pending.has(message.id)) {
      failure(message.id, -32600, 'A request with this id is already pending.');
      return;
    }
    if (pending.size >= MAX_PENDING_REQUESTS) {
      failure(message.id, -32000, 'Too many pending requests');
      return;
    }
    const record = { controller: null };
    pending.set(message.id, record);
    // Dispatch without awaiting here so a long native approval cannot block
    // reading the cancellation notification behind it.
    void handleRequest(message, record)
      .catch(error => reportError(message.id, error))
      .finally(() => { if (pending.get(message.id) === record) pending.delete(message.id); });
  }

  function receiveChunk(chunk) {
    let start = 0;
    while (!closing && start < chunk.length) {
      const newline = chunk.indexOf('\n', start);
      const end = newline === -1 ? chunk.length : newline;
      const segment = chunk.slice(start, end);
      if (!discardingLine) {
        const bytes = Buffer.byteLength(segment);
        if (lineBytes + bytes > MAX_LINE_BYTES) {
          fragments = [];
          lineBytes = 0;
          discardingLine = true;
          failure(null, -32700, 'JSON-RPC message exceeds the 1 MiB line limit.');
        } else {
          fragments.push(segment);
          lineBytes += bytes;
          if (fragments.length > 1_024) fragments = [fragments.join('')];
        }
      }
      if (newline !== -1) {
        if (!discardingLine) receive(fragments.join(''));
        fragments = [];
        lineBytes = 0;
        discardingLine = false;
      }
      start = newline === -1 ? chunk.length : newline + 1;
    }
  }

  function shutdown(exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    closing = true;
    state = 'closing';
    process.stdin.pause();
    for (const record of pending.values()) record.controller?.abort();
    const timer = setTimeout(() => {
      process.stderr.write('Bridge shutdown deadline reached.\n');
      process.exit(exitCode);
    }, SHUTDOWN_TIMEOUT_MS);
    shutdownPromise = (async () => {
      try { await client.close(); } catch {
        process.stderr.write('Unable to confirm MCP session cleanup.\n');
      }
      if (!process.stdout.destroyed) {
        await new Promise(resolve => process.stdout.write('', resolve));
      }
      clearTimeout(timer);
      process.exit(exitCode);
    })();
    return shutdownPromise;
  }

  process.stdout.on('drain', () => { if (!closing) process.stdin.resume(); });
  process.stdout.on('error', () => { void shutdown(0); });
  process.stderr.on('error', () => {});
  process.stdin.on('error', () => { void shutdown(1); });
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', receiveChunk);
  process.stdin.on('end', () => {
    if (!discardingLine && lineBytes) receive(fragments.join(''));
    fragments = [];
    void shutdown(0);
  });
  process.once('SIGINT', () => { void shutdown(0); });
  process.once('SIGTERM', () => { void shutdown(0); });
  process.stdin.resume();
}

async function main() {
  let options;
  try { options = parseArguments(process.argv.slice(2)); } catch {
    process.stderr.write(`Invalid command-line options.\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (options.doctor) await doctor(options);
  else serve(options);
}

await main().catch(() => {
  process.stderr.write('Unable to start the bridge. Restart the MikiRhino MCP bridge in Rhino and try again.\n');
  process.exitCode = 1;
});
