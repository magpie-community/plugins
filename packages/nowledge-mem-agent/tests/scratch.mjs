import { accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';

// Where the tests make their folders. The journal and status files they write
// are each an fsync plus a create, a rename and an unlink, and a sync test
// writes 10 to 30 of them. On a disk busy with other writes those took 300ms
// and more apiece, so tests ran past bun's 5s at random (#2289, #2288, #1876,
// #1410). The tests check what the files say, not whether a disk kept them,
// so on Linux they write to RAM: /dev/shm, a tmpfs, where fsync is free.
export const scratch = (() => {
  if (process.platform !== 'linux') return tmpdir();
  try { accessSync('/dev/shm', constants.W_OK); return '/dev/shm'; } catch { return tmpdir(); }
})();
