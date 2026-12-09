import { test, expect } from 'bun:test';
import { openStore } from '../src/db/open.mjs';
import { saveSettings, selectAccounts, getAccount, getRule } from '../src/db/catalog.mjs';
import { Engine } from '../src/runtime/engine.mjs';
import { claim, enqueue, reserveAttempt } from '../src/runtime/queue.mjs';
import { userAction } from '../src/runtime/actions.mjs';
import { listHistory, hideBatch, undoBatch, clearKind, listPictures } from '../src/db/records.mjs';
import { FakeHost, FakeClock } from './support/fakes.mjs';
import {MagpieHost} from '../src/host/magpie.mjs';
import {readProgress} from '../src/db/progress.mjs';

test('订阅采用同账号最新有档位的额度读数，缺失或迟到的读数不覆盖它',async()=>{
  const db=openStore(':memory:');
  const engine=new Engine(db,new FakeHost());
  const update=(key,plan,readAt)=>engine.updateAccountStatus(key,{quota:{report:{plan,readAt}}})?.plan;
  try {
    expect(update('A','free',20)).toBe('free');
    expect(update('A','plus',10)).toBe('free');
    expect(update('A',null,30)).toBe('free');
    expect(update('B',null,30)).toBeUndefined();
    expect(update('A','plus',40)).toBe('plus');
  } finally {await engine.stop();db.close();}
});

test('临时缺少额度读数不会把重置卡状态抹掉，退出登录会清掉卡片读数',async()=>{
  const db=openStore(':memory:');
  const engine=new Engine(db,new FakeHost());
  const count=()=>engine.statusByKey.get('A').resetCredits?.count;
  try{
    engine.updateAccountStatus('A',{quota:{report:{readAt:20,resets:{count:0}}}});
    engine.updateAccountStatus('A',{quota:{five:{state:'unknown'}}});
    expect(count()).toBe(0);
    engine.updateAccountStatus('A',{quota:{report:{readAt:10,resets:{count:2}}}});
    expect(count()).toBe(0);
    engine.updateAccountStatus('A',{quota:{report:{readAt:30,resets:{count:1}}}});
    expect(count()).toBe(1);
    engine.updateAccountStatus('A',{login:'required'});
    expect(count()).toBeUndefined();
  }finally{await engine.stop();db.close();}
});

async function fixture() {
  const db=openStore(':memory:');
  const host=new FakeHost(), clock=new FakeClock();
  const engine=new Engine(db,host,{now:clock.now});
  const rows=await engine.reload();
  saveSettings(db,1,{model:'gpt-test',effort:'medium'});
  selectAccounts(db,2,['A'],rows,clock.now());
  async function drain() {
    await engine.tick();
    await Promise.all(engine.running);
    await engine.tick();
  }
  async function run(mode='candy',key='A',source='manual') {
    const requestId=crypto.randomUUID();
    const command={requestId,source,accountKey:key,mode};
    const pending=engine.submit(command);
    expect(engine.submit(command)).toEqual(pending);
    await drain();
    const job=db.query('SELECT * FROM jobs WHERE job_id=?').get(pending.jobIds[0]);
    expect(job.state).toBe('done');
    return job;
  }
  return {db,host,clock,engine,run,drain};
}

test('限流复测在静置结束并通过最新宿主检查前不进入队列',async()=>{
  const {db,host,clock,engine,drain}=await fixture();
  try{
    const start=clock.now(),restEnd=start+90000;
    saveSettings(db,3,{detectionConcurrency:1},start);
    db.query("UPDATE accounts SET rest_until=?,limit_check_at=? WHERE account_key='A'").run(restEnd,start);
    db.query("UPDATE rules SET next_quality=? WHERE account_key='A'").run(restEnd);
    db.query("INSERT INTO holds VALUES ('A','limit',?,?),('A','quality',?,?)").run(getRule(db,'A').rule_id,start,getRule(db,'A').rule_id,start);
    const history=()=>listHistory(db,{pending:true,now:clock.now()});
    await drain();
    expect(db.query('SELECT count(*) AS count FROM jobs').get().count).toBe(0);
    expect(readProgress(db,null)).toMatchObject({queued:0,running:0,total:0});
    expect(history()).toMatchObject({pendingTotal:0,waitingRechecks:[{account_key:'A',resting:true,run_at:restEnd}],total:0});

    engine.submit({source:'manual',mode:'probe',accountKey:'B',requestId:'unblocked'});
    await drain();
    expect(host.calls).toEqual([['B','probe']]);
    expect(history()).toMatchObject({pendingTotal:0,waitingRecheckTotal:1,total:1});

    const healthy=host.status;
    const blockers=[{...healthy,login:'required'},{...healthy,quota:{...healthy.quota,five:{state:'full'}}},
      {...healthy,cooldown:'active',until:restEnd+180000},{...healthy,providerOn:false}];
    clock.advance(restEnd-start);
    for(const status of blockers){
      host.status=status;
      await drain();
      expect(db.query("SELECT count(*) AS count FROM jobs WHERE account_key='A'").get().count).toBe(0);
      expect(history()).toMatchObject({pendingTotal:0,waitingRechecks:[{account_key:'A',resting:false}],total:1});
      clock.advance(60000);
    }
    host.status=healthy;
    await drain();
    const jobs=db.query("SELECT state,due_at,dedupe_key FROM jobs WHERE account_key='A'").all();
    expect(jobs).toEqual([{state:'done',due_at:clock.now(),dedupe_key:`limit:A:${clock.now()}`}]);
    expect(history()).toMatchObject({pendingTotal:0,waitingRecheckTotal:0,total:2});
    expect(getRule(db,'A').next_quality).toBe(clock.now()+30*60000);
  }finally{await engine.stop();db.close();}
});

