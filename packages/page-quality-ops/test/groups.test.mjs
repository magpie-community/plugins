import {test,expect} from 'bun:test';
import {openStore} from '../src/db/open.mjs';
import {appState,getSettings,saveSettings,syncAccounts,syncProviderRules} from '../src/db/catalog.mjs';
import {changeGroup,accountPlan} from '../src/db/groups.mjs';
import {Engine} from '../src/runtime/engine.mjs';
import {preflight,readQuota} from '../src/host/eligibility.mjs';
import {FakeHost,FakeClock} from './support/fakes.mjs';
import {listedAccounts} from '../ui/account-list.js';

test('分组可创建、分配和移出账号，旧客户端的组周期不生效',()=>{
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost();
  try{
    syncAccounts(db,host.rows,'lab');saveSettings(db,1,{model:'gpt-test',effort:'medium'},clock.now());
    const defaults={model:'gpt-test',effort:'medium',customModels:[],probe:true,candy:true,qualityMinutes:30};
    const result=changeGroup(db,{action:'create',name:'free',model:'gpt-6-luna',effort:'low',minutes:5,expectedRev:2}, defaults,clock.now());
    const free=result.groups.find(group=>group.name==='free');
    changeGroup(db,{action:'assign',id:free.id,accountKeys:['A'],expectedRev:3},defaults,clock.now());
    expect(accountPlan(db,'A',defaults)).toMatchObject({model:'gpt-6-luna',effort:'low',qualityMinutes:30});
    changeGroup(db,{action:'assign',id:null,accountKeys:['A'],expectedRev:4},defaults,clock.now());
    expect(accountPlan(db,'A',defaults).model).toBe('gpt-test');
  }finally{db.close();}
});

test('静置排序按剩余时长双向切换，未静置和已到期排在末尾',()=>{
  const rows=[{accountKey:'A',label:'Alpha',restUntil:3000},{accountKey:'B',label:'Beta',restUntil:1000},
    {accountKey:'C',label:'Gamma',restUntil:2000},{accountKey:'D',label:'Delta'}];
  expect(listedAccounts(rows,'','rest',false,1000).map(row=>row.accountKey)).toEqual(['C','A','B','D']);
  expect(listedAccounts(rows,'','rest',true,1000).map(row=>row.accountKey)).toEqual(['A','C','B','D']);
});

test('账号搜索、账号排序、额度排序和调度排序可重复切换',()=>{
  const rows=[
    {accountKey:'1',label:'10 Alpha',user:'free@example',observedOn:true,quota:{week:{state:'ok',used:50},five:{state:'ok',used:20}}},
    {accountKey:'2',label:'Beta',user:'plus@example',observedOn:false,quota:{week:{state:'full'},five:{state:'ok',used:5}}},
    {accountKey:'3',label:'2 Gamma',user:'other@example',observedOn:true,quota:{week:{state:'ok',used:10},five:{state:'ok',used:90}}},
    {accountKey:'4',label:'Delta',observedOn:false,quota:{week:{state:'unknown'},five:{state:'ok',used:0}}},
  ];
  expect(listedAccounts(rows,'FREE','name',false).map(row=>row.accountKey)).toEqual(['1']);
  const keys=(sort,reverse)=>listedAccounts(rows,'',sort,reverse).map(row=>row.accountKey);
  expect(keys('name',false)).toEqual(['3','1','2','4']);
  expect(keys('name',true)).toEqual(['4','2','1','3']);
  expect(keys('quota',false)).toEqual(['1','3','2','4']);
  expect(keys('quota',true)).toEqual(['4','2','3','1']);
  expect(keys('routing',false)).toEqual(['3','1','2','4']);
  expect(keys('routing',true)).toEqual(['2','4','3','1']);
});

test('Free 组和 Plus 组用全局周期发送各自模型，删除组后恢复默认模型',async()=>{
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost();
  const engine=new Engine(db,host,{now:clock.now,syncProviderPool:syncProviderRules});
  const sent=[];
  host.runPinned=async(account,settings)=>{sent.push([account.accountKey,settings.model,settings.effort]);return host.textReply;};
  const change=command=>changeGroup(db,{...command,expectedRev:appState(db).config_rev},getSettings(db),clock.now());
  const tick=async()=>{await engine.tick();await Promise.all(engine.running);};
  try{
    saveSettings(db,1,{model:'gpt-test',effort:'medium',qualityMinutes:5,candy:true,probe:false,htmlAuto:false},clock.now());
    await engine.reload();
    const free=change({action:'create',name:'Free',model:'gpt-6-luna',effort:'low',minutes:2}).groups[0];
    const plus=change({action:'create',name:'Plus',model:'gpt-6.2',effort:'high',minutes:3}).groups[1];
    change({action:'assign',id:free.id,accountKeys:['A']});
    change({action:'assign',id:plus.id,accountKeys:['B']});
    clock.advance(180000);await tick();expect(sent).toEqual([]);
    clock.advance(120000);await tick();await tick();expect([...sent].sort()).toEqual([['A','gpt-6-luna','low'],['B','gpt-6.2','high']]);
    const history=db.query('SELECT account_key,model,effort FROM history ORDER BY finished_at').all();
    expect(history.map(row=>[row.account_key,row.model,row.effort]).sort()).toEqual([...sent].sort());
    change({action:'delete',id:plus.id});
    engine.submit({source:'manual',accountKey:'B',mode:'candy',requestId:'after-delete'});
    await tick();expect(sent.at(-1)).toEqual(['B','gpt-test','medium']);
  }finally{await engine.stop();db.close();}
});

