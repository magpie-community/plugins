import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

export const agentIds = ['codex', 'claude', 'pi', 'opencode', 'agy', 'antigravity'];
const transcriptFolders = {
  codex: ['sessions', 'archived_sessions', 'subagents'],
  claude: ['projects', 'subagents'],
};

export async function jsonFile(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export async function list(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function directory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

export async function* files(root, accept, skip = []) {
  for (const entry of await list(root)) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && !['node_modules', '.git', 'worktrees', ...skip].includes(entry.name)) {
      yield* files(path, accept, skip);
    }
    if (entry.isFile() && accept(entry.name)) yield path;
  }
}

export async function* antigravityLogs(brain) {
  for (const entry of await list(brain)) {
    if (!entry.isDirectory()) continue;
    const folder = join(brain, entry.name, '.system_generated', 'logs');
    const entries = await list(folder);
    const complete = ['transcript_full.jsonl', 'transcript.jsonl'].find((name) =>
      entries.some((item) => item.isFile() && item.name === name));
    if (complete) {
      yield [join(folder, complete), entry.name];
      continue;
    }
    for (const type of ['transcript_full', 'transcript']) {
      for await (const path of files(join(folder, 'chunks', type), (name) => name.endsWith('.jsonl'))) {
        yield [path, entry.name];
      }
    }
  }
}

const expand = (path, home) => /^~(?=$|[\\/])/u.test(path) ? join(home, path.slice(1)) : path;

// Pi keeps its sessions in its agent folder, and in the one folder its variable or settings name.
async function piSessions(home) {
  const agent = expand(process.env.PI_CODING_AGENT_DIR || join(home, '.pi/agent'), home);
  const settings = await jsonFile(join(agent, 'settings.json'), {}).catch(() => ({}));
  const chosen = process.env.PI_CODING_AGENT_SESSION_DIR || settings?.sessionDir;
  const roots = [join(agent, 'sessions')];
  if (typeof chosen === 'string' && isAbsolute(expand(chosen, home))) roots.push(expand(chosen, home));
  return Array.from(new Set(roots));
}

