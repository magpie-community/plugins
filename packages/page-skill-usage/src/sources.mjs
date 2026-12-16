import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';

export const agentIds = ['codex', 'claude', 'opencode', 'agy', 'antigravity'];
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

export async function* files(root, accept) {
  for (const entry of await list(root)) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && !['node_modules', '.git', 'worktrees'].includes(entry.name)) {
      yield* files(path, accept);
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

export function nativeHome(home) {
  const data = process.env.XDG_DATA_HOME || join(home, '.local/share');
  return {
    id: 'local', label: 'Agent 默认目录',
    codex: [process.env.CODEX_HOME || join(home, '.codex')],
    claude: [process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')],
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
    codex: [join(agents, 'codex')], claude: [join(agents, 'claude')],
    opencode: [join(agents, 'opencode/opencode.db')],
    agy: [join(agents, 'antigravity-cli/brain'), join(agents, 'agy/brain')],
    antigravity: [join(agents, 'antigravity/brain'), join(agents, 'antigravity-ide/brain')],
  };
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
    opencode: homeCandidates(['opencode', '.local/share/opencode']),
    agy: homeCandidates(['agy/brain', 'antigravity-cli/brain', '.gemini/antigravity-cli/brain']),
    antigravity: homeCandidates(['antigravity/brain', 'antigravity-ide/brain', '.gemini/antigravity/brain', '.gemini/antigravity-ide/brain']),
  };
  if (has('sessions') || has('archived_sessions')) candidates.codex.unshift(path);
  if (has('projects')) candidates.claude.unshift(path);
  const client = rootName.replace(/^\./u, '');
  if ((client === 'codex' || client === 'claude') && has('subagents')) candidates[client].unshift(path);
  if (has('opencode.db')) candidates.opencode.unshift(path);
  if (has('brain')) candidates[rootName === 'antigravity' || rootName === 'antigravity-ide' ? 'antigravity' : 'agy'].unshift(join(path, 'brain'));
  if (rootName === 'brain') candidates[basename(join(path, '..')) === 'antigravity-cli' ? 'agy' : 'antigravity'].unshift(path);

  const predicates = {
    codex: async (root) => (await Promise.all(transcriptFolders.codex.map((name) => directory(join(root, name))))).some(Boolean),
    claude: async (root) => (await Promise.all(transcriptFolders.claude.map((name) => directory(join(root, name))))).some(Boolean),
    opencode: async (root) => (await list(root)).some((entry) => entry.isFile() && entry.name === 'opencode.db'),
    agy: directory,
    antigravity: directory,
  };
  const result = { id, label, path };
  for (const agent of agentIds) {
    const recognized = await Promise.all(candidates[agent].map(async (root) => await predicates[agent](root) ? root : null));
    result[agent] = Array.from(new Set(recognized.filter(Boolean))).map((root) => agent === 'opencode' ? join(root, 'opencode.db') : root);
  }
  return result;
}

export async function* sessionFiles(agent, roots) {
  if (agent === 'agy' || agent === 'antigravity') {
    for (const brain of roots) yield* antigravityLogs(brain);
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
