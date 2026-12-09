import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { parseDocument } from 'yaml';
import { parse as parseConfig, rollback } from '../src/core.mjs';
import { validateBundle, setRemote, showRemote, resolveHostLocalUrl } from '../src/remote.mjs';
import { mcpTargetFiles, DESKTOP_AUTH_ENV, MCP_REMOTE } from '../src/mcp-targets.mjs';
import { modelTargetFiles } from '../src/model-targets.mjs';
import { planSync, applySync, buildReportPayload } from '../src/planner.mjs';

const CLI_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'magpie-fleet.mjs');
const put = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) + '\n');
};

function makeDesired(overrides = {}) {
  return {
    version: 'a'.repeat(64),
    device: 'laptop',
    generatedAt: '2026-12-06T00:00:00.000Z',
    models: {
      available: true,
      provider: 'magpie',
      baseUrlTemplate: 'https://gateway.example.com/agent/{agent}/v1',
      apiKey: 'mk_test_device_key_1234567890abcdef',
      models: [
        {
          id: 'google/gemini-4-hydrogen',
          name: 'Gemini 4 Hydrogen',
          contextWindow: 1048576,
          maxTokens: 65536,
          input: ['text', 'image'],
          reasoning: true,
          reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
        },
        {
          id: 'gpt-6.2-sol',
          name: 'GPT-6.2 Sol',
          contextWindow: 272000,
          maxTokens: 128000,
          input: ['text', 'image'],
          reasoning: true,
          reasoningLevels: ['low', 'high', 'max', 'ultra'],
        },
      ],
    },
    mcp: {
      serverName: 'magpie',
      url: 'http://192.168.1.100:3425/mcp/magpie/hub',
      keys: {
        claude: 'mp_key_claude_1111111111111111111111111',
        'claude-desktop': 'mp_key_desktop_22222222222222222222222',
        cursor: 'mp_key_cursor_333333333333333333333333',
        zed: 'mp_key_zed_4444444444444444444444444444',
        codex: 'mp_key_codex_5555555555555555555555555',
        pi: 'mp_key_pi_666666666666666666666666666666',
        dsh: 'mp_key_dsh_777777777777777777777777777',
        antigravity: 'mp_key_agy_888888888888888888888888888',
        devin: 'mp_key_devin_9999999999999999999999999',
      },
    },
    ...overrides,
  };
}

function makeEnv(t, platform = 'darwin') {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-fleet-test-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const home = path.join(temp, 'home');
  const dir = path.join(home, '.magpie-fleet');
  const env = {
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    DSH_HOME: path.join(home, '.dsh'),
    CODEX_HOME: path.join(home, '.codex'),
    ANTIGRAVITY_HOME: path.join(home, '.gemini', 'config'),
  };
  const mcpFiles = mcpTargetFiles({ home, env, platform });
  const modelFiles = modelTargetFiles({ home, env });
  return { temp, home, dir, env, mcpFiles, modelFiles };
}