test('已确认的探针额度 429 只记录限流并停止后续糖果检测',async()=>{
  const {db,host,engine,drain}=await fixture();
  try{
    let requests=0;
    const adapter=new MagpieHost({fetcher:async()=>{requests++;return Response.json({error:{type:'usage_limit_reached'}},{status:429});}});
    host.capabilities=adapter.capabilities;host.probeOnce=adapter.probeOnce.bind(adapter);
    engine.submit({source:'batch',mode:'quality',accountKeys:['A'],requestId:'limited'});await drain();
    const [record]=listHistory(db).items;
    expect(record.category).toBe('limit');expect(record.evidence.map(row=>row.outcome)).toEqual(['limit','not_sent']);
    expect(requests).toBe(1);expect(host.calls).toHaveLength(0);
    expect(db.query("SELECT reason FROM holds WHERE account_key='A'").all()).toEqual([{reason:'limit'}]);
  }finally{await engine.stop();db.close();}
});

test('组合检测整轮完成前可读到糖果阶段、起始时间和已完成子项',async()=>{
  const {db,host,clock,engine}=await fixture();const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  host.runPinned=async()=>{entered.resolve();await gate.promise;return {outcome:'completed',text:'21'};};
  try{
    engine.submit({source:'batch',mode:'quality',accountKeys:['A'],requestId:'progress'});
    await engine.tick();await entered.promise;
    expect(readProgress(db,null,'progress')).toMatchObject({running:1,finished:0,stage:{item:'candy',items:2,completed:1,reserved_at:clock.now()}});
  }finally{gate.resolve();await Promise.all(engine.running);await engine.stop();db.close();}
});

test('迟到的低用量读数不能覆盖较新的满额读数',async()=>{
  const {db,engine}=await fixture();
  try{
    const quota=(readAt,used)=>({week:{state:used>=100?'full':'ok',used},five:{state:'unlimited'},report:{readAt}});
    engine.updateAccountStatus('A',{quota:quota(200,100)});
    engine.updateAccountStatus('A',{quota:quota(100,12),login:'required'});
    expect(engine.statusByKey.get('A')).toMatchObject({login:'required',quota:{week:{state:'full',used:100},report:{readAt:200}}});
    engine.updateAccountStatus('A',{quota:quota(300,8)});expect(engine.statusByKey.get('A').quota.week.used).toBe(8);
  }finally{await engine.stop();db.close();}
});

test('HTML 请求超时与截图失败分别记入历史',async()=>{
  const {db,host,engine,run}=await fixture();
  try {
    let renderCalls=0;
    engine.render=async()=>{renderCalls++;throw Error('render_failed');};
    const code=job=>JSON.parse(db.query('SELECT evidence_json FROM history WHERE run_id=?').get(job.job_id).evidence_json)[0].code;
    host.runPinned=async(account,settings,input,instructions,signal,options)=>{
      expect(options).toEqual({mode:'html'});
      throw new DOMException('Timed out','TimeoutError');
    };
    expect(code(await run('html'))).toBe('request_timeout');expect(renderCalls).toBe(0);
    host.runPinned=async()=>({outcome:'completed',text:'<html></html>'});
    expect(code(await run('html'))).toBe('html_failed');expect(renderCalls).toBe(1);
  } finally {await engine.stop();db.close();}
});

