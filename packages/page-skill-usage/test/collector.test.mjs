import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createCollector } from '../src/collector.mjs';
import { createDirectories } from '../src/directories.mjs';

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
    { type: 'response_item', payload: { type: 'skill_invocation', skill_name: 'from-native' }, timestamp },
  ].map(JSON.stringify).join('\n');
  const tmpSettings = join(home, 'config');
  try {
    await Promise.all([
      write(join(home, '.codex/sessions/2026/rollout.jsonl'), rollout),
      write(join(openResearchDir, 'agents/codex/sessions/2026/copied-rollout.jsonl'), rollout),
      write(join(tmpSettings, 'library.json'), '{}'),
      mkdir(join(openResearchDir, 'agents/opencode'), { recursive: true }),
    ]);
    const db = join(openResearchDir, 'agents/opencode/opencode.db');
    execFileSync('sqlite3', [db, `
      CREATE TABLE session_part (session_id TEXT, time_created INT, type TEXT, call_id TEXT, data TEXT);
      INSERT INTO session_part VALUES ('open-id', ${now - 1000}, 'tool', 'call-id',
        '{"name":"skill","state":{"status":"completed","input":{"id":"from-opencode"}}}');
    `]);
    const snapshot = createCollector({ home, openResearchDir, configDir: tmpSettings,
      canRead: async () => new Set(['codex', 'opencode']), clock: () => now });
    const result = await snapshot();
    const codex = result.rows.find((r) => r.name === 'from-native');
    const openCode = result.rows.find((r) => r.name === 'from-opencode');
    assert.equal(codex.invoked, 1);
    assert.equal(Object.values(codex.days)[0].codex.origins.openresearch.invoked, 1);
    assert.equal(Object.values(codex.days)[0].codex.origins.local, undefined);
    assert.equal(Object.values(openCode.days)[0].opencode.origins.openresearch.invoked, 1);
    assert.equal(result.coverage.find((row) => row.agent === 'codex').origins.openresearch.files, 1);
  } finally {
    await rm(home, { recursive: true });
  }
});

test('a custom agents directory is recognized, persisted, and can be removed without touching its logs', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skill-usage-custom-test-'));
  try {
    const agents = join(home, 'alternate/agents');
    const log = join(agents, 'claude/projects/project/session.jsonl');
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
