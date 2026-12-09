import {test,expect} from 'bun:test';
import {openStore} from '../src/db/open.mjs';
import {appState,getRule,getSettings,saveSettings,selectAccounts,syncProviderRules} from '../src/db/catalog.mjs';
import {Engine} from '../src/runtime/engine.mjs';
import {admitConversation} from '../src/http/admission.mjs';
import {FakeHost,FakeClock} from './support/fakes.mjs';

async function lab(operation){
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  host.rows.push(...['C','D','E'].map(key=>({...host.rows[0],accountKey:key,hostId:key,pin:`codex/${key}`,user:`${key}@example.test`})));
  const engine=new Engine(db,host,{now:clock.now});
  try {
    const rows=await engine.reload();
    saveSettings(db,1,{model:'gpt-test',effort:'medium',probe:false,candy:true,dynamicWindow:true,qualityMinutes:5,idleMinutes:2,htmlAuto:false},clock.now());
    selectAccounts(db,2,rows.map(row=>row.accountKey),rows,clock.now());
    const drain=async()=>{
      await engine.tick();
      while(engine.running.size)await Promise.all(engine.running);
      await engine.tick();
    };
    await operation({db,host,clock,engine,drain});
  } finally {await engine.stop();db.close();}
}

test('动态窗口不会绕过限流复测检查，也不会紧接着安排第二轮',()=>lab(async({db,host,clock,engine,drain})=>{
  const start=clock.now(),restEnd=start+30000;
  db.query("UPDATE accounts SET rest_until=?,limit_check_at=? WHERE account_key='A'").run(restEnd,start);
  db.query("INSERT INTO holds VALUES ('A','limit',?,?)").run(getRule(db,'A').rule_id,start);
  await drain();
  const jobs=()=>db.query("SELECT state,dedupe_key FROM jobs WHERE account_key='A'").all();
  expect(jobs()).toEqual([]);
  host.recentConversationAccounts=async()=>new Map([['session-A',{key:'A',last:clock.now(),inflight:1}]]);
  clock.advance(restEnd-start);
  await drain();await drain();
  expect(jobs()).toEqual([{state:'done',dedupe_key:`limit:A:${restEnd}`}]);
  expect(host.calls.filter(([key])=>key==='A')).toEqual([['A','candy']]);
  expect(engine.window.slots.get('A').readyUntil).toBe(restEnd+5*60000);
}));

for(const item of ['probe','candy'])test(`手动${item}替代同账号待执行的窗口轮次，到期才恢复组合检测`,()=>lab(async({db,host,clock,engine,drain})=>{
  saveSettings(db,appState(db).config_rev,{probe:true,candy:true},clock.now());
  engine.window.plan(clock.now(),getSettings(db));
  engine.submit({source:'manual',mode:item,accountKey:'A',requestId:`one-${item}`});
  await drain();
  const calls=()=>host.calls.filter(([key])=>key==='A').map(([,mode])=>mode);
  expect(calls()).toEqual([item]);
  expect(db.query("SELECT source,mode FROM history WHERE account_key='A'").all()).toEqual([{source:'manual',mode:item}]);
  clock.advance(5*60000-1);await drain();expect(calls()).toEqual([item]);
  clock.advance(1);await drain();expect(calls()).toEqual([item,'probe','candy']);
}));

test('窗口外账号手动探针恢复满血后进入预备位，沿用本轮结果',()=>lab(async({db,host,engine,clock,drain})=>{
  saveSettings(db,appState(db).config_rev,{probe:true,candy:true},clock.now());
  db.exec("UPDATE accounts SET quality='degraded',owner='plugin',observed_on=0 WHERE account_key='A';INSERT INTO holds VALUES('A','quality',NULL,0)");
  host.rows[0].observedOn=false;
  await drain();expect(engine.window.slots.has('A')).toBe(false);
  engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'manual-recovery'});
  await drain();await drain();
  expect(host.calls.filter(([key])=>key==='A')).toEqual([['A','probe']]);
  expect(engine.window.slots.get('A').readyUntil).toBeGreaterThan(clock.now());
  expect(host.rows[0].observedOn).toBe(true);
}));

test('动态窗口能检测启动前就关闭的账号，满血后自动开启',()=>lab(async({db,host,engine,drain})=>{
  host.rows[0].observedOn=false;
  await engine.reload();
  await drain();
  expect(host.calls).toContainEqual(['A','candy']);
  expect(host.writes).toContainEqual(['A',true]);
  expect(db.query("SELECT owner,manual FROM accounts WHERE account_key='A'").get()).toEqual({owner:'none',manual:'auto'});
}));

test('全量定时检测到期时点手动探针，同账号下一周期才执行组合',()=>lab(async({db,host,engine,clock,drain})=>{
  saveSettings(db,appState(db).config_rev,{dynamicWindow:false,probe:true,candy:true},clock.now());
  clock.advance(5*60000);
  engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'manual-due'});
  await drain();
  expect(host.calls.filter(([key])=>key==='A')).toEqual([['A','probe']]);
  clock.advance(5*60000);await drain();
  expect(host.calls.filter(([key])=>key==='A')).toEqual([['A','probe'],['A','probe'],['A','candy']]);
}));

