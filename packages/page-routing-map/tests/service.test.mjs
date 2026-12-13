import { test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the community page protects the standalone snapshot and accepts a fresh proof once', () => {
  // The plugin host owns a long-lived server. Give it its own process and data root.
  const home = mkdtempSync(join(tmpdir(), 'routing-map-'));
  try {
    execFileSync(process.execPath, [join(import.meta.dir, 'service-probe.mjs')], {
      env: { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: home },
      timeout: 10000,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
