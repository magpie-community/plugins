import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchRegistration } from '../src/runtime/registration.mjs';

test('本地目录包被卸载时只停本实例一次', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-registration-'));
  const directory = join(root, 'package');
  const file = join(root, 'plugins.json');
  const save = plugins => writeFileSync(file, JSON.stringify({plugins}));
  save([{spec:directory}]);
  let closeCalls = 0;
  const stop = watchRegistration(() => { closeCalls++; }, {file, directory, interval:20});
  try {
    save([{spec:directory}, {spec:'another'}]);
    await Bun.sleep(90);
    expect(closeCalls).toBe(0);
    save([{spec:'another'}]);
    await Bun.sleep(150);
    expect(closeCalls).toBe(1);
    save([]);
    await Bun.sleep(90);
    expect(closeCalls).toBe(1);
  } finally {stop();}
});
