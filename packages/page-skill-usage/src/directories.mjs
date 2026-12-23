import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { agentIds, cindyFolders, customProfile, jsonFile, openResearchHome } from './sources.mjs';

export class DirectoryError extends Error {
  constructor(message, english) {
    super(message);
    this.english = english;
  }
}

async function normalizeDirectory(value, home) {
  if (typeof value !== 'string' || /[\u0000-\u001f]/u.test(value)) throw new DirectoryError('请输入目录路径。', 'Enter a directory path.');
  const text = value.trim();
  const expanded = text.startsWith('~/') ? join(home, text.slice(2)) : text;
  if (!isAbsolute(expanded)) throw new DirectoryError('请输入 Magpie 主机上的绝对路径。', 'Enter an absolute path on the Magpie host.');
  try {
    const canonical = await realpath(expanded);
    if ((await stat(canonical)).isDirectory()) return canonical;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error;
  }
  throw new DirectoryError('该目录不存在或 Magpie 无法读取。', 'The directory is missing or unreadable.');
}

export function createDirectories({
  home = homedir(), file = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'magpie', 'skill-usage-sources.json'),
} = {}) {
  let pending = Promise.resolve();
  const read = () => jsonFile(file, []);

  async function save(roots) {
    await mkdir(dirname(file), { recursive: true });
    const staged = `${file}.${randomUUID()}.tmp`;
    await writeFile(staged, JSON.stringify(roots, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(staged, file);
    return roots;
  }

  async function add(roots, value) {
    const path = await normalizeDirectory(value, home);
    if (roots.some((root) => root.path === path)) throw new DirectoryError('该目录已添加。', 'This directory is already listed.');
    const builtIn = await openResearchHome(home);
    if (path === builtIn || path === join(builtIn, 'agents')) {
      throw new DirectoryError('OpenResearch 已作为内置来源。', 'OpenResearch is already included.');
    }
    for (const folder of cindyFolders(home)) {
      const cindy = await realpath(folder).catch(() => folder);
      if (['', 'codex-home', 'pi-agent-home', 'pi-agent-home/sessions'].some((name) => path === join(cindy, name))) {
        throw new DirectoryError('Cindy 已作为内置来源。', 'Cindy is already included.');
      }
    }
    const leaf = basename(path);
    const label = leaf === 'agents' ? `${basename(dirname(path))}/agents` : leaf;
    const entry = { id: `custom-${randomUUID()}`, label, path };
    const profile = await customProfile(entry);
    if (!agentIds.some((agent) => profile[agent].length)) {
      throw new DirectoryError('目录里没有识别到 Codex、Claude Code、Pi、OpenCode 或 Antigravity 的会话目录。',
        'No Codex, Claude Code, Pi, OpenCode or Antigravity session directory was found.');
    }
    return [...roots, entry];
  }

  function change(action) {
    async function update() {
      const roots = await read();
      if (action?.type === 'add') return save(await add(roots, action.path));
      if (action?.type === 'remove') {
        return save(roots.filter((root) => root.id !== action.id));
      }
      throw new DirectoryError('未知的数据来源操作。', 'Unknown source action.');
    }
    const next = pending.then(update);
    pending = next.then(() => undefined, () => undefined);
    return next;
  }

  return { read, change };
}
