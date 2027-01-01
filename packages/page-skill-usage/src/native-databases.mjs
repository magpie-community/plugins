import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { readSkillTool } from './statistics.mjs';

const exec = promisify(execFile);

async function exists(path) {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function query(path, sql) {
  if (globalThis.Bun) {
    const { Database } = await import('bun:sqlite');
    const db = new Database(path, { readonly: true });
    try {
      return db.query(sql).all();
    } finally {
      db.close();
    }
  }
  const { stdout } = await exec('sqlite3', ['-readonly', '-json', path, sql], {
    timeout: 10_000, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.trim() ? JSON.parse(stdout) : [];
}

export async function openResearchSessions(file) {
  if (!await exists(file)) return new Set();
  const tables = await query(file,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('chat_sessions','chat_messages')");
  const select = [];
  for (const { name } of tables) {
    if (name === 'chat_sessions') select.push('SELECT native_session_id AS id FROM chat_sessions WHERE native_session_id IS NOT NULL');
    if (name === 'chat_messages') {
      select.push('SELECT base_native_session_id AS id FROM chat_messages WHERE base_native_session_id IS NOT NULL');
      select.push('SELECT result_native_session_id AS id FROM chat_messages WHERE result_native_session_id IS NOT NULL');
    }
  }
  if (!select.length) return new Set();
  return new Set((await query(file, select.join(' UNION '))).map(({ id }) => id).filter(Boolean));
}

const partQueries = {
  session_part: { id: 'call_id', name: '$.name', tool: "type='tool'" },
  part: { id: 'id', name: '$.tool', tool: "json_extract(data,'$.type')='tool'" },
};

export async function readOpenCode(file, origin, minTime, openResearchIds) {
  if (!await exists(file)) return null;
  const tables = await query(file,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_part','part')");
  const logs = new Map();
  for (const { name: table } of tables) {
    const { id, name, tool } = partQueries[table];
    // Select only tool names, call identifiers and tool inputs. Outputs and chat text stay in SQLite.
    const rows = await query(file, `
      SELECT session_id AS session, time_created AS time, ${id} AS id,
             json_extract(data,'${name}') AS name, json_extract(data,'$.state.input') AS input
      FROM ${table}
      WHERE time_created >= ${Math.trunc(minTime)}
        AND CASE WHEN json_valid(data) THEN
          ${tool} AND COALESCE(json_extract(data,'$.state.status'), '') NOT IN ('error','failed','pending')
          AND (lower(json_extract(data,'${name}')) IN ('skill','activate_skill','get_skill')
               OR lower(json_extract(data,'${name}')) GLOB '*_get_skill'
               OR json_extract(data,'$.state.input') LIKE '%SKILL.md%')
        ELSE 0 END
    `);
    for (const row of rows) {
      const events = readSkillTool(row.name, row.input, row.id);
      if (!events.length || !row.session || !Number.isFinite(row.time)) continue;
      if (!logs.has(row.session)) {
        logs.set(row.session, {
          agent: 'opencode', session: row.session,
          origin: openResearchIds.has(row.session) ? 'openresearch' : origin, events: [],
        });
      }
      for (const event of events) logs.get(row.session).events.push({ ...event, time: row.time });
    }
  }
  return { logs: Array.from(logs.values()), supported: tables.length > 0 };
}