export async function nativeHome(home) {
  const data = process.env.XDG_DATA_HOME || join(home, '.local/share');
  return {
    id: 'local', label: 'Agent 默认目录',
    codex: [process.env.CODEX_HOME || join(home, '.codex')],
    claude: [process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')],
    pi: await piSessions(home),
    opencode: [isAbsolute(process.env.OPENCODE_DB || '')
      ? process.env.OPENCODE_DB : join(data, 'opencode', process.env.OPENCODE_DB || 'opencode.db')],
    agy: [join(home, '.gemini/antigravity-cli/brain')],
    antigravity: ['antigravity', 'antigravity-ide'].map((client) => join(home, '.gemini', client, 'brain')),
  };
}

export async function openResearchHome(home) {
  if (process.env.ORX_DATA_DIR) return process.env.ORX_DATA_DIR;
  const config = process.env.XDG_CONFIG_HOME || join(home, '.config');
  const settings = await jsonFile(join(config, 'openresearch/settings.json'), {});
  if (typeof settings.dataDir === 'string' && isAbsolute(settings.dataDir)) return settings.dataDir;
  return join(process.env.XDG_DATA_HOME || join(home, '.local/share'), 'openresearch');
}

export function openResearchProfile(home) {
  const agents = join(home, 'agents');
  return {
    id: 'openresearch', label: 'OpenResearch',
    codex: [join(agents, 'codex')], claude: [join(agents, 'claude')], pi: [],
    opencode: [join(agents, 'opencode/opencode.db')],
    agy: [join(agents, 'antigravity-cli/brain'), join(agents, 'agy/brain')],
    antigravity: [join(agents, 'antigravity/brain'), join(agents, 'antigravity-ide/brain')],
  };
}

// Cindy's data folders, and those of its global build.
export function cindyFolders(home) {
  const config = process.platform === 'darwin' ? join(home, 'Library/Application Support')
    : process.platform === 'win32' ? process.env.APPDATA || join(home, 'AppData/Roaming')
      : process.env.XDG_CONFIG_HOME || join(home, '.config');
  return ['Cindy', 'CindyGlobal'].map((name) => join(config, name));
}

async function folders(path) {
  return (await list(path)).filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
}

const present = async (paths) => {
  const found = await Promise.all(paths.map(directory));
  return paths.filter((_, index) => found[index]);
};

// Cindy runs Codex, Pi and Antigravity in homes of its own, one for each account signed in there.
// Its Claude Code writes to the user's own ~/.claude. Null without any such home.
export async function cindyProfile(home) {
  const profile = { id: 'cindy', label: 'Cindy', permission: 'cindy', codex: [], claude: [], pi: [], opencode: [], agy: [], antigravity: [] };
  for (const cindy of cindyFolders(home)) {
    const codexAccounts = (await Promise.all((await folders(join(cindy, 'codex-accounts'))).map(folders))).flat();
    const agyAccounts = (await Promise.all((await folders(join(cindy, 'owners'))).map((owner) =>
      folders(join(owner, 'plugin-engine-accounts/_root__cindy-antigravity-acp/agy'))))).flat();
    profile.codex.push(...await present([join(cindy, 'codex-home'), ...codexAccounts]));
    profile.pi.push(...await present([join(cindy, 'pi-agent-home/sessions'), join(cindy, 'pi-agent-home/runtime/pi-subagent-runs')]));
    profile.agy.push(...await present(agyAccounts.map((account) => join(account, '.gemini/antigravity-cli/brain'))));
  }
  return agentIds.some((agent) => profile[agent].length) ? profile : null;
}

export async function customProfile({ id, path, label }) {
  const roots = [path, join(path, 'agents')];
  const homeCandidates = (names) => roots.flatMap((root) => names.map((name) => join(root, name)));
  const rootEntries = await list(path);
  const has = (name) => rootEntries.some((entry) => entry.name === name);
  const rootName = basename(path).toLowerCase();
  const candidates = {
    codex: homeCandidates(['codex', '.codex']),
    claude: homeCandidates(['claude', '.claude']),
    pi: homeCandidates(['pi', 'pi/agent', '.pi/agent', 'pi-agent-home']),
    opencode: homeCandidates(['opencode', '.local/share/opencode']),
    agy: homeCandidates(['agy/brain', 'antigravity-cli/brain', '.gemini/antigravity-cli/brain']),
    antigravity: homeCandidates(['antigravity/brain', 'antigravity-ide/brain', '.gemini/antigravity/brain', '.gemini/antigravity-ide/brain']),
  };
  const isPi = rootName === 'pi-agent-home' || (rootName === 'agent' && ['pi', '.pi'].includes(basename(dirname(path)).toLowerCase()));
  if (isPi) candidates.pi.unshift(path);
  else if (has('sessions') || has('archived_sessions')) candidates.codex.unshift(path);
  if (has('projects')) candidates.claude.unshift(path);
  const client = rootName.replace(/^\./u, '');
  if ((client === 'codex' || client === 'claude') && has('subagents')) candidates[client].unshift(path);
  if (has('opencode.db')) candidates.opencode.unshift(path);
  if (has('brain')) candidates[rootName === 'antigravity' || rootName === 'antigravity-ide' ? 'antigravity' : 'agy'].unshift(join(path, 'brain'));
  if (rootName === 'brain') candidates[basename(join(path, '..')) === 'antigravity-cli' ? 'agy' : 'antigravity'].unshift(path);

  const predicates = {
    codex: async (root) => (await Promise.all(transcriptFolders.codex.map((name) => directory(join(root, name))))).some(Boolean),
    claude: async (root) => (await Promise.all(transcriptFolders.claude.map((name) => directory(join(root, name))))).some(Boolean),
    pi: (root) => directory(join(root, 'sessions')),
    opencode: async (root) => (await list(root)).some((entry) => entry.isFile() && entry.name === 'opencode.db'),
    agy: directory,
    antigravity: directory,
  };
  const result = { id, label, path };
  for (const agent of agentIds) {
    const recognized = await Promise.all(candidates[agent].map(async (root) => await predicates[agent](root) ? root : null));
    result[agent] = Array.from(new Set(recognized.filter(Boolean))).map((root) => agent === 'opencode' ? join(root, 'opencode.db') : agent === 'pi' ? join(root, 'sessions') : root);
  }
  return result;
}

export async function* sessionFiles(agent, roots) {
  if (agent === 'agy' || agent === 'antigravity') {
    for (const brain of roots) yield* antigravityLogs(brain);
    return;
  }
  if (agent === 'pi') {
    // Conversations Cindy imported from another agent may be counted there already.
    for (const root of roots) {
      for await (const path of files(root, (name) => name.endsWith('.jsonl'), ['imported'])) yield [path, basename(path, '.jsonl')];
    }
    return;
  }
  for (const root of roots) {
    for (const subfolder of transcriptFolders[agent]) {
      for await (const path of files(join(root, subfolder), (name) => name.endsWith('.jsonl'))) {
        yield [path, basename(path, '.jsonl')];
      }
    }
  }
}
