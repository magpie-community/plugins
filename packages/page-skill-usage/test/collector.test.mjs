import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createCollector } from '../src/collector.mjs';
import { createDirectories } from '../src/directories.mjs';
import { cindyFolders } from '../src/sources.mjs';

// The folders these name on the machine running the tests are not the tests' own.
for (const name of ['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'XDG_CONFIG_HOME', 'APPDATA']) delete process.env[name];

async function write(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

test('collection respects each Antigravity client permission and expires cached records after revocation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-test-'));
  const configDir = join(home, 'config');
  const now = Date.now();
  const timestamp = new Date(now - 1000).toISOString();
  const skill = (name) => JSON.stringify({
    type: 'PLANNER_RESPONSE', created_at: timestamp, step_index: 7,
    tool_call: { name: 'activate_skill', args: { name } },
  });
  try {
    await Promise.all([
      write(join(configDir, 'library.json'), JSON.stringify({ skills: [{ name: 'assigned-only', agents: ['agy'] }] })),
      write(join(home, '.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl'), skill('cli-example')),
      write(join(home, '.gemini/antigravity/brain/d1/.system_generated/logs/transcript.jsonl'), skill('desktop-example')),
    ]);
    let allowed = new Set(['agy']);
    const snapshot = createCollector({ home, configDir, canRead: async () => allowed, clock: () => now });
    const first = await snapshot();
    assert.deepEqual(first.rows.map((row) => row.name), ['cli-example', 'assigned-only']);
    assert.equal(first.coverage.find(({ agent }) => agent === 'antigravity').enabled, false);

    allowed = new Set(['antigravity']);
    const next = await snapshot();
    assert.deepEqual(next.rows.map((row) => row.name), ['desktop-example', 'assigned-only']);
    assert.equal(next.coverage.find(({ agent }) => agent === 'agy').enabled, false);
    assert.equal(next.coverage.find(({ agent }) => agent === 'antigravity').files, 1);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('collection separates OpenResearch by origin and deduplicates native copies across roots', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-orx-test-'));
  const openResearchDir = join(home, 'research');
  const now = Date.now();
  const timestamp = new Date(now - 1_000).toISOString();
  const rollout = [
    { type: 'session_meta', payload: { id: 'native-id' }, timestamp },
    { type: 'response_item', payload: { type: 'function_call', name: 'skill',
      arguments: JSON.stringify({ name: 'from-native' }), call_id: 'native-skill-tool' }, timestamp },
    ...['parent-turn', 'follow-up-turn'].flatMap((turn_id) => [
      { type: 'event_msg', timestamp, payload: { type: 'task_started', turn_id } },
      { type: 'event_msg', timestamp, payload: { type: 'item_completed', item: {
        type: 'CommandExecution', id: turn_id, status: 'completed', exit_code: 0,
        parsed_cmd: [{ type: 'read', path: '/fixture/bundle/from-command/SKILL.md' }],
      } } },
    ]),
  ].map(JSON.stringify).join('\n');
  const tmpSettings = join(home, 'config');
  try {
    await Promise.all([
      write(join(home, '.codex/sessions/2026/rollout.jsonl'), rollout),
      write(join(openResearchDir, 'agents/codex/sessions/2026/subagents/copied-rollout.jsonl'), rollout),
      write(join(openResearchDir, 'agents/claude/subagents/worker.jsonl'), JSON.stringify({
        type: 'assistant', timestamp, message: { content: [
          { type: 'tool_use', id: 'orx-child-tool', name: 'Skill', input: { skill: 'from-orx-claude-child' } },
          { type: 'tool_use', id: 'orx-shared-tool', name: 'Skill', input: { skill: 'from-command' } },
        ] },
      })),
      write(join(home, '.gemini/antigravity-cli/brain/orx-agy-child/.system_generated/logs/transcript_full.jsonl'), JSON.stringify({
        type: 'PLANNER_RESPONSE', created_at: timestamp, step_index: 7,
        tool_call: { name: 'activate_skill', args: { name: 'from-orx-agy-child' } },
      })),
      write(join(tmpSettings, 'library.json'), '{}'),
      mkdir(join(openResearchDir, 'agents/opencode'), { recursive: true }),
    ]);
    const db = join(openResearchDir, 'agents/opencode/opencode.db');
    execFileSync('sqlite3', [db, `
      CREATE TABLE session (id TEXT, parent_id TEXT);
      INSERT INTO session VALUES ('open-id', 'open-parent');
      CREATE TABLE session_part (session_id TEXT, time_created INT, type TEXT, call_id TEXT, data TEXT);
      INSERT INTO session_part VALUES ('open-id', ${now - 1000}, 'tool', 'call-id',
        '{"name":"skill","state":{"status":"completed","input":{"id":"from-opencode"}}}');
      INSERT INTO session_part VALUES ('open-id', ${now - 1000}, 'tool', 'namespaced-call-id',
        '{"name":"mcp__toolbox__get_skill","state":{"status":"completed","input":{"name":"from-opencode-mcp"}}}');
    `]);
    execFileSync('sqlite3', [join(openResearchDir, 'orx.db'), `
      CREATE TABLE chat_sessions (native_session_id TEXT, side_parent_session_id TEXT);
      INSERT INTO chat_sessions VALUES ('orx-agy-child', 'orx-agy-parent');
    `]);
    const snapshot = createCollector({ home, openResearchDir, configDir: tmpSettings,
      canRead: async () => new Set(['codex', 'claude', 'opencode', 'agy']), clock: () => now });
    const result = await snapshot();
    const codex = result.rows.find((r) => r.name === 'from-native');
    const openCode = result.rows.find((r) => r.name === 'from-opencode');
    assert.equal(codex.invoked, 1);
    assert.equal(Object.values(codex.days)[0].codex.origins.openresearch.invoked, 1);
    assert.equal(Object.values(codex.days)[0].codex.origins.local, undefined);
    const shared = result.rows.find((r) => r.name === 'from-command');
    assert.equal(shared.inferred, 2);
    assert.equal(shared.invoked, 1);
    assert.equal(Object.values(shared.days)[0].codex.origins.openresearch.inferred, 2);
    assert.equal(Object.values(shared.days)[0].claude.origins.openresearch.invoked, 1);
    assert.equal(Object.values(openCode.days)[0].opencode.origins.openresearch.invoked, 1);
    const openCodeMcp = result.rows.find((r) => r.name === 'from-opencode-mcp');
    assert.equal(Object.values(openCodeMcp.days)[0].opencode.origins.openresearch.invoked, 1);
    const claudeChild = result.rows.find((r) => r.name === 'from-orx-claude-child');
    const agyChild = result.rows.find((r) => r.name === 'from-orx-agy-child');
    assert.equal(Object.values(claudeChild.days)[0].claude.origins.openresearch.invoked, 1);
    assert.equal(Object.values(agyChild.days)[0].agy.origins.openresearch.invoked, 1);
    assert.equal(result.coverage.find((row) => row.agent === 'codex').origins.openresearch.files, 1);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('Claude subagent tool calls are counted under Claude Code with the parent permission', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-subagents-test-'));
  const now = Date.now();
  const timestamp = new Date(now - 1000).toISOString();
  const call = (id) => JSON.stringify({ type: 'assistant', sessionId: 'parent', timestamp,
    message: { content: [{ type: 'tool_use', id, name: 'Skill', input: { skill: 'subagent-skill' } }] } });
  try {
    const project = join(home, '.claude/projects/project');
    await write(join(project, 'parent.jsonl'), call('parent-shared'));
    await write(join(project, 'parent/subagents/agent-one.jsonl'), [call('parent-shared'), call('subagent-only')].join('\n'));
    let allowed = new Set(['claude']);
    const snapshot = createCollector({ home, configDir: join(home, 'settings'), canRead: async () => allowed, clock: () => now });
    const result = await snapshot();
    assert.equal(result.rows[0].invoked, 2);
    assert.equal(result.coverage.find(({ agent }) => agent === 'claude').files, 2);
    allowed = new Set();
    assert.deepEqual((await snapshot()).rows, []);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('collector groups events by the configured local date around UTC midnight', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-time-zone-test-'));
  const now = Date.parse('2026-12-16T02:00:00Z');
  const at = (timestamp, skill_name) => JSON.stringify({
    timestamp, type: 'response_item', payload: { type: 'skill_invocation', skill_name },
  });
  try {
    await write(join(home, '.codex/sessions/rollout.jsonl'), [
      at('2026-12-15T17:00:00Z', 'after-local-midnight'),
      at('2026-12-15T15:00:00Z', 'before-local-midnight'),
      at('2026-09-17T17:00:00Z', 'on-first-local-day'),
      at('2026-09-17T15:00:00Z', 'outside-window'),
    ].join('\n'));
    const snapshot = createCollector({ home, configDir: join(home, 'settings'), timeZone: 'Asia/Shanghai',
      canRead: async () => new Set(['codex']), clock: () => now });
    const result = await snapshot();
    assert.equal(result.timeZone, 'Asia/Shanghai');
    assert.deepEqual(result.rows.map((row) => [row.name, Object.keys(row.days)[0]]), [
      ['after-local-midnight', '2026-12-16'], ['before-local-midnight', '2026-12-15'], ['on-first-local-day', '2026-09-18'],
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a custom agents directory is recognized, persisted, and can be removed without touching its logs', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-custom-test-'));
  try {
    const agents = join(home, 'alternate/agents');
    const log = join(agents, 'claude/projects/project/session/subagents/agent-one.jsonl');
    const now = Date.now();
    await write(log, JSON.stringify({ type: 'assistant', timestamp: new Date(now - 1000).toISOString(),
      message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'custom-claude' } }] } }));
    const file = join(home, 'settings/sources.json');
    const directories = createDirectories({ home, file });
    await assert.rejects(directories.change({ type: 'add', path: 'relative-path' }), /绝对路径/);
    const [entry] = await directories.change({ type: 'add', path: agents });
    assert.equal((await createDirectories({ home, file }).read())[0].id, entry.id);
    const snapshot = createCollector({ home, configDir: join(home, 'settings'), readCustom: directories.read,
      canRead: async () => new Set(['claude']), clock: () => now });
    const result = await snapshot();
    assert.equal(Object.values(result.rows[0].days)[0].claude.origins[entry.id].invoked, 1);
    await directories.change({ type: 'remove', id: entry.id });
    assert.deepEqual(await directories.read(), []);
    assert.match(await readFile(log, 'utf8'), /custom-claude/u);
  } finally {
    await rm(home, { recursive: true });
  }
});

// A session that reads one skill in each of two turns.
const piSession = (id, skill, timestamp) => [
  { type: 'session', version: 3, id, timestamp, cwd: '/work' },
  ...['one', 'two'].flatMap((turn) => [
    { type: 'message', id: `${id}-${turn}`, timestamp, message: { role: 'user', content: 'go on' } },
    { type: 'message', id: `${id}-${turn}-call`, timestamp, message: { role: 'assistant', content: [
      { type: 'toolCall', id: `${id}-${turn}-read`, name: 'read', arguments: { path: `/skills/${skill}/SKILL.md` } },
    ] } },
  ]),
].map(JSON.stringify).join('\n');

test('Pi sessions are read from its agent folder and the folder its settings name', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-pi-test-'));
  try {
    const now = Date.now();
    const timestamp = new Date(now - 1000).toISOString();
    await Promise.all([
      write(join(home, '.pi/agent/sessions/--work--/one.jsonl'), piSession('pi-one', 'in-agent-folder', timestamp)),
      write(join(home, 'elsewhere/two.jsonl'), piSession('pi-two', 'in-chosen-folder', timestamp)),
      write(join(home, '.pi/agent/settings.json'), JSON.stringify({ sessionDir: '~/elsewhere' })),
    ]);
    const snapshot = (allowed) => createCollector({ home, configDir: join(home, 'config'),
      canRead: async () => new Set(allowed), clock: () => now })();
    const { rows, coverage } = await snapshot(['pi']);
    assert.deepEqual(rows.map((row) => row.name).sort(), ['in-agent-folder', 'in-chosen-folder']);
    assert.deepEqual(rows.map((row) => row.inferred), [2, 2]);
    assert.equal(coverage.find(({ agent }) => agent === 'pi').files, 2);
    assert.deepEqual((await snapshot(['codex'])).rows, []);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('Cindy is found by itself, read with its own permission, and counted once beside its copies', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-cindy-test-'));
  try {
    const now = Date.now();
    const timestamp = new Date(now - 1000).toISOString();
    const rollout = (id, skill) => [
      { type: 'session_meta', payload: { id }, timestamp },
      { type: 'response_item', timestamp, payload: { type: 'function_call', name: 'skill', arguments: JSON.stringify({ name: skill }), call_id: `${id}-call` } },
    ].map(JSON.stringify).join('\n');
    const agy = JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: timestamp, step_index: 3,
      tool_calls: [{ name: 'read_file', args: { Path: '/skills/cindy-agy/SKILL.md' } }] });
    const [cindy, global] = cindyFolders(home);
    const account = (owner, session) => join(cindy, 'owners', owner, 'plugin-engine-accounts/_root__cindy-antigravity-acp/agy', session,
      '.gemini/antigravity-cli/brain/talk/.system_generated/logs/transcript_full.jsonl');
    const snapshot = (allowed, readCustom) => createCollector({ home, configDir: join(home, 'config'), readCustom,
      canRead: async () => new Set(allowed), clock: () => now })();
    assert.equal((await snapshot(['cindy'])).origins.some(({ id }) => id === 'cindy'), false);

    await Promise.all([
      write(join(home, '.codex/sessions/own.jsonl'), rollout('own', 'own-codex')),
      write(join(cindy, 'codex-home/sessions/2026/a.jsonl'), rollout('a', 'cindy-codex')),
      write(join(cindy, 'codex-home/archived_sessions/b.jsonl'), rollout('b', 'cindy-archived')),
      write(join(cindy, 'codex-accounts/openai/second/sessions/c.jsonl'), rollout('c', 'cindy-second-account')),
      write(join(global, 'codex-home/sessions/d.jsonl'), rollout('d', 'cindy-global')),
      write(join(cindy, 'pi-agent-home/sessions/--work--/e.jsonl'), piSession('e', 'cindy-pi', timestamp)),
      write(join(cindy, 'pi-agent-home/sessions/imported/f.jsonl'), piSession('f', 'cindy-imported', timestamp)),
      write(join(cindy, 'pi-agent-home/runtime/pi-subagent-runs/e/run/sessions/g.jsonl'), piSession('g', 'cindy-pi-subagent', timestamp)),
      write(account('one', 's1'), agy),
      write(account('two', 's2'), agy),
    ]);
    const all = ['cindy-agy', 'cindy-archived', 'cindy-codex', 'cindy-global', 'cindy-pi', 'cindy-pi-subagent', 'cindy-second-account'];
    const granted = await snapshot(['cindy']);
    assert.deepEqual(granted.rows.map((row) => row.name).sort(), all);
    const [day] = Object.values(granted.rows.find((row) => row.name === 'cindy-agy').days);
    assert.equal(day.agy.origins.cindy.inferred, 1);
    const files = Object.fromEntries(granted.coverage.map(({ agent, enabled, origins }) => [agent, [enabled, origins.local.files, origins.cindy.files]]));
    assert.deepEqual([files.codex, files.pi, files.agy, files.claude], [[true, 0, 4], [true, 0, 2], [true, 0, 2], [false, 0, 0]]);

    const refused = await snapshot(['codex', 'pi', 'agy']);
    assert.deepEqual(refused.rows.map((row) => row.name), ['own-codex']);
    assert.equal(refused.origins.find(({ id }) => id === 'cindy').denied, true);
    assert.equal(refused.coverage.reduce((sum, { origins }) => sum + origins.cindy.files, 0), 0);

    const added = await snapshot(['codex', 'cindy'], async () => [{ id: 'custom-one', label: 'codex-home', path: join(cindy, 'codex-home') }]);
    assert.deepEqual(Object.keys(Object.values(added.rows.find((row) => row.name === 'cindy-codex').days)[0].codex.origins), ['cindy']);
    const directories = createDirectories({ home, file: join(home, 'config/sources.json') });
    for (const path of [cindy, join(cindy, 'codex-home'), join(cindy, 'pi-agent-home')]) {
      await assert.rejects(directories.change({ type: 'add', path }), /Cindy 已作为内置来源/u);
    }
  } finally {
    await rm(home, { recursive: true });
  }
});

test('Cindy keeps its data in the config folder of each system', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const on = (value) => {
    Object.defineProperty(process, 'platform', { ...platform, value });
    return cindyFolders('/me').map((path) => path.replaceAll('\\', '/'));
  };
  try {
    assert.deepEqual(on('darwin'), ['/me/Library/Application Support/Cindy', '/me/Library/Application Support/CindyGlobal']);
    assert.deepEqual(on('linux'), ['/me/.config/Cindy', '/me/.config/CindyGlobal']);
    assert.deepEqual(on('win32'), ['/me/AppData/Roaming/Cindy', '/me/AppData/Roaming/CindyGlobal']);
    process.env.APPDATA = '/roaming';
    process.env.XDG_CONFIG_HOME = '/xdg';
    assert.deepEqual([on('win32')[0], on('linux')[0]], ['/roaming/Cindy', '/xdg/Cindy']);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    delete process.env.APPDATA;
    delete process.env.XDG_CONFIG_HOME;
  }
});

test('a Pi agent folder added by hand is read as Pi, not as Codex', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-pi-custom-test-'));
  try {
    const now = Date.now();
    const folder = join(home, 'other/.pi/agent');
    await write(join(folder, 'sessions/--work--/one.jsonl'), piSession('added', 'added-pi', new Date(now - 1000).toISOString()));
    const directories = createDirectories({ home, file: join(home, 'settings/sources.json') });
    const [entry] = await directories.change({ type: 'add', path: folder });
    const { rows, coverage } = await createCollector({ home, configDir: join(home, 'settings'), readCustom: directories.read,
      canRead: async () => new Set(['pi', 'codex']), clock: () => now })();
    assert.deepEqual(rows.map((row) => row.name), ['added-pi']);
    assert.deepEqual(coverage.map(({ agent, origins }) => [agent, origins[entry.id].files]).filter(([, count]) => count), [['pi', 1]]);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('a line is read whole when its text holds a Unicode line separator', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-separator-test-'));
  try {
    const now = Date.now();
    const call = (id, skill, text) => JSON.stringify({ type: 'assistant', timestamp: new Date(now - 1000).toISOString(), sessionId: 'one',
      message: { content: [{ type: 'text', text }, { type: 'tool_use', id, name: 'Skill', input: { skill } }] } });
    // The second line is longer than one chunk of the file, so it spans two.
    const lines = [call('a', 'separated', 'one\u2028two\u2029three'), call('b', 'long-line', '长'.repeat(60_000)), call('c', 'last-line', '')];
    assert.match(lines[0], /\u2028/u);
    await write(join(home, '.claude/projects/work/one.jsonl'), lines.join('\r\n'));
    const { rows, coverage } = await createCollector({ home, configDir: join(home, 'config'),
      canRead: async () => new Set(['claude']), clock: () => now })();
    assert.deepEqual(rows.map((row) => row.name).sort(), ['last-line', 'long-line', 'separated']);
    assert.equal(coverage.find(({ agent }) => agent === 'claude').skipped, 0);
  } finally {
    await rm(home, { recursive: true });
  }
});
