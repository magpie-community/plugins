import { test,expect } from 'bun:test';
import { openStore } from '../src/db/open.mjs';
import { selectAccounts,saveSettings,getAccount,getRule,getSettings } from '../src/db/catalog.mjs';
import { Engine } from '../src/runtime/engine.mjs';
import { FakeHost,FakeClock } from './support/fakes.mjs';
import { userAction } from '../src/runtime/actions.mjs';
import { checkUpdate,projectSlug } from '../src/host/releases.mjs';
import {readQuota} from '../src/host/eligibility.mjs';

async function lab(action) {
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost();
  const engine=new Engine(db,host,{now:clock.now});
  try {
    saveSettings(db,1,{probe:false,htmlAuto:false,model:'gpt-test',effort:'medium'});
    selectAccounts(db,2,['A','B'],await engine.reload(),clock.now());
    const drain=async()=>{await engine.tick();await Promise.all(engine.running);await engine.tick();};
    await action({db,clock,host,engine,drain});
  } finally {await engine.stop();db.close();}
}

test('双额度分别恢复，手动关停对照账号不被插件打开',()=>lab(async({clock,host,db,drain})=>{
  userAction(db,'B',false,0,'user-off',clock.now());await drain();
  host.status.quota={five:{state:'full',resetAt:clock.now()+90000},week:{state:'full',resetAt:clock.now()+150000}};
  clock.advance(60000);await drain();expect(host.writes).toEqual([['B',false],['A',false]]);
  host.status.quota.five={state:'ok'};clock.advance(60000);await drain();expect(getAccount(db,'A').observed_on).toBe(0);
  host.status.quota.week={state:'ok'};clock.advance(60000);await drain();expect(host.writes).toEqual([['B',false],['A',false],['A',true]]);
  expect(host.calls).toHaveLength(0);
}));

test('有额度保护时的手动关停不会被额度恢复撤销，满血后仍能开启',()=>lab(async({clock,host,db,engine,drain})=>{
  const read=host.eligibility.bind(host);
  const healthy=structuredClone(host.status);
  host.eligibility=async account=>account.accountKey==='A'?read(account):healthy;
  db.query("INSERT INTO holds VALUES ('A','quota',?,?)").run(getRule(db,'A').rule_id,clock.now()-1);
  userAction(db,'A',false,0,'held-user-off',clock.now());
  host.status.quota.five={state:'full'};
  await drain();
  expect(getAccount(db,'A')).toMatchObject({observed_on:0,manual:'manual_off',owner:'external'});
  host.status.quota.five={state:'ok'};
  clock.advance(60000);await drain();
  expect(host.writes).toEqual([['A',false]]);
  expect(host.calls).toEqual([]);
  engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'held-user-retest'});
  await drain();
  expect(host.writes).toEqual([['A',false],['A',true]]);
}));

test('重启校正旧版误记的手动关停归属，不改动插件自己的关停',()=>lab(async({clock,host,db,engine,drain})=>{
  userAction(db,'A',false,0,'legacy-user-off',clock.now());await drain();
  await engine.stop();
  db.exec("UPDATE accounts SET manual='auto',owner='plugin',observed_on=0");
  host.rows[1].observedOn=false;
  const next=new Engine(db,host,{now:clock.now});
  try{
    expect(getAccount(db,'A')).toMatchObject({observed_on:0,manual:'manual_off',owner:'external'});
    expect(getAccount(db,'B')).toMatchObject({observed_on:0,manual:'auto',owner:'plugin'});
  }finally{await next.stop();}
}));

test('满血检测提交后忽略早先发起的额度复核',()=>lab(async({db,host,engine})=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),read=host.eligibility.bind(host);
  let delayed=false;
  host.eligibility=async account=>{
    if(account.accountKey==='A' && !delayed){delayed=true;entered.resolve();return release.promise;}
    return read(account);
  };
  const tick=engine.tick();
  try{
    await entered.promise;
    engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'pass-during-old-quota'});
    engine.fillSlots();await Promise.all(engine.running);
    expect(getAccount(db,'A')).toMatchObject({quality:'healthy',observed_on:1});
  }finally{
    release.resolve({...host.status,quota:{...host.status.quota,five:{state:'full'}}});
    await tick;
  }
  expect(getAccount(db,'A')).toMatchObject({quality:'healthy',observed_on:1});
  expect(db.query("SELECT reason FROM holds WHERE account_key='A'").all()).toEqual([]);
  expect(host.writes).toEqual([]);
}));

