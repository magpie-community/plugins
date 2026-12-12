import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createPlugin } from '../src/runtime/plugin.mjs';
import { checkPackage } from './package-check.mjs';
import { inspectHost } from './inspect-host.mjs';

if(process.argv[2]!=='--profile' || process.argv[3]!=='quality-lab') throw Error('使用 --profile quality-lab');
const artifact=checkPackage();
const temp=mkdtempSync(join(tmpdir(),'quality-package-check-'));
process.env.QUALITY_OPS_DATA_DIR=temp;
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response(null)});
const port=probe.port;await probe.stop(true);
const plugin=createPlugin();
try {
  await plugin.server({}, {port});
  const page=await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status,200);assert.ok((await page.text()).includes('data-pair-submit'));
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/overview`)).status,401);
  const host=await inspectHost();
  console.log(JSON.stringify({artifact,profile:'quality-lab',packageService:'ready',anonymousOverview:401,host},null,2));
} finally { await plugin.stop(); }
