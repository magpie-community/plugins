const skillName = /^[\w][\w.:-]{0,119}$/u;
const skillPath = /(?:^|\/)skills\/([^/\s"'\\]+)\/SKILL\.md$/u;
const readTools = new Set(['read', 'read_file', 'view_file', 'mcp_fast-tools_fast_read_slices']);
const shellTools = new Set(['bash', 'exec_command', 'shell', 'shell_command', 'run_command']);
const readPrograms = new Set(['cat', 'head', 'tail', 'nl', 'less', 'bat', 'sed']);
const slashCommand = /^(?:<command-message>[\s\S]*?<\/command-message>\s*)?<command-name>\s*\/?([\w.:-]+)\s*<\/command-name>/u;
const injection = /^<skill>\s*<name>([\w.:-]+)<\/name>/u;
const dollarSkill = /(?:^|[\s[(])\$([\w][\w.:-]*)(?=$|[\s),!?\]])/gu;

function nameOf(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^\//u, '');
  return skillName.test(name) ? name : null;
}

function pathSkill(path) {
  return typeof path === 'string' ? nameOf(path.replaceAll('\\', '/').match(skillPath)?.[1]) : null;
}

function toolArgs(args) {
  if (typeof args !== 'string') return args ?? {};
  try {
    return JSON.parse(args) ?? {};
  } catch {
    return {};
  }
}

function literalRead(segment) {
  if (/[<>\x60]|\$[({]/u.test(segment)) return [];
  const tokens = segment.trim().matchAll(/"([^"]*)"|'([^']*)'|([^\s]+)/gu);
  const words = Array.from(tokens, (match) => match[1] ?? match[2] ?? match[3]);
  if (words[0] === 'command') words.shift();
  const program = words.shift()?.split('/').at(-1);
  if (!readPrograms.has(program)) return [];
  // sed can write or execute commands. Accept only a literal print range.
  if (program === 'sed' && !/^-n \d+(,\d+)?p$/u.test(words.slice(0, 2).join(' '))) return [];
  return words.map(pathSkill).filter(Boolean);
}

function shellReads(command) {
  if (typeof command !== 'string' || command.includes('<<')) return [];
  // Keep quoted strings and escaped separators together when tokenizing commands.
  const segments = command.matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^"'\\;&|\n])+/gu);
  return Array.from(segments, ([segment]) => segment).flatMap(literalRead);
}

function readPaths(args) {
  const paths = [args.Path, args.path, args.file_path, args.AbsolutePath, args.absolutePath];
  for (const key of ['reads', 'files', 'slices', 'paths', 'requests']) {
    if (!Array.isArray(args[key])) continue;
    for (const entry of args[key]) {
      paths.push(typeof entry === 'string' ? entry : entry?.path ?? entry?.Path ?? entry?.file_path);
    }
  }
  return paths.map(pathSkill).filter(Boolean);
}

export function readSkillTool(name, rawArgs, id) {
  const tool = name?.toLowerCase();
  const args = toolArgs(rawArgs);
  if (tool === 'skill' || tool === 'activate_skill' || tool === 'get_skill' || tool?.endsWith('__get_skill') || tool?.endsWith('_get_skill')) {
    const skill = nameOf(args.skill ?? args.name ?? args.Name ?? args.skill_name ?? args.id);
    return skill ? [{ name: skill, signal: 'invoked', id }] : [];
  }
  let names = [];
  if (readTools.has(tool)) names = readPaths(args);
  if (shellTools.has(tool)) {
    const raw = args.cmd ?? args.command ?? args.Command ?? args.CommandLine;
    names = shellReads(Array.isArray(raw) ? raw.join(' ') : raw);
  }
  // Codex logs JS-mode tool calls as literal script input rather than inner tool events.
  if (tool === 'exec' && typeof rawArgs === 'string') {
    const literal = /tools\.exec_command\(\s*\{\s*cmd\s*:\s*("(?:\\.|[^"\\])*"|'[^']*')/gu;
    for (const match of rawArgs.matchAll(literal)) {
      const command = match[1].startsWith('"') ? toolArgs(match[1]) : match[1].slice(1, -1);
      names.push(...shellReads(command));
    }
  }
  return Array.from(new Set(names), (name) => ({ name, signal: 'inferred', id }));
}

function codexCommandReads(item) {
  if (item?.type !== 'CommandExecution' || item.status !== 'completed' || item.exit_code !== 0) return [];
  const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [];
  const names = parsed.filter((command) => command?.type === 'read').map(({ path }) => pathSkill(path)).filter(Boolean);
  const [program, flags, script] = Array.isArray(item.command) ? item.command : [];
  if (typeof program === 'string' && /(?:^|\/)(?:bash|zsh|sh)$/u.test(program) && (flags === '-lc' || flags === '-c')) {
    names.push(...shellReads(script));
  }
  return Array.from(new Set(names), (name) => ({ name, signal: 'inferred', id: item.id }));
}

function codexSignals(row) {
  const item = row.payload ?? {};
  if (row.type === 'event_msg' && item.type === 'item_completed') return codexCommandReads(item.item);
  if (item.type === 'skill_invocation') {
    return [{ name: nameOf(item.skill_name ?? item.skill?.name ?? item.name), signal: 'invoked', id: item.id }];
  }
  if (item.type === 'function_call' || item.type === 'custom_tool_call') {
    return readSkillTool(item.name, item.arguments ?? item.input, item.call_id);
  }
  const texts = item.type === 'user_message' && row.type === 'event_msg'
    ? [item.message]
    : item.type === 'message' && item.role === 'user' && Array.isArray(item.content)
      ? item.content.map((block) => block.text)
      : [];
  const entries = [];
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    const structured = text.trim().match(injection);
    if (structured) {
      entries.push({ name: nameOf(structured[1]), signal: 'injected' });
      continue;
    }
    for (const match of text.matchAll(dollarSkill)) entries.push({ name: nameOf(match[1]), signal: 'manual' });
  }
  return entries;
}

function claudeSignals(row) {
  const content = row.message?.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  const role = row.message?.role ?? row.type;
  if (role === 'assistant') {
    return blocks.flatMap((block) => block.type === 'tool_use' ? readSkillTool(block.name, block.input, block.id) : []);
  }
  if (role !== 'user') return [];
  return blocks.flatMap((block) => {
    const name = nameOf(typeof block.text === 'string' ? block.text.trim().match(slashCommand)?.[1] : null);
    return name ? [{ name, signal: 'manual', id: row.uuid }] : [];
  });
}

function antigravitySignals(row) {
  const calls = row.tool_calls ?? (row.tool_call ? [row.tool_call] : []);
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call, index) => {
    if (!call || typeof call !== 'object') return [];
    const id = call.id ?? (row.step_index === undefined ? undefined : `${row.step_index}:${index}`);
    return readSkillTool(call.name ?? call.function?.name, call.args ?? call.arguments ?? call.function?.arguments, id);
  });
}

function codexFailure(item) {
  return item?.type === 'function_call_output' && typeof item.output === 'string'
    && /(?:Process exited with code |exit code: )[1-9]\d*/iu.test(item.output);
}

function claudeFailures(row) {
  const content = row.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter((block) => block.type === 'tool_result' && block.is_error).map((block) => block.tool_use_id);
}

export function readLog(agent, fallback, rows) {
  const extract = { codex: codexSignals, claude: claudeSignals, agy: antigravitySignals, antigravity: antigravitySignals }[agent];
  let session = fallback;
  const events = [];
  const failures = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.type === 'session_meta' && typeof row.payload?.id === 'string') session = row.payload.id;
    if (agent === 'claude' && typeof row.sessionId === 'string') session = row.sessionId;
    if (agent === 'codex' && codexFailure(row.payload)) failures.add(row.payload.call_id);
    if (agent === 'claude') for (const id of claudeFailures(row)) failures.add(id);
    const time = Date.parse(row.timestamp ?? row.created_at ?? row.payload?.timestamp ?? '');
    if (!Number.isFinite(time)) continue;
    for (const entry of extract(row)) if (entry.name) events.push({ ...entry, time });
  }
  return {
    agent, session,
    events: events.filter((entry) => !entry.id || !failures.has(entry.id)),
  };
}