test('供应商账号自动同步，全量计划与批量勾选独立，动态预检数可配置',async()=>{
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  const engine=new Engine(db,host,{now:clock.now,syncProviderPool:syncProviderRules});
  try {
    saveSettings(db,1,{candy:true,probe:false,htmlAuto:false,qualityMinutes:1},clock.now());
    await engine.tick();
    expect(db.query('SELECT COUNT(*) AS count FROM rules WHERE selected=1').get().count).toBe(2);
    engine.submit({source:'batch',mode:'quality',accountKeys:['B'],requestId:'batch-only-b'});
    await engine.tick();await Promise.all(engine.running);
    expect(host.calls).toEqual([['B','candy']]);
    clock.advance(60000);await engine.tick();await Promise.all(engine.running);
    expect(db.query("SELECT COUNT(*) AS count FROM history WHERE source='scheduled'").get().count).toBe(2);
    host.rows.push({...host.rows[0],accountKey:'C',hostId:'C'});
    clock.advance(31000);await engine.tick();
    expect(db.query('SELECT COUNT(*) AS count FROM rules WHERE selected=1').get().count).toBe(3);
    for(const [count,expected] of [[1,1],[2,2],[5,3]]){
      saveSettings(db,appState(db).config_rev,{dynamicWindow:true,coldStartCount:count},clock.now());
      engine.configurationChanged();await engine.tick();await Promise.all(engine.running);
      expect(engine.window.slots.size).toBe(expected);
    }
  }finally{await engine.stop();db.close();}
});

test('修改检测策略期间，业务流和账号租约继续有效；关闭插件时停止',()=>lab(async({db,host,clock,engine,drain})=>{
  const app={db,engine,host,credentials:{key:async()=> 'test'}};
  const entered=Promise.withResolvers(),finish=Promise.withResolvers();
  let forwardedSignal;
  host.forwardConversation=async(target,model,session,body,bearer,signal)=>{
    forwardedSignal=signal;entered.resolve();await finish.promise;return new Response('ok');
  };
  await drain();
  const request=new Request('http://127.0.0.1/v1/responses',{method:'POST',headers:{authorization:'Bearer test','x-magpie-session':'client'},body:JSON.stringify({model:'gpt-test'})});
  const pending=admitConversation(app,request);await entered.promise;
  saveSettings(db,appState(db).config_rev,{htmlPrompt:'修改图片提示词'},clock.now());engine.configurationChanged();await drain();
  expect(forwardedSignal.aborted).toBe(false);expect(engine.window.sessions.size).toBe(1);
  finish.resolve();expect(await (await pending).text()).toBe('ok');
  saveSettings(db,appState(db).config_rev,{enabled:false},clock.now());engine.configurationChanged();expect(forwardedSignal.aborted).toBe(true);
}));

test('窗口外重新登录后，账号状态得到重查并重新参与检测',()=>lab(async({host,clock,engine,drain})=>{
  let lapsed=true;
  host.eligibility=async account=>({...host.status,login:lapsed && account.accountKey==='A'?'required':'ok'});
  await drain();expect(engine.statusByKey.get('A').login).toBe('required');
  expect(engine.window.slots.has('A')).toBe(false);
  lapsed=false;clock.advance(60001);await drain();await drain();
  expect(engine.statusByKey.get('A').login).toBe('ok');expect(host.calls).toContainEqual(['A','candy']);
}));

test('动态窗口重启后按上次实际检测完成时间等待完整周期，与历史清理无关',()=>lab(async({db,host,clock,engine,drain})=>{
  await drain();
  expect(host.calls).toEqual([['A','candy'],['B','candy']]);
  db.exec('DELETE FROM history');
  await engine.stop();
  clock.advance(17000);
  const restarted=new Engine(db,host,{now:clock.now});
  try {
    const drainRestarted=async()=>{await restarted.tick();while(restarted.running.size)await Promise.all(restarted.running);};
    await drainRestarted();
    expect(host.calls).toHaveLength(2);
    expect(restarted.window.slots.get('A').readyUntil).toBe(clock.now()+283000);
    clock.advance(282999);await drainRestarted();expect(host.calls).toHaveLength(2);
    clock.advance(1);await drainRestarted();expect(host.calls).toEqual([['A','candy'],['B','candy'],['A','candy'],['B','candy']]);
  } finally {await restarted.stop();}
}));

