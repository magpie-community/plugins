// Atomic transactions, backup journals, rollback, ACL hardening, and surgical
// JSON/JSONC/YAML editing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
import { parseDocument } from 'yaml';
import { parse as parseToml } from 'smol-toml';

export const hash = x => crypto.createHash('sha256').update(x ?? '<absent>').digest('hex');

export const stable = x => JSON.stringify(x, function (_k, v) {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
});

export const equal = (a, b) => stable(a) === stable(b);

export const get = (o, keys) => keys.reduce((v, k) => v?.[k], o);

function plainConfig(value) {
  if (Array.isArray(value)) return value.map(plainConfig);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainConfig(v)]));
  }
  return value;
}

export function read(file) {
  try { return fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

export function parse(text, format) {
  text = text?.toString('utf8').replace(/^\uFEFF/, '') ?? '';
  try {
    if (format === 'text') return text;
    if (format === 'toml') return plainConfig(parseToml(text));
    if (format === 'yaml') {
      const doc = parseDocument(text, { uniqueKeys: true });
      if (doc.errors.length) throw new Error();
      return doc.toJS({ maxAliasCount: 20 }) ?? {};
    }
    const errors = [];
    const obj = parseJsonc(text || '{}', errors, { allowTrailingComma: true });
    if (errors.length) throw new Error();
    return obj;
  } catch {
    throw new Error(`Invalid ${format} document (contents suppressed)`);
  }
}

export function render(before, format, operations) {
  let text = before?.toString('utf8') ?? (format === 'json' ? '{}\n' : '');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  text = text.replace(/^\uFEFF/, '');
  if (format === 'json' && !text.trim()) text = '{}\n';
  const original = parse(text, format);
  const edits = operations.filter(op =>
    op.remove ? get(original, op.keys) !== undefined : !equal(get(original, op.keys), op.value),
  );
  if (!edits.length) return before;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  if (format === 'yaml') {
    const doc = parseDocument(text);
    for (const op of edits) op.remove ? doc.deleteIn(op.keys) : doc.setIn(op.keys, op.value);
    text = doc.toString({ lineWidth: 0 }).replace(/\r?\n/g, eol);
  } else {
    for (const op of edits) {
      text = applyEdits(
        text,
        modify(text || '{}', op.keys, op.remove ? undefined : op.value, {
          formattingOptions: { insertSpaces: true, tabSize: 2, eol },
        }),
      );
    }
  }
  const actual = parse(text, format);
  const expected = structuredClone(original);
  for (const { keys, value, remove } of edits) {
    let o = expected;
    for (const key of keys.slice(0, -1)) o = o[key] ??= {};
    if (remove) delete o[keys.at(-1)];
    else o[keys.at(-1)] = value;
  }
  if (!equal(actual, expected)) throw new Error('Writer changed an unowned field; refusing output');
  return Buffer.from(bom + text);
}

const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const SYSTEM_SID = 'S-1-5-18';
const WELL_KNOWN_SIDS = {
  SY: 'S-1-5-18', BA: 'S-1-5-32-544', BU: 'S-1-5-32-545', AU: 'S-1-5-11',
  WD: 'S-1-1-0', IU: 'S-1-5-4', OW: 'S-1-3-4', CO: 'S-1-3-0',
  CG: 'S-1-3-1', AN: 'S-1-5-7', NS: 'S-1-5-20', LS: 'S-1-5-19',
};
let cachedSid;

function userSid() {
  cachedSid ??= execFileSync(path.join(SYSTEM32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  }).match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!cachedSid) throw new Error('Unable to resolve Windows user SID for private directory permissions');
  return cachedSid;
}

export function hardenDir(dir) {
  if (process.platform !== 'win32') { fs.chmodSync(dir, 0o700); return; }
  const icacls = args => execFileSync(path.join(SYSTEM32, 'icacls.exe'), [dir, ...args], { stdio: 'pipe', windowsHide: true });
  const grant = () => icacls(['/inheritance:r', '/grant:r', `*${userSid()}:(OI)(CI)F`, `*${SYSTEM_SID}:(OI)(CI)F`]);
  grant();
  if (auditDir(dir).status === 'weakened') { icacls(['/reset']); grant(); }
  const after = auditDir(dir);
  if (after.status === 'weakened') throw new Error(`Unable to restore private permissions on ${dir}: ${after.extras.join('; ')}`);
}

export function auditDir(dir) {
  if (!fs.existsSync(dir)) return { status: 'missing', extras: [] };
  if (process.platform !== 'win32') {
    const mode = fs.statSync(dir).mode & 0o777;
    return mode & 0o077 ? { status: 'weakened', extras: [`mode ${mode.toString(8)}`] } : { status: 'private', extras: [] };
  }
  const temp = path.join(os.tmpdir(), `magpie-fleet-acl-${crypto.randomUUID()}.txt`);
  let sddl;
  try {
    execFileSync(path.join(SYSTEM32, 'icacls.exe'), [dir, '/save', temp], { stdio: 'pipe', windowsHide: true });
    sddl = fs.readFileSync(temp).toString('utf16le').replace(/^\uFEFF/, '').split(/\r?\n/).find(line => line.startsWith('D:'));
  } catch { return { status: 'unknown', extras: [] }; }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  if (!sddl) return { status: 'unknown', extras: [] };
  const me = userSid(), extras = [];
  if (!sddl.slice(2, sddl.indexOf('(')).includes('P')) extras.push('inheritance-enabled');
  for (const [, ace] of sddl.matchAll(/\(([^)]*)\)/g)) {
    const [type, , rights, , , principal] = ace.split(';');
    const sid = WELL_KNOWN_SIDS[principal] || principal;
    if (type === 'A' && rights === 'FA' && (sid === me || sid === SYSTEM_SID)) continue;
    extras.push(`${sid}:${type === 'A' ? 'allow' : 'deny'}:${rights}`);
  }
  return { status: extras.length ? 'weakened' : 'private', extras };
}