test('A 答错被停用，在禁用中手动答对恢复；未选择的 B 可以单独检测', async()=>{
  const {db,host,run}=await fixture();
  try {
    host.textReply={outcome:'completed',text:'18'};
    await run();
    expect(getAccount(db,'A')).toMatchObject({quality:'degraded',owner:'plugin',observed_on:0});
    host.textReply={outcome:'completed',text:'21'};
    await run(); await run('probe','B');
    expect(host.writes).toEqual([['A',false],['A',true]]);
    expect(host.calls).toEqual([['A','candy'],['A','candy'],['B','probe']]);
    expect(listHistory(db).total).toBe(3);
    expect(db.query("SELECT count(*) AS n FROM rules WHERE account_key='B'").get().n).toBe(0);
  } finally {db.close();}
});

test('新安装未配置透传时先跳过，配置后缺票仍关闭调度',async()=>{
  const {db,host,clock,run}=await fixture();
  try {
    host.probeReply={outcome:'unknown',code:'probe_no_first_ticket',gatewayRequestCount:1};
    for(const [configured,expected] of [[false,'probe_setup_required'],[true,'probe_missing_after_passthrough'],[null,'probe_no_first_ticket']]){
      host.status.ticketHeaderConfigured=configured;
      clock.advance(1000);
      await run('probe');
      const record=listHistory(db,{types:['skip','unknown']}).items[0];
      expect(record.category).toBe(configured===false?'skip':'unknown');
      expect(record.evidence[0]).toMatchObject({code:expected,gatewayRequestCount:configured===false?0:1});
      expect(getAccount(db,'A').observed_on).toBe(configured===false?1:0);
      if(configured===false){expect(host.calls).toEqual([]);expect(host.writes).toEqual([]);}
    }
  }finally{db.close();}
});

test('超过两次上限时探针零发送，糖果结果仍影响组合',async()=>{
  const {db,host,run}=await fixture();
  try {
    host.capabilities.probe={maxWire:3,coversHostRetries:true,accountBoundVerdict:true};
    await run('quality','A','batch');
    expect(host.calls).toEqual([['A','candy']]);
    expect(host.writes).toEqual([['A',false]]);
    expect(listHistory(db).items[0].evidence.map(sample=>sample.outcome)).toEqual(['unknown','pass']);
    expect(listHistory(db).items[0].category).toBe('unknown');
    host.textReply={outcome:'completed',text:'18'};
    await run('quality','A','batch');
    expect(host.calls).toEqual([['A','candy'],['A','candy']]);
    expect(host.writes).toEqual([['A',false]]);
  } finally {db.close();}
});

test('手动禁用不会因额度恢复就开启，但有效满血复测会开启',async()=>{
  const {db,host,clock,run,drain}=await fixture();
  try {
    userAction(db,'A',false,0,'manual-off',clock.now()); await drain();
    host.status.quota.week={state:'full',resetAt:clock.now()+10000};
    await run();
    expect(host.calls).toHaveLength(0);
    expect(host.writes).toEqual([['A',false]]);
    host.status.quota.week={state:'ok'}; await run();
    expect(host.writes).toEqual([['A',false],['A',true]]);
    expect(getAccount(db,'A').manual).toBe('auto');
  } finally {db.close();}
});

test('五分钟计划等待选择账号，到期探针未知禁用，下个周期通过后恢复',async()=>{
  const {db,engine,clock,host,drain}=await fixture();
  try {
    selectAccounts(db,3,[],host.rows,clock.now());
    saveSettings(db,4,{qualityMinutes:5,candy:false,htmlAuto:false},clock.now());
    clock.advance(5*60000);await drain();
    expect(listHistory(db).total).toBe(0);
    selectAccounts(db,5,['A'],host.rows,clock.now());
    host.capabilities.probe=false;
    clock.advance(5*60000-1);await drain();
    expect(listHistory(db).total).toBe(0);
    clock.advance(1);await drain();
    expect(listHistory(db).items[0]).toMatchObject({account_key:'A',category:'unknown',source:'scheduled',after_quality:'pending'});
    expect(host.writes).toEqual([['A',false]]);
    host.capabilities.probe={maxWire:1,coversHostRetries:true,accountBoundVerdict:true};
    clock.advance(5*60000);await drain();
    expect(listHistory(db).total).toBe(2);
    expect(listHistory(db).items[0].category).toBe('pass');
    expect(host.calls).toEqual([['A','probe']]);
    expect(host.writes).toEqual([['A',false],['A',true]]);
    expect(getAccount(db,'B').observed_on).toBe(1);
  } finally {await engine.stop();db.close();}
});

