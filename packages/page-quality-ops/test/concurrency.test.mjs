import {expect,test} from 'bun:test';
import {appState,getSettings,saveSettings,selectAccounts} from '../src/db/catalog.mjs';
import {openStore} from '../src/db/open.mjs';
import {Engine} from '../src/runtime/engine.mjs';
import {FakeClock,FakeHost} from './support/fakes.mjs';

test('质量并发 1 与 HTML 并发 3 分别补位，同一账号跨类型串行',async()=>{
  const db=openStore(':memory:'),host=new FakeHost(),engine=new Engine(db,host,{render:async()=>null});
  const keys=['A','B','C','D','E','F'];
  host.rows=keys.map(key=>({...host.rows[0],accountKey:key,hostId:key,user:`${key}@example.test`}));
  const gates=new Map();
  host.runPinned=async(account,settings,input,instructions)=>{
    const key=`${instructions.includes('HTML')?'html':'quality'}:${account.accountKey}`;
    const gate=Promise.withResolvers();gates.set(key,gate);await gate.promise;
    return {outcome:'completed',text:'21'};
  };
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  try{
    saveSettings(db,1,{model:'gpt-test',effort:'medium',probe:false,candy:true,detectionConcurrency:1,htmlConcurrency:3});
    selectAccounts(db,2,keys,await engine.reload());
    engine.submit({source:'batch',mode:'quality',accountKeys:['A','B'],requestId:'quality'});
    engine.submit({source:'batch',mode:'html',accountKeys:['A','C','D','E','F'],requestId:'html'});
    await engine.tick();await settle();
    expect([...gates.keys()]).toEqual(['quality:A','html:C','html:D','html:E']);
    gates.get('html:C').resolve();await settle();expect([...gates.keys()].at(-1)).toBe('html:F');
    gates.get('quality:A').resolve();await settle();expect([...gates.keys()].at(-1)).toBe('quality:B');
    gates.get('html:D').resolve();await settle();expect([...gates.keys()].at(-1)).toBe('html:A');
  }finally{
    for(const gate of gates.values())gate.resolve();await engine.stop();db.close();
  }
});

test('批量检测按上限领取，任一账号完成即补位，调低上限后自然收敛',async()=>{
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  const engine=new Engine(db,host,{now:clock.now});
  const keys=['A','B','C','D','E','F'];
  const gates=new Map(keys.map(key=>[key,Promise.withResolvers()]));
  const started=[];
  host.rows=keys.map(key=>({...host.rows[0],accountKey:key,hostId:key,pin:`codex/${key}`,user:`${key}@example.test`}));
  host.runPinned=async account=>{
    started.push(account.accountKey);
    await gates.get(account.accountKey).promise;
    return {outcome:'completed',text:'21'};
  };
  const save=patch=>saveSettings(db,appState(db).config_rev,patch,clock.now());
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const count=state=>db.query('SELECT count(*) AS total FROM jobs WHERE state=?').get(state).total;
  try{
    expect(getSettings(db).detectionConcurrency).toBe(2);
    for(const value of [0,33,1.5,'3'])expect(()=>save({detectionConcurrency:value})).toThrow('invalid_setting:detectionConcurrency');
    save({detectionConcurrency:3,model:'gpt-test',effort:'medium',probe:false,candy:true,htmlAuto:false});
    selectAccounts(db,appState(db).config_rev,keys,await engine.reload(),clock.now());
    engine.submit({source:'batch',mode:'quality',accountKeys:keys,requestId:'batch-limit'});
    await engine.tick();await settle();
    expect(started).toEqual(['A','B','C']);expect(count('queued')).toBe(3);
    await engine.tick();expect(count('running')).toBe(3);
    gates.get('B').resolve();await settle();
    expect(started).toEqual(['A','B','C','D']);expect(count('running')).toBe(3);
    save({detectionConcurrency:1});
    gates.get('A').resolve();gates.get('C').resolve();await settle();
    expect(started).toHaveLength(4);expect(count('running')).toBe(1);
    gates.get('D').reject(Error('test transport failure'));await settle();
    expect(started.at(-1)).toBe('E');expect(count('queued')).toBe(1);
    save({detectionConcurrency:3});engine.fillSlots();await settle();
    expect(started).toEqual(keys);expect(count('running')).toBe(2);
    gates.get('E').resolve();gates.get('F').resolve();await Promise.all(engine.running);
    expect(count('done')).toBe(6);
  } finally {
    for(const gate of gates.values())gate.resolve();
    await engine.stop();db.close();
  }
});