test('无关账号的额度复核不阻塞已到期和随后到期的定时检测',()=>lab(async({db,clock,host,engine})=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),read=host.eligibility.bind(host);
  host.eligibility=async account=>{
    if(account.accountKey==='A'){entered.resolve();return release.promise;}
    return read(account);
  };
  db.query("UPDATE rules SET next_quality=? WHERE account_key='B'").run(clock.now());
  const tick=engine.tick();
  try{
    await entered.promise;
    await Promise.all(engine.running);
    expect(host.calls).toEqual([['B','candy']]);
    db.query("UPDATE rules SET next_quality=? WHERE account_key='B'").run(clock.now()+60000);
    clock.advance(60000);await engine.tick();
    await Promise.all(engine.running);
    expect(host.calls).toEqual([['B','candy'],['B','candy']]);
  }finally{release.resolve(host.status);await tick;}
}));

test('迟到的账号列表不能覆盖关停归属，插件关停及外部禁用通过后都恢复',()=>lab(async({db,host,engine,drain})=>{
  host.rows[1].observedOn=false;
  await engine.reload();
  host.textReply={outcome:'completed',text:'18'};
  engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'quality-failed'});
  await engine.tick();await Promise.all(engine.running);

  const list=host.listAccounts.bind(host);
  const snapshot=await list(),release=Promise.withResolvers();
  host.listAccounts=()=>release.promise;
  const loading=engine.reload();
  try{
    await engine.tick();
    expect(getAccount(db,'A')).toMatchObject({observed_on:0,owner:'plugin'});
  }finally{release.resolve(snapshot);host.listAccounts=list;await loading;}
  expect(getAccount(db,'A')).toMatchObject({observed_on:0,owner:'plugin',manual:'auto'});
  await engine.reload();
  host.textReply={outcome:'completed',text:'21'};
  for(const key of ['A','B'])engine.submit({source:'manual',mode:'candy',accountKey:key,requestId:`quality-pass-${key}`});
  await drain();
  expect(host.writes).toEqual([['A',false],['A',true],['B',true]]);
  expect(getAccount(db,'B')).toMatchObject({observed_on:1,owner:'none',manual:'auto'});
}));

test('外部禁用复测虽通过，恢复前额度失效则保持禁用',()=>lab(async({db,host,engine,drain})=>{
  host.rows[0].observedOn=false;
  await engine.reload();
  engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'pass-then-quota-full'});
  await engine.tick();await Promise.all(engine.running);
  expect(getAccount(db,'A').quality).toBe('healthy');
  host.status.quota.week={state:'full'};
  await drain();
  expect(host.writes).toEqual([]);
  expect(getAccount(db,'A')).toMatchObject({observed_on:0,owner:'external'});
  expect(db.query('SELECT reason_code FROM route_actions WHERE desired_on=1').get().reason_code).toBe('restore_blocked');
}));

test('只有周额度的账号可运行探针，周额度耗尽后停用，新读数恢复后启用',()=>lab(async({engine,host,clock,drain})=>{
  let used=33,readAt=clock.now();
  host.eligibility=async(account,model,{quotaSince=null}={})=>{
    if(account.accountKey!=='A')return host.status;
    const card={provider:'codex',user:account.user,plan:'plus',readAt:new Date(readAt).toISOString(),windows:[{name:'7 days',used}]};
    return {...host.status,quota:readQuota({data:[card]},account,clock.now(),quotaSince)};
  };
  engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'weekly-probe'});
  await drain();expect(host.calls).toEqual([['A','probe']]);
  used=100;clock.advance(60000);readAt=clock.now();await drain();
  expect(host.writes).toEqual([['A',false]]);
  used=10;clock.advance(60000);await drain();expect(host.writes).toHaveLength(1);
  clock.advance(60000);readAt=clock.now();await drain();expect(host.writes).toEqual([['A',false],['A',true]]);
}));

test('429 到期后先复测，静置不会直接恢复调度',()=>lab(async({db,engine,host,clock,drain})=>{
  host.textReply={outcome:'limit',code:'upstream_429'};
  engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'limited'});await drain();
  expect(getAccount(db,'A').observed_on).toBe(0);
  host.status.cooldown='unknown';clock.advance(60000);await drain();expect(host.calls).toHaveLength(1);
  host.status.cooldown='clear';host.textReply={outcome:'completed',text:'21'};clock.advance(60000);await drain();
  expect(host.calls).toEqual([['A','candy'],['A','candy']]);expect(host.writes).toEqual([['A',false],['A',true]]);
  expect(getRule(db,'A').next_quality).toBe(clock.now()+1800000);
}));

