import { execFile } from 'node:child_process';
import { createReadStream, lstatSync, readlinkSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { dateFormatter, readLog, summarize } from './statistics.mjs';
import { openResearchSessions, readOpenCode } from './native-databases.mjs';
import { agentIds, cindyProfile, customProfile, jsonFile, nativeHome, openResearchHome, openResearchProfile, sessionFiles } from './sources.mjs';

const exec = promisify(execFile);
const days = 86400000;
const relevant = /session_meta|SKILL\.md|\bskill\b|activate_skill|get_skill|skill_invocation|<skill>|<command-name>|\$[\w-]|function_call_output|tool_result/iu;
const turnMarker = /"type"\s*:\s*"(?:turn_context|task_started|task_complete|turn_aborted|USER_INPUT)"/u;
const piMarker = /"type"\s*:\s*"session"|"role"\s*:\s*"user"|"isError"\s*:\s*true/u;

function hostTimeZone() {
  const localtime = '/etc/localtime';
  const runtimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const configured = process.env.TZ?.replace(/^:/u, '');
  const linkedZone = !configured && lstatSync(localtime, { throwIfNoEntry: false })?.isSymbolicLink()
    ? readlinkSync(localtime).split('/zoneinfo/')[1]
    : undefined;
  const zone = configured || linkedZone;
  if (zone === 'Asia/Beijing') return 'Asia/Shanghai';
  return Intl.supportedValuesOf('timeZone').includes(zone) ? zone : runtimeZone;
}

async function sessionPermissions(home) {
  const binaries = [
    process.env.MAGPIE_BIN,
    join(home, '.local/bin/magpie'),
    'magpie',
    '/Applications/magpie.app/Contents/MacOS/magpie',
    '/Applications/Magpie.app/Contents/MacOS/magpie',
  ].filter(Boolean);
  for (const bin of new Set(binaries)) {
    try {
      const { stdout } = await exec(bin, ['sessions', 'read'], { timeout: 30000 });
      return new Set(Array.from(stdout.matchAll(/^\s*on\s+[^\r\n]+\(([\w-]+)\)\s*$/gmu), (match) => match[1]));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error('Magpie CLI unavailable');
}

// readline also breaks a line at U+2028 and U+2029, which a JSON string may hold as they are.
async function* linesOf(stream) {
  let rest = '';
  for await (const chunk of stream) {
    let from = 0;
    for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
      yield rest + chunk.slice(from, end);
      rest = '';
      from = end + 1;
    }
    rest += chunk.slice(from);
  }
  if (rest) yield rest;
}

async function decodeFile(agent, session, file) {
  const rows = [];
  let skipped = 0;
  const marker = agent === 'pi' ? piMarker : turnMarker;
  const stream = createReadStream(file, { encoding: 'utf8' });
  try {
    for await (const line of linesOf(stream)) {
      if (!relevant.test(line) && !marker.test(line)) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // An active client's final line may be incomplete. Include this in coverage.
        skipped++;
      }
    }
  } finally {
    stream.destroy();
  }
  return { log: readLog(agent, session, rows), skipped };
}

function libraryInventory(library) {
  const skills = new Map();
  for (const skill of library.skills ?? []) {
    if (!skill || typeof skill.name !== 'string' || skill.offHere) continue;
    const assigned = Array.from(new Set((skill.agents ?? []).filter((id) => agentIds.includes(id))));
    if (assigned.length) skills.set(skill.name, assigned);
  }
  return skills;
}

function recordReadError(error, agent, coverage) {
  console.warn('[magpie-skill-usage] session read failed', agent, error.code ?? error.name);
  coverage.errors++;
}

async function collectSessionFiles(context, profile, agent, coverage) {
  for await (const [path, session] of sessionFiles(agent, profile[agent])) {
    try {
      const info = await stat(path);
      if (info.mtimeMs < context.start) continue;
      const key = `${agent}:${path}`;
      context.visited.add(key);
      const fingerprint = `${info.ino}:${info.mtimeMs}:${info.size}`;
      if (context.cache.get(key)?.fingerprint !== fingerprint) {
        context.cache.set(key, { ...await decodeFile(agent, session, path), fingerprint });
      }
      const { log, skipped } = context.cache.get(key);
      const origin = context.orxSessions.has(log.session) ? 'openresearch' : profile.id;
      context.logs.push({ ...log, origin });
      coverage.files++;
      coverage.skipped += skipped;
    } catch (error) {
      recordReadError(error, agent, coverage);
    }
  }
}

async function collectDatabaseFiles(context, profile, coverage) {
  for (const path of profile.opencode) {
    try {
      const entry = await readOpenCode(path, profile.id, context.start, context.orxSessions);
      if (!entry) continue;
      if (!entry.supported) {
        coverage.skipped++;
        continue;
      }
      context.logs.push(...entry.logs);
      coverage.files++;
    } catch (error) {
      recordReadError(error, 'opencode', coverage);
    }
  }
}

// What an app such as Cindy keeps goes by the app's own permission, as in Magpie's Sessions.
const readable = (profile, agent, permissions) => permissions.has(profile.permission ?? agent);

async function collectAgent(context, agent, profiles, permissions) {
  const enabled = permissions.has(agent)
    || profiles.some((profile) => profile.permission && profile[agent].length && readable(profile, agent, permissions));
  const row = { agent, enabled, files: 0, errors: 0, skipped: 0, origins: {} };
  for (const profile of profiles) {
    const source = { files: 0, errors: 0, skipped: 0 };
    row.origins[profile.id] = source;
    if (!profile[agent].length || !readable(profile, agent, permissions)) continue;
    try {
      if (agent === 'opencode') await collectDatabaseFiles(context, profile, source);
      else await collectSessionFiles(context, profile, agent, source);
    } catch (error) {
      recordReadError(error, agent, source);
    }
    for (const key of ['files', 'errors', 'skipped']) row[key] += source[key];
  }
  return row;
}

async function attributedSessions(root, permissions) {
  if (![...permissions].some((name) => agentIds.includes(name))) return new Set();
  try {
    return await openResearchSessions(join(root, 'orx.db'));
  } catch (error) {
    console.warn('[magpie-skill-usage] OpenResearch session attribution unavailable', error.code ?? error.name);
    return new Set();
  }
}

async function inspectCindy(home) {
  try {
    return await cindyProfile(home);
  } catch (error) {
    console.warn('[magpie-skill-usage] Cindy source unavailable', error.code ?? error.name);
    return null;
  }
}

async function inspectCustomProfile(entry) {
  try {
    return await customProfile(entry);
  } catch (error) {
    console.warn('[magpie-skill-usage] custom source unavailable', error.code ?? error.name);
    const emptyRoots = Object.fromEntries(agentIds.map((id) => [id, []]));
    return { ...entry, ...emptyRoots, unavailable: true };
  }
}

export function createCollector({
  home = homedir(),
  configDir = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'magpie'),
  openResearchDir,
  readCustom = async () => [],
  canRead = () => sessionPermissions(home),
  clock = Date.now,
  timeZone = hostTimeZone(),
} = {}) {
  const cache = new Map();
  const dates = dateFormatter(timeZone);
  let running;

  async function collect() {
    const now = clock();
    const today = Date.parse(`${dates.format(now)}T00:00:00Z`);
    const firstDay = today - 89 * days;
    const minDay = new Date(firstDay).toISOString().slice(0, 10);
    // A UTC buffer covers local midnight even when it falls on the previous UTC date.
    const start = firstDay - days;
    const [permissions, library, orxRoot, custom] = await Promise.all([
      canRead(), jsonFile(join(configDir, 'library.json'), {}), openResearchDir || openResearchHome(home), readCustom(),
    ]);
    const [native, cindy, ...added] = await Promise.all([nativeHome(home), inspectCindy(home), ...custom.map(inspectCustomProfile)]);
    const profiles = [native, openResearchProfile(orxRoot), cindy, ...added].filter(Boolean);
    const orxSessions = await attributedSessions(orxRoot, permissions);
    const context = { start, cache, visited: new Set(), logs: [], orxSessions };
    const coverage = [];
    for (const agent of agentIds) coverage.push(await collectAgent(context, agent, profiles, permissions));
    for (const key of cache.keys()) if (!context.visited.has(key)) cache.delete(key);
    return {
      generatedAt: now, timeZone,
      coverage, origins: profiles.map(({ id, label, unavailable, permission }) => ({
        id, label, unavailable, denied: permission && !permissions.has(permission) ? true : undefined,
      })),
      ...summarize(context.logs, libraryInventory(library), { minTime: start, maxTime: now, minDay, timeZone }),
    };
  }

  return function snapshot() {
    running ??= collect().finally(() => { running = undefined; });
    return running;
  };
}