test('发送后重启，同轮不能重发',async()=>{
  const {db,host,clock,engine}=await fixture();
  try {
    engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'reserve'});
    const job=claim(db,engine.epoch,clock.now());
    expect(reserveAttempt(db,job,'probe',clock.now())).toBe(true);
    expect(reserveAttempt(db,job,'probe',clock.now())).toBe(false);
    const second=new Engine(db,host,{now:clock.now});
    expect(reserveAttempt(db,job,'probe',clock.now())).toBe(false);
    expect(claim(db,second.epoch,clock.now())).toBeNull();
    expect(db.query('SELECT state FROM jobs').get().state).toBe('interrupted');
  } finally {db.close();}
});

test('关停期间不检测，重启丢弃旧自动任务并按重启时间重新计时',async()=>{
  const {db,host,clock,engine}=await fixture();
  saveSettings(db,3,{qualityMinutes:5,htmlAuto:false,candy:false},clock.now());
  clock.advance(5*60000);
  engine.schedule(clock.now());
  const queued=db.query("SELECT job_id FROM jobs WHERE state='queued'").get().job_id;
  await engine.stop();
  clock.advance(3*3600000);
  await engine.tick();
  expect(host.calls).toEqual([]);
  const restarted=new Engine(db,host,{now:clock.now});
  try{
    expect(db.query('SELECT state FROM jobs WHERE job_id=?').get(queued).state).toBe('cancelled');
    expect(getRule(db,'A').next_quality).toBe(clock.now()+5*60000);
    const drain=async()=>{await restarted.tick();await Promise.all(restarted.running);};
    await drain();
    clock.advance(5*60000-1);await drain();
    expect(host.calls).toEqual([]);
    clock.advance(1);await drain();
    expect(host.calls).toEqual([['A','probe']]);
    expect(listHistory(db).total).toBe(1);
  }finally{await restarted.stop();db.close();}
});

test('定时检测不反复排队或记录静置，手动组检仍执行且保留登录保护',async()=>{
  const {db,host,clock,engine,drain}=await fixture();
  try{
    saveSettings(db,3,{qualityMinutes:5,htmlAuto:false,candy:false,restEnabled:true},clock.now());
    const initial=clock.now(),restEnd=initial+30*60000;
    db.query("UPDATE accounts SET rest_until=? WHERE account_key='A'").run(restEnd);
    clock.advance(5*60000);engine.schedule(clock.now());
    expect(getRule(db,'A').next_quality).toBe(restEnd);
    expect(db.query('SELECT count(*) AS count FROM jobs').get().count).toBe(0);
    host.status.login='required';
    engine.submit({source:'batch',mode:'quality',accountKeys:['A'],requestId:'group-login'});
    await drain();
    expect(host.calls).toEqual([]);
    expect(listHistory(db,{source:'batch'}).items[0].evidence[0].code).toBe('login_required');
    host.status.login='ok';
    clock.advance(1000);
    const stale=enqueue(db,{key:'A',source:'scheduled',mode:'quality',dedupe:'scheduled:old'},clock.now());
    engine.submit({source:'batch',mode:'quality',accountKeys:['A'],requestId:'group-now'});
    await drain();
    expect(db.query('SELECT state FROM jobs WHERE job_id=?').get(stale).state).toBe('cancelled');
    expect(host.calls).toEqual([['A','probe']]);
    expect(listHistory(db,{source:'batch'}).items[0].category).toBe('pass');
    expect(getRule(db,'A').next_quality).toBe(clock.now()+5*60000);
  }finally{await engine.stop();db.close();}
});

test('多选历史整批撤回、三秒截止、历史与图库独立清理',async()=>{
  const {db,clock,run}=await fixture();
  try {
    const one=await run(),two=await run();
    const ids=[one.job_id,two.job_id];
    const batch=hideBatch(db,'history',ids,null,clock.now());
    expect(listHistory(db).total).toBe(0);
    expect(undoBatch(db,batch.batchId,clock.now()+2999).restored).toBe(2);
    const again=hideBatch(db,'history',ids,null,clock.now());
    expect(()=>undoBatch(db,again.batchId,clock.now()+3000)).toThrow('undo_expired');
    db.query("INSERT INTO pictures(picture_id,account_key,run_id,captured_at,source,model,effort,width,height,webp) VALUES('p','A',?,?,'manual','demo','high',1,1,X'ff')").run(one.job_id,clock.now());
    clearKind(db,'history');
    expect(listPictures(db,'A')[0].run_id).toBeNull();
    const standalone=listHistory(db,{key:'A',includeHtml:true,types:[]});
    expect(standalone.total).toBe(1);
    expect(standalone.items[0].standalone_picture).toBe('p');
    clearKind(db,'image');expect(listPictures(db,'A')).toHaveLength(0);
  } finally {db.close();}
});