test('bundle validation enforces HTTPS for non-loopback Fleet URLs, valid device/token, and hides secrets on show', t => {
  const ctx = makeEnv(t);
  const valid = { fleetUrl: 'https://192.168.1.100:3431', device: 'laptop', token: 'a'.repeat(43) };
  assert.equal(validateBundle(valid).fleetUrl, 'https://192.168.1.100:3431');
  assert.equal(validateBundle({ ...valid, fleetUrl: 'https://10.0.0.5:3431/' }).fleetUrl, 'https://10.0.0.5:3431');
  assert.equal(validateBundle({ ...valid, fleetUrl: 'https://172.16.1.2:3431' }).fleetUrl, 'https://172.16.1.2:3431');
  assert.equal(validateBundle({ ...valid, fleetUrl: 'https://fleet.example:3431' }).fleetUrl, 'https://fleet.example:3431');
  assert.equal(validateBundle({ ...valid, fleetUrl: 'http://127.0.0.1:3431' }).fleetUrl, 'http://127.0.0.1:3431');

  assert.throws(() => validateBundle({ ...valid, fleetUrl: 'http://192.168.1.100:3431' }), /HTTPS/);
  assert.throws(() => validateBundle({ ...valid, fleetUrl: 'http://8.8.8.8:3431' }), /HTTPS/);
  assert.throws(() => validateBundle({ ...valid, fleetUrl: 'ftp://fleet.example:3431' }), /https/);
  assert.throws(() => validateBundle({ ...valid, fleetUrl: 'https://fleet.example:3431/extra' }), /bare origin/);
  assert.throws(() => validateBundle({ ...valid, device: 'BAD_NAME' }), /device name/);
  assert.throws(() => validateBundle({ ...valid, token: 'short' }), /token/);
  assert.throws(() => validateBundle({ ...valid, extra: true }), /unexpected field/);

  const saved = setRemote(ctx.dir, Buffer.from(JSON.stringify(valid)));
  assert.equal(saved.device, 'laptop');
  assert.match(saved.fingerprint, /^[0-9a-f]{12}$/);
  assert(!JSON.stringify(saved).includes(valid.token));
  const shown = showRemote(ctx.dir);
  assert.equal(shown.fingerprint, saved.fingerprint);
  assert(!JSON.stringify(shown).includes(valid.token));
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(ctx.dir, 'remote.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  }
});

test('all 9 MCP target writers write single magpie hub entry, preserve user entries, and roll back cleanly', t => {
  const ctx = makeEnv(t, 'darwin');
  const desired = makeDesired({ models: { available: false } });
  const npx = '/usr/local/bin/npx';

  put(ctx.mcpFiles.claude, {
    theme: 'dark',
    mcpServers: {
      'my-own': { type: 'stdio', command: 'foo' },
    },
  });
  put(ctx.mcpFiles['claude-desktop'], {
    preferences: { keep: 1 },
    mcpServers: {
      filesystem: { command: npx, args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] },
    },
  });
  put(ctx.mcpFiles.cursor, {
    mcpServers: {
      playwright: { command: 'npx' },
    },
  });
  put(ctx.mcpFiles.zed, '// Zed settings\n{\n  "theme": "One Dark",\n  "context_servers": {\n    "custom-zed": { "url": "https://zed.example/mcp" },\n  },\n}\n');
  put(ctx.mcpFiles.codex, [
    'model = "gpt-6.2-sol"', '',
    '[mcp_servers.node_repl]', "command = 'node_repl'", '',
    '[mcp_servers.magpie]', 'url = "http://192.168.1.100:3425/mcp/magpie/hub"', 'http_headers = { Authorization = "Bearer STALE" }', 'tool_timeout_sec = 90', '',
  ].join('\r\n'));
  put(ctx.mcpFiles.pi, {
    mcpServers: {
      'local-tool': { url: 'http://localhost:4444/mcp' },
    },
  });
  const jsTag = '!!js "`Bearer ${readToken()}`"';
  put(ctx.mcpFiles.harness, [
    '# harness patch',
    '- id: custom',
    '  name: some-plugin',
    '  config:',
    `    secret: ${jsTag}`,
    '- insert:',
    '    - id: other-plugin',
    '      name: foo',
    '      config:',
    '        a: 1',
    '',
  ].join('\n'));
  fs.mkdirSync(path.dirname(ctx.mcpFiles.antigravity), { recursive: true });
  fs.writeFileSync(ctx.mcpFiles.antigravity, '');
  put(ctx.mcpFiles.devin, {
    mcpServers: {
      github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
    },
  });

  const planned = planSync(ctx.dir, desired, { mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles, npx });
  assert.equal(planned.conflicts.length, 0);
  const txId = applySync(ctx.dir, planned);
  assert(txId);

  const claude = JSON.parse(fs.readFileSync(ctx.mcpFiles.claude, 'utf8'));
  assert.deepEqual(Object.keys(claude.mcpServers).sort(), ['magpie', 'my-own']);
  assert.deepEqual(claude.mcpServers.magpie, {
    type: 'http',
    url: desired.mcp.url,
    headers: { Authorization: `Bearer ${desired.mcp.keys.claude}` },
  });

  const desktop = JSON.parse(fs.readFileSync(ctx.mcpFiles['claude-desktop'], 'utf8'));
  assert.deepEqual(Object.keys(desktop.mcpServers).sort(), ['filesystem', 'magpie']);
  assert.deepEqual(desktop.mcpServers.magpie, {
    command: npx,
    args: ['-y', MCP_REMOTE, desired.mcp.url, '--allow-http', '--header', `Authorization:\${${DESKTOP_AUTH_ENV}}`],
    env: {
      [DESKTOP_AUTH_ENV]: `Bearer ${desired.mcp.keys['claude-desktop']}`,
      PATH: '/usr/local/bin:/usr/bin:/bin',
    },
  });

  const cursor = JSON.parse(fs.readFileSync(ctx.mcpFiles.cursor, 'utf8'));
  assert.deepEqual(Object.keys(cursor.mcpServers).sort(), ['magpie', 'playwright']);
  assert.deepEqual(cursor.mcpServers.magpie, {
    url: desired.mcp.url,
    headers: { Authorization: `Bearer ${desired.mcp.keys.cursor}` },
  });

  const zedRaw = fs.readFileSync(ctx.mcpFiles.zed, 'utf8');
  assert(zedRaw.startsWith('// Zed settings'));
  assert(zedRaw.includes(desired.mcp.keys.zed));
  assert(zedRaw.includes('custom-zed'));

  const codexRaw = fs.readFileSync(ctx.mcpFiles.codex, 'utf8');
  assert(codexRaw.includes('\r\n') && !/[^\r]\n/.test(codexRaw), 'CRLF preserved');
  const codexDoc = parseConfig(codexRaw, 'toml');
  assert.deepEqual(Object.keys(codexDoc.mcp_servers).sort(), ['magpie', 'node_repl']);
  assert.deepEqual(codexDoc.mcp_servers.magpie, {
    url: desired.mcp.url,
    http_headers: { Authorization: `Bearer ${desired.mcp.keys.codex}` },
    tool_timeout_sec: 90,
  });

  const piMcp = JSON.parse(fs.readFileSync(ctx.mcpFiles.pi, 'utf8'));
  assert.deepEqual(Object.keys(piMcp.mcpServers).sort(), ['local-tool', 'magpie']);

  const harnessRaw = fs.readFileSync(ctx.mcpFiles.harness, 'utf8');
  assert(harnessRaw.includes(`secret: ${jsTag}`), 'preserves foreign YAML custom tag');
  const harnessItems = parseDocument(harnessRaw).toJSON();
  const insertBlock = harnessItems.find(x => x.insert).insert;
  assert.deepEqual(insertBlock.map(i => i.id), ['other-plugin', 'mcp-magpie']);
  assert.equal(insertBlock[1].config.serverName, 'magpie');
  assert.equal(insertBlock[1].config.headers.Authorization, `Bearer ${desired.mcp.keys.dsh}`);

  const agy = JSON.parse(fs.readFileSync(ctx.mcpFiles.antigravity, 'utf8'));
  assert.deepEqual(agy.mcpServers.magpie, {
    serverUrl: desired.mcp.url,
    headers: { Authorization: `Bearer ${desired.mcp.keys.antigravity}` },
  });

  const devin = JSON.parse(fs.readFileSync(ctx.mcpFiles.devin, 'utf8'));
  assert.deepEqual(Object.keys(devin.mcpServers).sort(), ['github', 'magpie']);
  assert.deepEqual(devin.mcpServers.magpie, {
    url: desired.mcp.url,
    transport: 'http',
    headers: { Authorization: `Bearer ${desired.mcp.keys.devin}` },
  });

  const second = planSync(ctx.dir, desired, { mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles, npx });
  assert.equal(second.hasChanges, false);
  assert.equal(applySync(ctx.dir, second), null);

  rollback(ctx.dir, txId);
  assert.equal(fs.readFileSync(ctx.mcpFiles.antigravity, 'utf8'), '');
  assert.equal(JSON.parse(fs.readFileSync(ctx.mcpFiles.claude, 'utf8')).mcpServers.magpie, undefined);
});