export function auditDataDir(dir) {
  const entries = [dir, path.join(dir, 'backups')].filter(p => fs.existsSync(p)).map(p => ({ path: p, ...auditDir(p) }));
  const status = entries.some(e => e.status === 'weakened') ? 'weakened'
    : entries.some(e => e.status === 'unknown') ? 'unknown'
    : entries.length ? 'private' : 'missing';
  return { status, entries };
}

export function privateDir(dir) {
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  hardenDir(dir);
}

function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (e) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      if (attempt >= 9) throw new Error(`${e.code}: ${to} is open in another program; close it and retry`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
  }
}

export function atomicWrite(file, content, { mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.magpie-fleet-${crypto.randomUUID()}.tmp`;
  const targetMode = mode ?? (fs.existsSync(file) ? fs.statSync(file).mode : 0o600);
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', targetMode);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    renameWithRetry(temp, file);
    if (mode !== undefined && process.platform !== 'win32') {
      fs.chmodSync(file, mode);
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

const DARWIN_SYS_LINKS = new Set(['/var', '/tmp', '/etc']);

function assertRegular(file) {
  for (let p = path.resolve(file); path.dirname(p) !== p; p = path.dirname(p)) {
    if (process.platform === 'darwin' && DARWIN_SYS_LINKS.has(p)) continue;
    try { if (fs.lstatSync(p).isSymbolicLink()) throw new Error(`Symlink/junction target refused: ${file}`); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  if (fs.existsSync(file) && !fs.statSync(file).isFile()) throw new Error(`Not a regular file: ${file}`);
}

export function withLock(dir, fn) {
  privateDir(dir);
  const lock = path.join(dir, 'operation.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch { throw new Error(`Another operation or stale lock exists: ${lock}. Check running processes before removing this lock.`); }
  const cleanup = () => {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lock); } catch {}
  };
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    const res = fn();
    if (res && typeof res.then === 'function') {
      return res.finally(cleanup);
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

export function transaction(dir, entries, options = {}) {
  const unique = new Set(entries.map(e => path.resolve(e.file).toLowerCase()));
  if (unique.size !== entries.length) throw new Error('Duplicate write targets');
  for (const e of entries) {
    assertRegular(e.file);
    if (hash(read(e.file)) !== hash(e.before)) throw new Error(`Concurrent change: ${e.file}`);
  }
  const id = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex');
  const journalFile = path.join(dir, 'backups', id + '.json');
  privateDir(path.dirname(journalFile));
  const journal = {
    version: 1,
    id,
    status: 'pending',
    entries: entries.map(e => ({
      file: path.resolve(e.file),
      before: e.before?.toString('base64') ?? null,
      after: e.after?.toString('base64') ?? null,
      ...(e.mode !== undefined ? { mode: e.mode } : {}),
    })),
  };
  const save = () => atomicWrite(journalFile, JSON.stringify(journal, null, 2) + '\n', { mode: 0o600 });
  save();
  try {
    for (const [i, e] of entries.entries()) {
      options.beforeWrite?.(i);
      if (hash(read(e.file)) !== hash(e.before)) throw new Error(`Concurrent change: ${e.file}`);
      if (e.after === null) {
        if (fs.existsSync(e.file)) fs.unlinkSync(e.file);
      } else {
        atomicWrite(e.file, e.after, e.mode !== undefined ? { mode: e.mode } : {});
      }
    }
    journal.status = 'complete';
    save();
  } catch (error) {
    let conflict = false;
    for (const e of [...entries].reverse()) {
      const current = read(e.file);
      if (hash(current) === hash(e.before)) continue;
      if (hash(current) !== hash(e.after)) { conflict = true; continue; }
      try {
        if (e.before === null) fs.unlinkSync(e.file);
        else atomicWrite(e.file, e.before);
      } catch { conflict = true; }
    }
    journal.status = conflict ? 'recovery-required' : 'aborted';
    save();
    throw new Error(`${error.message}; transaction ${id}: ${journal.status}`);
  }
  return id;
}

export function journals(dir) {
  const folder = path.join(dir, 'backups');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder)
    .filter(n => n.endsWith('.json'))
    .sort()
    .reverse()
    .map(n => JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')));
}

export function rollback(dir, id = 'latest') {
  const list = journals(dir);
  const j = id === 'latest'
    ? list.find(x => x.status === 'complete' || x.status === 'pending' || x.status === 'recovery-required')
    : list.find(x => x.id === id);
  if (!j || !['complete', 'pending', 'recovery-required'].includes(j.status)) {
    throw new Error('No restorable transaction');
  }
  const decode = v => v === null ? null : Buffer.from(v, 'base64');
  const entries = j.entries.map(e => {
    const current = read(e.file), before = decode(e.before), after = decode(e.after);
    if (hash(current) !== hash(after) && hash(current) !== hash(before)) {
      throw new Error(`Rollback conflict (newer edits preserved): ${e.file}`);
    }
    return { file: e.file, before: current, after: before };
  }).filter(e => hash(e.before) !== hash(e.after));

  if (entries.length) {
    const undoId = transaction(dir, entries);
    const undoPath = path.join(dir, 'backups', undoId + '.json');
    const undo = JSON.parse(fs.readFileSync(undoPath, 'utf8'));
    undo.status = 'rollback-backup';
    atomicWrite(undoPath, JSON.stringify(undo, null, 2) + '\n', { mode: 0o600 });
  }
  j.status = 'rolled-back';
  atomicWrite(path.join(dir, 'backups', j.id + '.json'), JSON.stringify(j, null, 2) + '\n', { mode: 0o600 });
  return j.id;
}
