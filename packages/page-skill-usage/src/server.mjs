import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import manifest from '../package.json' with { type: 'json' };
import { createCollector } from './collector.mjs';
import { createDirectories, DirectoryError } from './directories.mjs';

const defaultPort = manifest.magpie.options.port;
const path = (name) => new URL(`../page/${name}`, import.meta.url);
const hash = (source) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;
const escapeJson = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');

function sameToken(header, token) {
  return typeof header === 'string' && header.length === token.length
    && Buffer.byteLength(header) === token.length && timingSafeEqual(Buffer.from(header), Buffer.from(token));
}

async function requestBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.byteLength;
    if (size > 8192) throw new DirectoryError('请求过大。', 'Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function settingsRequest(request, response, token, directories) {
  if (request.headers.origin === 'null') response.setHeader('Access-Control-Allow-Origin', 'null');
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type, X-Skill-Usage-Token',
      'Vary': 'Origin',
    }).end();
    return;
  }
  if (request.method !== 'POST' || !sameToken(request.headers['x-skill-usage-token'], token)) {
    sendJson(response, 403, { message: '设置请求未获授权，请刷新页面。', messageEn: 'Refresh the dashboard and try again.' });
    return;
  }
  try {
    const roots = await directories.change(await requestBody(request));
    sendJson(response, 200, { roots });
  } catch (error) {
    if (error instanceof DirectoryError || error instanceof SyntaxError) {
      const message = error instanceof DirectoryError ? error.message : '无效的设置请求。';
      const messageEn = error instanceof DirectoryError ? error.english : 'Invalid settings request.';
      sendJson(response, 400, { message, messageEn });
      return;
    }
    console.error('[magpie-skill-usage] settings unavailable', error.code ?? error.name);
    sendJson(response, 500, { message: '无法保存数据来源，请查看 Magpie 日志。', messageEn: 'Could not save the source. See the Magpie log.' });
  }
}

async function renderPage(response, assets, snapshot, directories, token, origin) {
  const [html, css, js] = assets;
  let data;
  try {
    data = await snapshot();
    data.customDirectories = await directories.read();
  } catch (error) {
    console.error('[magpie-skill-usage] could not collect statistics', error.code ?? error.name, error.message);
    data = { error: true, coverage: [], rows: [], origins: [], customDirectories: [] };
  }
  const script = `globalThis.skillUsageData = ${escapeJson(data)};\nglobalThis.skillUsageToken = ${escapeJson(token)};\n${js}`;
  const document = html
    .replace('<!-- dashboard styles -->', () => `<style>${css}</style>`)
    .replace('<!-- dashboard logic -->', () => `<script>${script}</script>`);
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=UTF-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      `default-src 'none'; script-src ${hash(script)}; style-src ${hash(css)}; connect-src 'self' ${origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
  }).end(document);
}

export async function startServer({ port = defaultPort, snapshot, directories = createDirectories() } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid Skill Usage port');
  const collect = snapshot ?? createCollector({ readCustom: directories.read });
  const assets = await Promise.all(['dashboard.html', 'dashboard.css', 'dashboard.js'].map((name) => readFile(path(name), 'utf8')));
  const token = randomBytes(24).toString('base64url');
  const server = createServer(async (request, response) => {
    const host = `127.0.0.1:${server.address().port}`;
    const origin = `http://${host}`;
    if (request.headers.host !== host
      || (request.headers.origin && request.headers.origin !== 'null' && request.headers.origin !== origin)) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, origin);
    if (url.pathname === '/api/sources') {
      await settingsRequest(request, response, token, directories);
      return;
    }
    if (request.method !== 'GET' || url.pathname !== '/') {
      response.writeHead(404).end();
      return;
    }
    try {
      await renderPage(response, assets, collect, directories, token, origin);
    } catch (error) {
      console.error('[magpie-skill-usage] page unavailable', error.code ?? error.name);
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=UTF-8' }).end('Skill Usage page unavailable');
    }
  });
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      done(server);
    });
  });
}