test('conflicts on foreign magpie entry require --accept-drift', t => {
  const ctx = makeEnv(t);
  const desired = makeDesired({ models: { available: false } });
  put(ctx.mcpFiles.claude, {
    mcpServers: {
      magpie: { type: 'http', url: 'https://other-magpie.example/mcp' },
    },
  });

  const planned = planSync(ctx.dir, desired, { target: 'claude', mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles });
  assert.deepEqual(planned.conflicts[0].conflicts, ['magpie']);
  assert.throws(() => applySync(ctx.dir, planned), /Conflicting definitions.*claude:mcp/);

  const accepted = planSync(ctx.dir, desired, { target: 'claude', acceptDrift: true, mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles });
  applySync(ctx.dir, accepted, { acceptDrift: true });
  const doc = JSON.parse(fs.readFileSync(ctx.mcpFiles.claude, 'utf8'));
  assert.deepEqual(Object.keys(doc.mcpServers), ['magpie']);
  assert.equal(doc.mcpServers.magpie.url, desired.mcp.url);
});

test('pi and dsh model writers sync magpie provider, preserve compat/other providers, and compose with harness MCP in one transaction', t => {
  const ctx = makeEnv(t);
  const desired = makeDesired();

  put(ctx.modelFiles.piModels, {
    providers: {
      magpie: {
        baseUrl: 'https://gateway.example.com/agent/pi/v1',
        api: 'openai-completions',
        apiKey: 'OLD_KEY',
        models: [
          {
            id: 'gpt-6.2-sol',
            name: 'GPT-6.2 Sol (Old)',
            compat: { supportsStrictMode: true, supportsOpenAIGrammarTools: false },
            cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
      deepseek: {
        baseUrl: 'https://api.deepseek.com/v1',
        api: 'openai-completions',
        apiKey: 'KEEP_ME',
        models: [],
      },
    },
  });
  put(ctx.modelFiles.piSettings, {
    defaultProvider: 'magpie',
    defaultModel: 'nonexistent-old-model',
    defaultThinkingLevel: 'high',
  });

  const dshYaml = [
    '# User patch layer',
    '- id: agent-default-model',
    '  config:',
    '    provider: magpie',
    '    model: nonexistent-old-model',
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      custom-provider:',
    '        displayName: Custom Provider',
    '        api: openai-completions',
    '        baseURL: https://custom.example.com/v1',
    '        apiKeyEnv: CUSTOM_API_KEY',
    '        models: []',
    '      magpie:',
    '        displayName: Magpie',
    '        api: openai-completions',
    '        baseURL: https://gateway.example.com/agent/dsh/v1',
    '        apiKeyEnv: MAGPIE_GATEWAY_KEY',
    '        models:',
    '          - id: gpt-6.2-sol',
    '            compat:',
    '              supportsStrictMode: true',
    '              supportsOpenAIGrammarTools: false',
    '',
  ].join('\n');
  put(ctx.modelFiles.dshPatch, dshYaml);
  put(ctx.modelFiles.dshDesktopPatch, dshYaml);
  put(ctx.modelFiles.dshCredentials, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: keep-ds\n');

  const planned = planSync(ctx.dir, desired, { target: 'pi,dsh', mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles });
  assert.equal(planned.conflicts.length, 0);
  const txId = applySync(ctx.dir, planned);
  assert(txId);

  const piModels = JSON.parse(fs.readFileSync(ctx.modelFiles.piModels, 'utf8'));
  assert.equal(piModels.providers.deepseek.apiKey, 'KEEP_ME');
  assert.equal(piModels.providers.magpie.baseUrl, 'https://gateway.example.com/agent/pi/v1');
  assert.equal(piModels.providers.magpie.apiKey, desired.models.apiKey);
  const gpt = piModels.providers.magpie.models.find(m => m.id === 'gpt-6.2-sol');
  assert.equal(gpt.compat.sendSessionAffinityHeaders, true);
  assert.equal(gpt.compat.supportsStrictMode, true);
  assert.equal(gpt.compat.supportsOpenAIGrammarTools, false);
  assert.deepEqual(gpt.cost, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
  assert.equal(gpt.thinkingLevelMap.high, 'high');
  assert.equal(gpt.thinkingLevelMap.medium, null);

  const piSettings = JSON.parse(fs.readFileSync(ctx.modelFiles.piSettings, 'utf8'));
  assert.equal(piSettings.defaultProvider, 'magpie');
  assert.equal(piSettings.defaultModel, 'google/gemini-4-hydrogen');

  for (const pFile of [ctx.modelFiles.dshPatch, ctx.modelFiles.dshDesktopPatch]) {
    const items = parseDocument(fs.readFileSync(pFile, 'utf8')).toJSON();
    const def = items.find(i => i.id === 'agent-default-model');
    assert.equal(def.config.provider, 'magpie');
    assert.equal(def.config.model, 'google/gemini-4-hydrogen');

    const llm = items.find(i => i.id === 'llm-pi-ai');
    assert(llm.config.providers['custom-provider'], 'other provider preserved');
    assert.equal(llm.config.providers.magpie.baseURL, 'https://gateway.example.com/agent/dsh/v1');
    assert.equal(llm.config.providers.magpie.apiKeyEnv, 'MAGPIE_GATEWAY_KEY');
    const dshGpt = llm.config.providers.magpie.models.find(m => m.id === 'gpt-6.2-sol');
    assert.deepEqual(dshGpt.compat, { supportsStrictMode: true }, 'dsh-disallowed compat filtered out');
    assert.deepEqual(Object.keys(dshGpt.reasoningEfforts), ['low', 'high', 'max'], 'ultra dropped for dsh schema');

    assert.deepEqual(items.filter(i => i.name === '@deepseek-ai/dsh-mcp-client'), [], 'no top-level MCP entries');
    const inserted = items.filter(i => Array.isArray(i.insert)).flatMap(i => i.insert)
      .filter(i => i.name === '@deepseek-ai/dsh-mcp-client');
    assert.deepEqual(inserted.map(i => i.config.serverName), ['magpie'], 'magpie lives in an insert list');
  }

  const creds = parseDocument(fs.readFileSync(ctx.modelFiles.dshCredentials, 'utf8')).toJSON();
  assert.equal(creds.refs.DEEPSEEK_API_KEY, 'keep-ds');
  assert.equal(creds.refs.MAGPIE_GATEWAY_KEY, desired.models.apiKey);
  const envFile = fs.readFileSync(ctx.modelFiles.dshEnv, 'utf8');
  assert(envFile.includes(`MAGPIE_GATEWAY_KEY=${desired.models.apiKey}`));

  fs.writeFileSync(ctx.modelFiles.piModels, '{"providers":{"user":"edited"}}\n');
  assert.throws(() => rollback(ctx.dir, txId), /Rollback conflict/);
});

test('end-to-end CLI against fake fleet, fake MCP hub, and fake model server', async t => {
  const ctx = makeEnv(t);
  const deviceToken = 'D'.repeat(43);
  const postedReports = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (req.url === '/api/v1/desired' && req.method === 'GET') {
        if (req.headers.authorization !== `Bearer ${deviceToken}`) {
          res.writeHead(401).end();
          return;
        }
        const addr = server.address();
        const origin = `http://127.0.0.1:${addr.port}`;
        const desired = makeDesired({
          models: {
            available: true,
            provider: 'magpie',
            baseUrlTemplate: `${origin}/agent/{agent}/v1`,
            apiKey: 'mk_e2e_key',
            models: [
              { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1000000, maxTokens: 65536, input: ['text', 'image'], reasoning: true, reasoningLevels: ['low', 'high'] },
            ],
          },
          mcp: {
            serverName: 'magpie',
            url: `${origin}/mcp/magpie/hub`,
            keys: { claude: 'mp_e2e_claude', pi: 'mp_e2e_pi' },
          },
        });
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(desired));
        return;
      }
      if (req.url === '/api/v1/reports' && req.method === 'POST') {
        if (req.headers.authorization !== `Bearer ${deviceToken}`) {
          res.writeHead(401).end();
          return;
        }
        postedReports.push(JSON.parse(body));
        res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, id: postedReports.length }));
        return;
      }
      if (req.url === '/mcp/magpie/hub' && req.method === 'POST') {
        const msg = JSON.parse(body);
        if (msg.id === undefined) { res.writeHead(202).end(); return; }
        const result = msg.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'magpie-hub', version: '1' } }
          : { tools: [{ name: 'web-search__web_search' }, { name: 'skills__list' }] };
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        return;
      }
      if (req.url === '/agent/pi/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'google/gemini-4-hydrogen' }] }));
        return;
      }
      res.writeHead(404).end();
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  put(path.join(ctx.home, '.claude.json'), { mcpServers: {} });
  put(path.join(ctx.home, '.pi', 'agent', 'models.json'), { providers: {} });

  const runCli = (args, input) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      env: {
        ...process.env,
        HOME: ctx.home,
        USERPROFILE: ctx.home,
        MAGPIE_FLEET_HOME: ctx.dir,
        XDG_CONFIG_HOME: path.join(ctx.home, '.config'),
        DSH_HOME: path.join(ctx.home, '.dsh'),
        CODEX_HOME: path.join(ctx.home, '.codex'),
        ANTIGRAVITY_HOME: path.join(ctx.home, '.gemini', 'config'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });

  const bundle = JSON.stringify({ fleetUrl: `http://127.0.0.1:${port}`, device: 'laptop', token: deviceToken });
  const rSet = await runCli(['remote', 'set', '--bundle', '-', '--json'], bundle);
  assert.equal(rSet.status, 0, rSet.stderr);
  assert(!rSet.stdout.includes(deviceToken));

  const rCheck = await runCli(['check', '--json']);
  assert.equal(rCheck.status, 2, rCheck.stderr);
  const checkJson = JSON.parse(rCheck.stdout);
  assert.equal(checkJson.mcpProbe.status, 'ok');
  assert.equal(checkJson.mcpProbe.tools, 2);
  assert.equal(checkJson.modelProbe.status, 'ok');
  assert.equal(checkJson.modelProbe.models, 1);

  const rDry = await runCli(['sync', '--dry-run', '--json']);
  assert.equal(rDry.status, 2, rDry.stderr);
  assert.equal(postedReports.length, 1);
  assert.equal(postedReports[0].dryRun, true);
  assert.equal(postedReports[0].result, 'ok');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.home, '.claude.json'), 'utf8')).mcpServers.magpie, undefined);

  const rSync = await runCli(['sync', '--json']);
  assert.equal(rSync.status, 0, rSync.stderr);
  assert.equal(postedReports.length, 2);
  assert.equal(postedReports[1].dryRun, false);
  assert.equal(postedReports[1].result, 'ok');
  const claudeAfter = JSON.parse(fs.readFileSync(path.join(ctx.home, '.claude.json'), 'utf8'));
  assert.equal(claudeAfter.mcpServers.magpie.url, `http://127.0.0.1:${port}/mcp/magpie/hub`);

  const rStatus = await runCli(['status', '--json']);
  assert.equal(rStatus.status, 0);
  assert.equal(JSON.parse(rStatus.stdout).appliedVersion, 'a'.repeat(64));

  const rBackups = await runCli(['backups', '--json']);
  assert.equal(rBackups.status, 0);
  assert(JSON.parse(rBackups.stdout).length >= 1);
  assert(!rBackups.stdout.includes('mp_e2e_claude'));

  const rRollback = await runCli(['rollback', 'latest', '--json']);
  assert.equal(rRollback.status, 0, rRollback.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.home, '.claude.json'), 'utf8')).mcpServers.magpie, undefined);
});