const makeCounts = () => ({ manual: 0, invoked: 0, inferred: 0 });

function dateFormatter() {
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function eventBuckets(logs) {
  const sessions = new Map();
  const seen = new Set();
  for (const log of logs) {
    const key = JSON.stringify([log.agent, log.session]);
    const origin = log.origin ?? 'local';
    if (!sessions.has(key)) sessions.set(key, { agent: log.agent, origin, bySkill: new Map() });
    const group = sessions.get(key);
    if (origin === 'openresearch' || (origin === 'local' && group.origin !== 'openresearch')) group.origin = origin;
    const { bySkill } = group;
    for (const event of log.events) {
      const identity = JSON.stringify([key, event.name, event.signal, event.id ?? event.time]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      if (!bySkill.has(event.name)) bySkill.set(event.name, []);
      bySkill.get(event.name).push(event);
    }
  }
  return sessions.values();
}

function coalesce(events, allowManual, dates) {
  const times = [];
  const inferred = new Map();
  const activity = new Set();
  const emitted = [];
  for (const event of events.filter((e) => e.signal === 'manual').sort((a, b) => a.time - b.time)) {
    if (allowManual || events.some((e) => e.signal === 'injected' && Math.abs(e.time - event.time) <= 5000)) {
      if (times.length && event.time - times.at(-1) <= 1500) continue;
      times.push(event.time);
    }
  }
  for (const time of times) emitted.push({ day: dates.format(time), signal: 'manual', time });
  for (const event of events) {
    const day = dates.format(event.time);
    if (event.signal === 'inferred') inferred.set(day, Math.max(event.time, inferred.get(day) ?? 0));
    if (event.signal === 'invoked' || (event.signal === 'injected' && !times.some((time) => Math.abs(time - event.time) <= 5000))) {
      emitted.push({ day, signal: 'invoked', time: event.time });
    }
  }
  for (const { day } of emitted) activity.add(day);
  for (const [day, time] of inferred) if (!activity.has(day)) emitted.push({ day, signal: 'inferred', time });
  return emitted;
}

export function summarize(logs, knownSkills, { minTime = 0, maxTime = Infinity } = {}) {
  const dates = dateFormatter();
  const known = knownSkills instanceof Map ? knownSkills : new Map(Array.from(knownSkills, (name) => [name, []]));
  const rows = new Map();
  function rowFor(name) {
    if (!rows.has(name)) {
      rows.set(name, { name, assigned: known.get(name) ?? [], ...makeCounts(), agents: {}, days: {}, last: null });
    }
    return rows.get(name);
  }
  for (const name of known.keys()) rowFor(name);
  for (const { agent, bySkill, origin } of eventBuckets(logs)) {
    for (const [name, allEvents] of bySkill) {
      const events = allEvents.filter(({ time }) => time >= minTime && time <= maxTime);
      for (const { day, signal, time } of coalesce(events, known.has(name), dates)) {
        const row = rowFor(name);
        row[signal]++;
        row.last = Math.max(row.last ?? 0, time);
        row.agents[agent] = (row.agents[agent] ?? 0) + 1;
        row.days[day] ??= {};
        row.days[day][agent] ??= makeCounts();
        const daily = row.days[day][agent];
        daily[signal]++;
        daily.last = Math.max(daily.last ?? 0, time);
        daily.origins ??= {};
        daily.origins[origin] ??= makeCounts();
        daily.origins[origin][signal]++;
        daily.origins[origin].last = daily.last;
      }
    }
  }
  return {
    rows: Array.from(rows.values()).sort((a, b) =>
      (b.manual + b.invoked) - (a.manual + a.invoked) || b.inferred - a.inferred || a.name.localeCompare(b.name)),
  };
}
