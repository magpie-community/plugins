import { readFileSync, watchFile, unwatchFile } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDirectory = fileURLToPath(new URL('../../', import.meta.url));
const configFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie', 'plugins.json');
function directoryKey(path) {
  const canonical = normalize(resolve(path));
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function watchRegistration(onRemoved, {file = configFile(), directory = packageDirectory, interval = 400} = {}) {
  const key = directoryKey(directory);
  function active() {
    const list = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(list.plugins)) return undefined;
    return list.plugins.some(entry => typeof entry?.spec === 'string' && isAbsolute(entry.spec)
      && directoryKey(entry.spec) === key && entry.off !== true);
  }
  try { if (active() !== true) return () => {}; }
  catch { return () => {}; }

  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    unwatchFile(file, changed);
  }
  function changed() {
    try {
      if (active() !== false) return;
    } catch (error) {
      if (error.code !== 'ENOENT') return;
    }
    stop();
    onRemoved();
  }
  watchFile(file, {interval, persistent:false}, changed);
  changed();
  return stop;
}
