import assert from 'node:assert/strict';
import test from 'node:test';
import { readLog, summarize } from '../src/statistics.mjs';

const first = '2026-12-15T01:00:00Z';
const second = '2026-12-16T01:00:00Z';
const name = 'blast-radius';
const event = (type, payload, timestamp = first) => ({ type, payload, timestamp });
const claude = (role, content, timestamp = first) => ({ type: role, timestamp, message: { role, content } });

test('Codex counts explicit injection once and ignores mentions, writes and failed read commands', () => {
  const read = (command, call_id) => event('response_item', {
    type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command }), call_id,
  });
  const rows = [
    event('session_meta', { id: 'codex-one' }),
    event('event_msg', { type: 'user_message', message: 'check $blast-radius please' }),
    event('response_item', { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: '<skill>\n<name>blast-radius</name>\n</skill>' }] }),
    read('cat /root/.codex/skills/blast-radius/SKILL.md', 'read1'),
    read('echo /root/.codex/skills/unused/SKILL.md', 'echo'),
    read("echo 'example; cat /root/.codex/skills/unused/SKILL.md; end'", 'quoted-example'),
    read('cat <<EXAMPLE\ncat /root/.codex/skills/unused/SKILL.md\nEXAMPLE', 'heredoc-example'),
    read('cat > /root/.codex/skills/unused/SKILL.md', 'write'),
    read('sed -i s/a/b/ /root/.codex/skills/unused/SKILL.md', 'edit'),
    read('cat /root/.codex/skills/unused/SKILL.md', 'failed'),
    event('response_item', { type: 'function_call_output', call_id: 'failed', output: 'Process exited with code 1\nno such file' }),
    read('cd /root && cat .codex/skills/unslop/SKILL.md', 'read2'),
    read('sed -n \'2,20p\' /root/.codex/skills/unslop/SKILL.md', 'read3'),
  ];
  const log = readLog('codex', 'fallback', rows);
  const result = summarize([log, log], new Set([name, 'unslop', 'unused']));
  assert.deepEqual(result.rows.map(({ name, manual, invoked, inferred }) => [name, manual, invoked, inferred]),
    [[name, 1, 0, 0], ['unslop', 0, 0, 1], ['unused', 0, 0, 0]]);
  assert.equal(result.rows[0].agents.codex, 1);
});

test('Claude counts manual and nested calls separately, omits bare mentions and deduplicates reads per day', () => {
  const step = (id, skill) => ({ type: 'tool_use', name: 'Skill', input: { skill }, id });
  const read = { type: 'tool_use', name: 'Read', input: { file_path: '/root/.claude/skills/how/SKILL.md' } };
  const log = readLog('claude', 'claude-one', [
    claude('user', '<command-message>blast-radius</command-message>\n<command-name>/blast-radius</command-name>'),
    claude('assistant', [step('call-1', 'unslop'), read]),
    claude('assistant', [step('call-1', 'unslop'), step('call-2', 'unslop'), read]),
    claude('user', 'explaining the <command-name>/how</command-name> tag'),
    claude('assistant', [read], second),
  ]);
  const result = summarize([log], new Set([name, 'how', 'unslop']));
  assert.deepEqual(result.rows.map(({ name, manual, invoked, inferred }) => [name, manual, invoked, inferred]),
    [['unslop', 0, 2, 0], [name, 1, 0, 0], ['how', 0, 0, 2]]);
});

test('Codex recovers successful native command reads and ignores failures, mentions and writes', () => {
  const finished = (id, command, parsed_cmd = [], exit_code = 0) => event('event_msg', {
    type: 'item_completed',
    item: { type: 'CommandExecution', id, command: ['/usr/bin/zsh', '-lc', command], parsed_cmd, exit_code,
      status: exit_code === 0 ? 'completed' : 'failed' },
  });
  const rows = [
    finished('native', 'cat .codex/skills/from-native/SKILL.md', [
      { type: 'read', path: '.codex/skills/from-native/SKILL.md' },
    ]),
    finished('unknown', 'head -40 .codex/skills/from-shell/SKILL.md', [{ type: 'unknown' }]),
    finished('duplicate', 'cat .codex/skills/from-native/SKILL.md'),
    finished('rtk', 'rtk bypass cat .codex/skills/from-rtk/SKILL.md'),
    finished('rtk-direct', 'rtk read .codex/skills/from-rtk/SKILL.md'),
    finished('failed', 'cat .codex/skills/missing/SKILL.md', [{ type: 'read', path: '.codex/skills/missing/SKILL.md' }], 1),
    finished('write', 'cat notes > .codex/skills/generated/SKILL.md'),
    finished('mention', "echo 'cat .codex/skills/mentioned/SKILL.md'"),
  ];
  const { rows: skills } = summarize([readLog('codex', 'native-codex', rows)], new Set());
  assert.deepEqual(skills.map(({ name, inferred }) => [name, inferred]), [['from-native', 1], ['from-rtk', 1], ['from-shell', 1]]);
});

