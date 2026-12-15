// plugins#1714: a sync that fails isn't run again on every poll, a busy
// journal lock is not a warning, and a new plugin host doesn't log the state
// the last one already did. The adapter's timers, clock and jitter are the
// injected ones below: nothing here waits for time to pass.
import {test,afterEach} from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { scratch } from './tests/scratch.mjs';
import { startAdapter, RETRY_CAP, STABLE_MS, BUSY_TELL_MS } from './lib/runtime.mjs';
import { withLock, writeJSON } from './lib/files.mjs';

const cleanups=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});

// adapter starts one with a fake clock: step() runs the next poll at the
// time it was scheduled for, sync is what runOnce does, logs what it logged
async function adapter(sync,{random=()=>1,status=null}={}){
  const dir=await fs.mkdtemp(path.join(scratch,'nowledge-retry-'));cleanups.push(()=>fs.rm(dir,{recursive:true,force:true}));
  const config={selectionFile:path.join(dir,'selection.json'),statusFile:path.join(dir,'status.json'),apiUrl:'http://127.0.0.1:9',pollMs:500};
  if(status)await writeJSON(config.statusFile,status);
  const tasks=[],logs=[],runs=[];const a={clock:0,logs,runs};
  const deps={settings:async()=>config,selectionText:async()=>'{"model":"m"}',
    runOnce:async()=>{runs.push(a.clock);return sync(a);},
    setTimeout:(fn,ms)=>{const t={fn,ms,unref(){}};tasks.push(t);return t;},clearTimeout:()=>{},now:()=>a.clock,random};
  const input={client:{app:{log:({body})=>{logs.push(`${body.level} ${body.message}`);return Promise.resolve();}}}};
  const stop=await startAdapter(input,config,deps);cleanups.push(async()=>stop());
  a.step=async()=>{const t=tasks.shift();a.clock+=t.ms;await t.fn();};
  // until runs the polls up to the next sync, and gives how long it waited
  a.until=async()=>{const from=a.clock,n=runs.length;while(runs.length===n)await a.step();return a.clock-from;};
  await a.step();await a.step(); // the first poll reads the selection, the next syncs
  return a;
}
const down=()=>{throw new Error('fetch failed');};
const connected=()=>({status:'connected',model:'m',conflicts:[]});

test('a sync that keeps failing waits twice as long each time, up to a minute, and is logged once',async()=>{
  const a=await adapter(down);
  assert.deepEqual(a.runs,[500]);
  const waits=[];
  for(let i=0;i<10;i++)waits.push(await a.until());
  assert.deepEqual(waits,[500,1000,2000,4000,8000,16000,32000,60000,60000,60000]);
  assert.equal(RETRY_CAP,60000);
  assert.deepEqual(a.logs,['warn nowledge-agent: fetch failed']);
});

test('each wait is drawn from its second half, so two adapters drift apart',async()=>{
  const a=await adapter(down,{random:()=>0});
  assert.deepEqual([await a.until(),await a.until(),await a.until(),await a.until()],[500,500,1000,2000]);
});

test('the count starts again only after syncs went well for a while',async()=>{
  let ok=false;
  const a=await adapter(()=>{if(!ok)throw new Error('fetch failed');return connected();});
  for(let i=0;i<4;i++)await a.until(); // waits 500 … 4000
  // back for a moment, then gone again: the wait keeps growing
  ok=true;await a.until();ok=false;
  assert.equal(await a.until(),500);
  assert.equal(await a.until(),16000);
  // back for good: once that has lasted STABLE_MS, a failure starts from the poll again
  ok=true;await a.until();
  const since=a.clock;while(a.clock-since<STABLE_MS)await a.until();
  ok=false;await a.until();
  assert.equal(await a.until(),500);
  assert.deepEqual(a.logs,['warn nowledge-agent: fetch failed','info nowledge-agent: connected · m','warn nowledge-agent: fetch failed','info nowledge-agent: connected · m','warn nowledge-agent: fetch failed']);
});

test('a busy journal lock is tried again within a poll, quietly, and told only when it lasts',async()=>{
  const dir=await fs.mkdtemp(path.join(scratch,'nowledge-busy-'));cleanups.push(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'state.json');let busy;
  await withLock(file,async()=>{busy=await withLock(file,async()=>{}).catch(e=>e);});
  assert.equal(busy.busy,true);
  let held=true;
  const a=await adapter(()=>{if(held)throw busy;return connected();},{random:()=>0.5});
  for(let i=0;i<5;i++)assert.equal(await a.until(),500);
  assert.deepEqual(a.logs,[]);
  held=false;await a.until();
  assert.deepEqual(a.logs,['info nowledge-agent: connected · m']);
  // held for longer than BUSY_TELL_MS: said once
  held=true;await a.until();
  const since=a.clock;while(a.clock-since<=BUSY_TELL_MS)await a.until();
  await a.until();
  assert.deepEqual(a.logs,['info nowledge-agent: connected · m','warn nowledge-agent: Another Nowledge sync is running; retry shortly.']);
});

test('a new plugin host does not log the state the last one saw',async()=>{
  const status={status:'disconnected',conflicts:[],updatedAt:'2026-11-29T00:00:00.000Z'};
  const same=await adapter(()=>({status:'disconnected',conflicts:[]}),{status});
  assert.deepEqual(same.logs,[]);
  const changed=await adapter(connected,{status});
  assert.deepEqual(changed.logs,['info nowledge-agent: connected · m']);
});