test('冷启动设为 3、并发为 2，有已有对话时仍完成 3 个首批账号再收缩',()=>lab(async({db,host,clock,engine})=>{
  saveSettings(db,appState(db).config_rev,{coldStartCount:3},clock.now());
  host.recentConversationAccounts=async()=>new Map([['user',{key:'E',last:clock.now(),inflight:1}]]);
  const gate=Promise.withResolvers();
  const run=host.runPinned.bind(host);
  host.runPinned=async(...args)=>{await gate.promise;return run(...args);};
  try {
    await engine.tick();await engine.tick();
    expect(engine.window.slots.size).toBe(3);
    expect(engine.running.size).toBe(2);
    expect(db.query("SELECT count(*) n FROM jobs WHERE state='queued'").get().n).toBe(1);
  } finally {gate.resolve();while(engine.running.size)await Promise.all(engine.running);}
  await engine.tick();
  expect(new Set(host.calls.map(([key])=>key))).toEqual(new Set(['A','B','E']));
  expect(db.query("SELECT count(*) n FROM jobs WHERE state='cancelled'").get().n).toBe(0);
  expect(engine.window.slots.size).toBe(2);
}));

test('冷启动预检两个，两个并发账号配两个备用，闲置后回流必须通过新一轮',()=>lab(async({host,clock,engine,drain})=>{
  await drain();expect(host.calls).toEqual([['A','candy'],['B','candy']]);
  const signal=AbortSignal.timeout(3000);
  const first=await engine.window.acquire('s1','gpt-test',signal);
  const second=await engine.window.acquire('s2','gpt-test',signal);
  let thirdReady=false;
  const third=engine.window.acquire('s3','gpt-test',signal).then(lease=>{thirdReady=true;return lease;});
  expect(thirdReady).toBe(false);
  await drain();expect(engine.window.slots.size).toBe(4);
  const thirdLease=await third;expect(thirdLease.target.accountKey).toBe('C');
  first.release();second.release();thirdLease.release();clock.advance(121000);await drain();
  expect(engine.window.sessions.size).toBe(0);expect(engine.window.slots.size).toBe(0);
  const count=host.calls.length;
  const returning=engine.window.acquire('s1','gpt-test',signal);
  await Bun.sleep(10);await drain();expect(host.calls.slice(count)).not.toContainEqual(['A','candy']);
  clock.advance(179000);await drain();const lease=await returning;
  expect(lease.target.accountKey).toBe('A');expect(host.calls.slice(count)).toContainEqual(['A','candy']);lease.release();
}));

test('本机接入在检测通过前零转发，固定账号和会话，并保留上游响应',()=>lab(async({db,host,engine,drain})=>{
  const forwarded=[];host.forwardConversation=async(account,model,session,body,bearer,signal,path)=>{
    forwarded.push({key:account.accountKey,model,session,path});return Response.json({response:'test'});
  };
  const app={db,engine,host,credentials:{key:async()=> 'quality-test-only'}};
  const make=(key='quality-test-only')=>new Request('http://127.0.0.1/v1/responses',{method:'POST',headers:{authorization:`Bearer ${key}`,'x-magpie-session':'session-A'},body:JSON.stringify({model:'codex/gpt-test',input:'test'})});
  expect((await admitConversation(app,make('wrong'))).status).toBe(401);
  const pending=admitConversation(app,make());await Bun.sleep(10);
  expect(forwarded).toEqual([]);
  await drain();const reply=await pending;expect(await reply.json()).toEqual({response:'test'});
  expect(forwarded).toEqual([{key:'A',model:'gpt-test',session:'session-A',path:'/v1/responses'}]);
}));

test('关闭总开关取消等待、停止发检测并跨后台重启保持暂停',()=>lab(async({db,host,clock,engine,drain})=>{
  const pending=engine.window.acquire('waiting','gpt-test',AbortSignal.timeout(3000)).then(()=>false,error=>error.message);
  saveSettings(db,appState(db).config_rev,{enabled:false},clock.now());engine.configurationChanged();
  clock.advance(600000);await drain();expect(await pending).toBe('window_disabled');expect(host.calls).toEqual([]);
  expect(()=>engine.submit({source:'manual',mode:'candy',accountKey:'A',requestId:'paused'})).toThrow('plugin_paused');
  await engine.stop();const next=new Engine(db,host,{now:clock.now});
  try {expect(appState(db).paused).toBe(1);await next.tick();expect(host.calls).toEqual([]);
    saveSettings(db,appState(db).config_rev,{enabled:true},clock.now());next.configurationChanged();
    await next.tick();await Promise.all(next.running);expect(host.calls).toHaveLength(2);
  } finally {await next.stop();}
}));

test('原生网关的活跃账号去重，空闲期结束后收缩，缺少路由权限保留冷启动',()=>lab(async({host,clock,engine,drain})=>{
  host.recentConversationAccounts=async()=>{throw Error('restricted');};
  await drain();expect(engine.window.traceStatus).toBe('unavailable');expect(engine.window.slots.size).toBe(2);
  clock.advance(6000);const last=clock.now();
  host.recentConversationAccounts=async()=>new Map([['a',{key:'D',last}],['b',{key:'D',last}]]);
  await drain();expect(engine.window.sessions.size).toBe(2);expect(engine.window.slots.has('D')).toBe(true);expect(engine.window.slots.size).toBe(2);
  clock.advance(121000);host.recentConversationAccounts=async()=>new Map();await drain();expect(engine.window.slots.size).toBe(0);
}));