test('Windows target paths resolve under APPDATA/home and uninstalled clients are skipped cleanly', t => {
  const home = '/Users/dev';
  const env = { APPDATA: '/Users/dev/AppData/Roaming' };
  const files = mcpTargetFiles({ home, env, platform: 'win32' });
  assert.equal(files['claude-desktop'], path.join(env.APPDATA, 'Claude', 'claude_desktop_config.json'));
  assert.equal(files.zed, path.join(env.APPDATA, 'Zed', 'settings.json'));
  assert.equal(files.devin, path.join(env.APPDATA, 'devin', 'mcp_config.json'));
  assert.equal(files.antigravity, path.join(home, '.gemini', 'config', 'mcp_config.json'));

  const ctx = makeEnv(t, 'win32');
  const desired = makeDesired({ models: { available: false } });
  const planned = planSync(ctx.dir, desired, { mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles });
  assert.equal(planned.hasChanges, false);
  assert(planned.items.every(i => Boolean(i.skipped)));
});

test('models unavailable leaves existing pi model configs untouched and conflict report marks partial', t => {
  const ctx = makeEnv(t);
  put(ctx.modelFiles.piModels, {
    providers: {
      magpie: { baseUrl: 'https://gateway.example.com/v1', api: 'openai-completions', apiKey: 'KEEP', models: [] },
    },
  });
  put(ctx.mcpFiles.claude, {
    mcpServers: {
      magpie: { type: 'http', url: 'https://other-magpie.example/mcp' },
    },
  });
  const desired = makeDesired({ models: { available: false } });
  const planned = planSync(ctx.dir, desired, { target: 'pi,claude', mcpFiles: ctx.mcpFiles, modelFiles: ctx.modelFiles });
  const piModelItem = planned.items.find(i => i.target === 'pi' && i.kind === 'models');
  assert.match(piModelItem.skipped, /unavailable/);
  const report = buildReportPayload({
    cliVersion: '0.1.0',
    planned,
    startedAt: '2026-12-06T00:00:00.000Z',
    durationMs: 12,
    dryRun: true,
    txId: null,
  });
  assert.equal(report.result, 'partial');
  const claudeRep = report.targets.find(x => x.target === 'claude' && x.kind === 'mcp');
  assert.equal(claudeRep.status, 'conflict');
});

test('resolveHostLocalUrl rewrites own-host LAN IP to 127.0.0.1 and leaves remote IPs intact', () => {
  const own = new Set(['192.168.1.100']);
  assert.equal(
    resolveHostLocalUrl('http://192.168.1.100:3431', own),
    'http://127.0.0.1:3431',
  );
  assert.equal(
    resolveHostLocalUrl('http://192.168.1.100:3425/mcp/magpie/hub', own),
    'http://127.0.0.1:3425/mcp/magpie/hub',
  );
  assert.equal(
    resolveHostLocalUrl('http://192.168.1.100:3425/mcp/magpie/hub', new Set(['192.168.1.200'])),
    'http://192.168.1.100:3425/mcp/magpie/hub',
  );
});