test('Codex counts inferred reads per native turn and prefers an invocation only within the same turn', () => {
  const rows = [];
  for (const [index, turn] of ['first-turn', 'second-turn', 'third-turn'].entries()) {
    const timestamp = new Date(Date.parse(first) + index * 60_000).toISOString();
    rows.push({ ...event('event_msg', { type: 'task_started', turn_id: turn }), timestamp });
    for (const id of ['first-read', 'second-read']) {
      rows.push(event('event_msg', { type: 'item_completed', turn_id: turn, item: {
        type: 'CommandExecution', id: `${turn}-${id}`, status: 'completed', exit_code: 0,
        parsed_cmd: [{ type: 'read', path: '/fixture/toolbox/quality-review/SKILL.md' }],
      } }, timestamp));
    }
    if (turn === 'second-turn') {
      rows.push(event('response_item', { type: 'skill_invocation', skill_name: 'quality-review', id: 'explicit' }, timestamp));
    }
  }
  const log = readLog('codex', 'native-turns', rows);
  const { rows: [skill] } = summarize([log, log], new Set());
  assert.equal(skill.name, 'quality-review');
  assert.deepEqual([skill.invoked, skill.inferred], [1, 2]);
});

test('Antigravity counts actual tool inputs and keeps activation separate from reads', () => {
  const row = (step_index, tool_calls) => ({ type: 'PLANNER_RESPONSE', step_index, created_at: first, tool_calls });
  const log = readLog('agy', 'agy-one', [
    row(4, [{ name: 'activate_skill', args: { Name: 'how' } }]),
    row(5, [{ name: 'read_file', args: { Path: '/root/.gemini/config/skills/how/SKILL.md' } }]),
    row(6, [{ name: 'mcp_fast-tools_fast_read_slices', args: { reads: [{ path: '/root/.gemini/config/skills/arena/SKILL.md' }] } }]),
    { type: 'USER_INPUT', created_at: first, content: 'show skill how' },
  ]);
  const { rows } = summarize([log], new Set());
  assert.deepEqual(rows.map(({ name, invoked, inferred }) => [name, invoked, inferred]),
    [['how', 1, 0], ['arena', 0, 1]]);
});

test('Antigravity separates successful file reads carried by different user turns', () => {
  const rows = [1, 10].flatMap((step_index) => [
    { type: 'USER_INPUT', step_index, created_at: first },
    { type: 'PLANNER_RESPONSE', step_index: step_index + 1, created_at: first,
      tool_call: { name: 'read_file', args: { Path: 'C:\\agent bundles\\release-notes\\SKILL.md' } } },
    { type: 'PLANNER_RESPONSE', step_index: step_index + 2, created_at: first,
      tool_call: { name: 'read_file', args: { Path: 'C:\\agent bundles\\release-notes\\SKILL.md' } } },
  ]);
  const { rows: [skill] } = summarize([readLog('agy', 'native-agy-turns', rows)], new Set());
  assert.equal(skill.name, 'release-notes');
  assert.equal(skill.inferred, 2);
});

test('Pi counts skill commands, reads and a script\'s own calls, and leaves out failures, lists of skills and forked copies', () => {
  const path = (skill) => `/root/.pi/agent/skills/${skill}/SKILL.md`;
  const message = (id, content, timestamp = second) => ({ type: 'message', id, timestamp, message: content });
  const call = (id, tool, args) => ({ type: 'toolCall', id, name: tool, arguments: args });
  const result = (toolCallId, extra = {}) => ({ role: 'toolResult', toolCallId, isError: false, content: [], ...extra });
  const rows = [
    { type: 'session', version: 3, id: 'pi-one', timestamp: second, cwd: '/root', parentSession: '/root/parent.jsonl' },
    message('copied', { role: 'assistant', content: [call('c0', 'read', { path: path('from-parent') })] }, first),
    message('system', { role: 'system', content: `Skills: ${path('listed')}` }),
    message('u1', { role: 'user', content: [{ type: 'text',
      text: `<skill name="${name}" location="${path(name)}">\nReferences are relative to it.\n</skill>\n\nlook here` }] }),
    message('a1', { role: 'assistant', content: [call('c1', 'read', { path: path(name) }), call('c2', 'bash', { command: `cat ${path('unslop')}` })] }),
    message('r2', result('c2')),
    message('u2', { role: 'user', content: `what does <skill name="mentioned" location="x"> do in ${path('mentioned')}?` }),
    message('a2', { role: 'assistant', content: [
      call('c3', 'read', { path: path('missing') }), call('c4', 'edit', { path: path('edited') }),
      call('c5', 'codemode', { code: `await tools.read({ path: '${path('in-script-text')}' })` }),
      call('c6', 'read', { path: String.raw`C:\Users\me\skills\on-windows\SKILL.md` }),
    ] }),
    message('r3', result('c3', { isError: true })),
    message('r5', result('c5', { nestedCalls: { complete: true, calls: [
      { id: 'c5/1', name: 'read', status: 'ok', arguments: { path: path('from-script') } },
      { id: 'c5/2', name: 'read', status: 'error', arguments: { path: path('failed-in-script') } },
    ] } })),
  ];
  const log = readLog('pi', 'fallback', rows);
  assert.equal(log.session, 'pi-one');
  const counts = summarize([log, log], new Set()).rows.map(({ name, manual, invoked, inferred }) => [name, manual, invoked, inferred]);
  assert.deepEqual(counts.sort(([a], [b]) => a.localeCompare(b)),
    [[name, 1, 0, 0], ['from-script', 0, 0, 1], ['on-windows', 0, 0, 1], ['unslop', 0, 0, 1]]);
});
