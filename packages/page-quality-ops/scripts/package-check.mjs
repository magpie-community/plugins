import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export function checkPackage(directory=fileURLToPath(new URL('../',import.meta.url))) {
  const pkg=JSON.parse(readFileSync(join(directory,'package.json'),'utf8'));
  assert.equal(pkg.name,'@magpie-community/page-quality-ops');
  assert.equal(pkg.license,'MIT');
  const files=[pkg.main,pkg.magpie.page.file,pkg.magpie.page.icon,'bun.lock','README.md','LICENSE','THIRD-PARTY-NOTICES.md','ui/index.html','ui/app.js',
    'src/db/001.sql','src/render/worker.mjs','src/host/html-stream.mjs','src/runtime/plugin.mjs','scripts/authorize.mjs','scripts/inspect-host.mjs','scripts/verify-host.mjs','scripts/verify-magpie-page.mjs',
    'ui/strength-meter.js','ui/strength-meter.css','ui/UI-Moments-LICENSE.txt','ui/key-text-frames.png','ui/refresh-v2.svg','ui/refresh-v2.js','ui/UseAnimations-LICENSE.txt'];
  files.push('ui/run-progress.js','ui/monitor-glyphs.png','ui/progress-fill.png','src/db/progress.mjs','src/runtime/quality-recovery.mjs','src/render/animated-webp.mjs','ui/region-settings.js','ui/zone.tab');
  files.push('ui/reset-motion.js','ui/reset-card-foil.png','ui/seat-tune.png','ui/history-delete-icon.png');
  files.push('node_modules/playwright-core/LICENSE','node_modules/playwright-core/NOTICE');
  for(const file of files) assert.ok(existsSync(join(directory,file)),`交付文件缺失 ${file}`);
  for(const file of ['src/db/002.sql','src/db/003.sql','src/host/ticket-probe.mjs','ui/account-list.js','ui/group-settings.js','ui/group-actions.js'])assert.ok(existsSync(join(directory,file)),`交付文件缺失 ${file}`);
  assert.equal(pkg.dependencies['playwright-core'],JSON.parse(readFileSync(join(directory,'node_modules/playwright-core/package.json'),'utf8')).version);
  const html=readFileSync(join(directory,'ui/index.html'),'utf8');
  assert.ok(html.includes(`v${pkg.version}`));
  assert.ok(!html.includes('示例数据'));
  return {name:pkg.name,version:pkg.version,requiredFiles:files.length};
}
if(import.meta.main) console.log(JSON.stringify(checkPackage()));