test('未分组关闭时，定时及批量仍按两个组独立选择的项目执行',async()=>{
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost();
  const engine=new Engine(db,host,{now:clock.now,syncProviderPool:syncProviderRules});
  const change=command=>changeGroup(db,{...command,expectedRev:appState(db).config_rev},getSettings(db),clock.now());
  const tick=async()=>{await engine.tick();while(engine.running.size)await Promise.all(engine.running);};
  try{
    saveSettings(db,1,{model:'gpt-test',effort:'medium',probe:false,candy:false,htmlAuto:false,qualityMinutes:1},clock.now());
    await engine.reload();
    const free=change({action:'create',name:'Free',probe:true,candy:false}).groups[0];
    const plus=change({action:'create',name:'Plus',probe:false,candy:true}).groups[1];
    change({action:'assign',id:free.id,accountKeys:['A']});change({action:'assign',id:plus.id,accountKeys:['B']});
    clock.advance(60000);await tick();
    expect(host.calls.sort()).toEqual([['A','probe'],['B','candy']]);
    change({action:'update',id:free.id,name:'Free',probe:false,candy:false});host.calls.length=0;
    engine.submit({source:'batch',mode:'quality',accountKeys:['A','B'],requestId:'group-methods'});await tick();
    expect(host.calls).toEqual([['B','candy']]);
    engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'single-method'});await tick();
    expect(host.calls.at(-1)).toEqual(['A','probe']);
  }finally{await engine.stop();db.close();}
});

test('关闭分组只取消自动任务，跨组手动降智检测按各自模型执行且略过静置',async()=>{
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost();
  const engine=new Engine(db,host,{now:clock.now,syncProviderPool:syncProviderRules,render:async()=>null});
  const sent=[];
  host.runPinned=async(account,settings,_input,instructions)=>{
    sent.push([account.accountKey,settings.model,settings.effort,instructions.includes('HTML')?'html':'candy']);return host.textReply;
  };
  const change=command=>changeGroup(db,{...command,expectedRev:appState(db).config_rev},getSettings(db),clock.now());
  const tick=async()=>{await engine.tick();await Promise.all(engine.running);};
  try{
    saveSettings(db,1,{model:'gpt-test',effort:'medium',probe:false,candy:true,htmlAuto:false,qualityMinutes:1},clock.now());
    await engine.reload();
    const [group]=change({action:'create',name:'Plus',model:'gpt-other',effort:'high'}).groups;
    change({action:'assign',id:group.id,accountKeys:['A']});
    clock.advance(60000);engine.schedule(clock.now());
    const pending=engine.submit({source:'manual',mode:'html',accountKey:'A',requestId:'before-group-pause'});
    change({action:'update',id:group.id,name:group.name,enabled:false});
    expect(db.query('SELECT state FROM jobs WHERE job_id=?').get(pending.jobIds[0]).state).toBe('queued');
    expect(db.query("SELECT state FROM jobs WHERE account_key='A' AND source='scheduled'").get().state).toBe('cancelled');
    await tick();
    expect(sent.sort()).toEqual([['A','gpt-other','high','html'],['B','gpt-test','medium','candy']]);
    db.query('UPDATE accounts SET rest_until=?').run(clock.now()+3600000);
    engine.submit({source:'batch',mode:'quality',accountKeys:['A','B'],requestId:'cross-group'});await tick();
    expect(sent.slice(2).sort()).toEqual([['A','gpt-other','high','candy'],['B','gpt-test','medium','candy']]);
    engine.submit({source:'manual',mode:'probe',accountKey:'A',requestId:'manual-probe-off'});await tick();
    expect(host.calls).toEqual([['A','probe']]);
    expect(db.query("SELECT next_quality FROM rules WHERE account_key='A'").get().next_quality).toBeNull();
    saveSettings(db,appState(db).config_rev,{ungroupedEnabled:false},clock.now());
    change({action:'update',id:group.id,name:group.name,enabled:true});
    clock.advance(60000);await tick();
    expect(sent.slice(4)).toEqual([['A','gpt-other','high','candy']]);
  }finally{await engine.stop();db.close();}
});

test('Free 原生 30 天额度可检测，满额、过期和非 Free 缺双窗仍按前置检查处理',()=>{
  const now=Date.now(),row=new FakeHost().rows[0];
  function reason(plan,used,age=0){
    const card={provider:'codex',user:row.user,plan,readAt:new Date(now-age).toISOString(),windows:[{name:'30 days',used}]};
    return preflight({login:'ok',cooldown:'clear',quota:readQuota({data:[card]},row,now)});
  }
  expect(reason('free',0)).toBe(null);expect(reason('free',100)).toBe('quota_month_full');
  expect(reason('free',0,61000)).toBe('quota_unknown');expect(reason('plus',0)).toBe('quota_unknown');
});