test('取消选中使尚未执行的自动关闭操作失效',()=>lab(async({db,engine,host,clock,drain})=>{
  host.textReply={outcome:'completed',text:'18'};
  engine.submit({source:'batch',mode:'quality',requestId:'bulk'});await engine.tick();await Promise.all(engine.running);
  selectAccounts(db,3,['B'],host.rows,clock.now());await drain();
  expect(host.writes.some(([key])=>key==='A')).toBe(false);
}));

test('配置真实发行源后才比较版本和生成该仓库的链接',async()=>{
  expect(projectSlug('https://example.test/a/b')).toBeNull();
  const calls=[];
  const result=await checkUpdate('example/ops',async url=>{calls.push(url);return Response.json({tag_name:'v0.2.0'});});
  expect(calls).toEqual(['https://api.github.com/repos/example/ops/releases/latest']);
  expect(result).toMatchObject({status:'update_available',installed:'0.1.1',releaseUrl:'https://github.com/example/ops/releases/tag/v0.2.0'});
  for(const tag of ['v0.1.0-alpha.68','v0.1.1']){
    expect((await checkUpdate('example/ops',async()=>Response.json({tag_name:tag}))).status).toBe('up_to_date');
  }
  expect((await checkUpdate('example/ops',async()=>Response.json({tag_name:'v0.1.2'}))).status).toBe('update_available');
});

test('新设置与旧版空仓库使用官方默认源，自定义源保留',()=>{
  const db=openStore(':memory:');
  try{
    const update=db.query('UPDATE app_state SET settings_json=?');
    for(const stored of [{},{repository:''}]){
      update.run(JSON.stringify(stored));
      expect(getSettings(db).repository).toBe('ssincxv/magpie-quality-ops');
    }
    const custom=saveSettings(db,1,{repository:'owner/custom-release'});
    expect(getSettings(db).repository).toBe('owner/custom-release');
    expect(saveSettings(db,custom.configRev,{repository:''}).settings.repository).toBe('ssincxv/magpie-quality-ops');
  }finally{db.close();}
});

test('探针报告多次发送后重启仍禁用探针，糖果题可单独执行',()=>lab(async({db,host,clock,engine,drain})=>{
  host.probeReply={outcome:'invalid_outcome',wireRequestCount:2};
  engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'first'});await drain();
  expect(db.query('SELECT result,wire_request_count FROM attempts').get()).toEqual({result:'budget_violation',wire_request_count:2});
  await engine.stop();
  const next=new Engine(db,host,{now:clock.now});
  try {
    await next.reload();
    for(const mode of ['probe','candy']) {
      next.submit({source:'manual',mode,accountKey:'A',requestId:`next-${mode}`});
      await next.tick();await Promise.all(next.running);await next.tick();
    }
    expect(host.calls).toEqual([['A','probe'],['A','candy']]);
  } finally {await next.stop();}
}));

test('停用期间返回的路由读取不能再发出管理写请求',()=>lab(async({db,host,clock,engine})=>{
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const read=host.readRouting.bind(host);
  host.readRouting=async key=>{entered.resolve();await resume.promise;return read(key);};
  userAction(db,'A',false,0,'stop-in-flight',clock.now());
  const pending=engine.tick();await entered.promise;
  const stopping=engine.stop();resume.resolve();await Promise.all([pending,stopping]);
  expect(host.writes).toEqual([]);
  expect(db.query('SELECT status FROM route_actions').get().status).toBe('cancelled');
}));

test('宿主已写入但回执丢失时重启不重复发送',()=>lab(async({db,host,clock,engine,drain})=>{
  const write=host.setRouting.bind(host);
  host.setRouting=async(key,on)=>{await write(key,on);throw Error('reply_lost');};
  userAction(db,'A',false,0,'lost-ack',clock.now());await drain();
  expect(db.query('SELECT status FROM route_actions').get().status).toBe('uncertain');
  await engine.stop();
  const next=new Engine(db,host,{now:clock.now});
  try {
    await next.reload();await next.tick();
    expect(host.writes).toEqual([['A',false]]);
    expect((await host.readRouting('A')).observedOn).toBe(false);
  } finally {await next.stop();}
}));
