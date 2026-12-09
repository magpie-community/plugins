import {test,expect} from 'bun:test';
import {openStore} from '../src/db/open.mjs';
import {saveSettings,selectAccounts,getAccount,getSettings} from '../src/db/catalog.mjs';
import {Engine} from '../src/runtime/engine.mjs';
import {FakeHost,FakeClock} from './support/fakes.mjs';
import {recoveryCandidate,recordRecovery} from '../src/runtime/quality-recovery.mjs';

const minute=60000;

test('额度未知的备用账号不能阻挡缺号补位',()=>lab(async({host,engine,db,clock})=>{
  engine.window.sessions.set('user',{key:'A',last:clock.now(),inflight:1});
  engine.updateAccountStatus('B',{...host.status,quota:{week:{state:'unknown'},five:{state:'unknown'}}});
  expect(recoveryCandidate(engine,clock.now(),getSettings(db))).toEqual({key:'D',reason:'shortage'});
}));

test('窗口外单独持有门票隔离的账号在到期后能恢复调度',()=>lab(async({host,db,clock,tick})=>{
  db.exec("DELETE FROM recovery_checks;DELETE FROM holds WHERE reason='quality';UPDATE accounts SET quality='pending',rest_until=NULL WHERE account_key='D'");
  db.query("INSERT INTO holds VALUES('D','baseline',NULL,?)").run(clock.now());
  recordRecovery(db,'D',{holdsToAdd:['baseline'],holdsToRelease:[]},clock.now());
  await tick();expect(host.calls.filter(([key])=>key==='D')).toEqual([]);
  clock.advance(10*minute);await tick();await tick();
  expect(getAccount(db,'D')).toMatchObject({observed_on:1,quality:'healthy'});
  expect(db.query("SELECT 1 FROM recovery_checks WHERE account_key='D'").get()).toBeNull();
}));

async function lab(operation){
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  const keys=['A','B','C','D','E','F'];
  host.rows=keys.map(key=>({...host.rows[0],accountKey:key,hostId:key,pin:`codex/${key}`,user:`${key}@example.test`,observedOn:key<'C'}));
  const engine=new Engine(db,host,{now:clock.now});
  try{
    const rows=await engine.reload();
    saveSettings(db,1,{dynamicWindow:true,recoveryMinutes:60,minimumRestMinutes:10,qualityMinutes:120,
      restMinutes:90,idleMinutes:240,model:'gpt-test',effort:'medium',probe:false,candy:true,htmlAuto:false},clock.now());
    selectAccounts(db,2,keys,rows,clock.now());
    db.exec("UPDATE accounts SET quality='healthy'; UPDATE accounts SET owner='plugin' WHERE observed_on=0");
    const full={...host.status,quota:{five:{state:'ok'},week:{state:'full'}}};
    host.eligibility=async account=>account.accountKey==='C'?full:structuredClone(host.status);
    db.query("INSERT INTO holds VALUES('C','quota',NULL,?)").run(clock.now());
    for(const [key,age] of [['F',6],['E',12],['D',35]]){
      const failed=clock.now()-age*minute;
      db.query("UPDATE accounts SET quality='degraded',rest_until=? WHERE account_key=?").run(failed+90*minute,key);
      db.query("INSERT INTO holds VALUES(?,'quality',NULL,?)").run(key,failed);
      db.query('INSERT INTO recovery_checks VALUES(?,?,NULL)').run(key,failed);
    }
    host.recentConversationAccounts=async()=>new Map(['A','B'].map(key=>[key,{key,last:clock.now(),inflight:1}]));
    const tick=async()=>{await engine.tick();while(engine.running.size)await Promise.all(engine.running);};
    await operation({db,host,engine,clock,tick});
  }finally{await engine.stop();db.close();}
}

test('缺号按最近降智时间顺序逐个复测，达到最低时长可提前补位，补够即停',()=>lab(async({db,host,clock,tick})=>{
  const retests=[];
  host.runPinned=async account=>{
    if(account.accountKey>='D')retests.push(account.accountKey);
    return {outcome:'completed',text:account.accountKey==='D'?'18':'21'};
  };
  await tick();expect(retests).toEqual(['D']);
  expect(db.query("SELECT failed_at FROM recovery_checks WHERE account_key='D'").get().failed_at).toBe(clock.now());
  await tick();expect(retests).toEqual(['D','E']);
  await tick();clock.advance(5*minute);await tick();
  expect(retests).toEqual(['D','E']);expect(getAccount(db,'E').observed_on).toBe(1);
  expect(getAccount(db,'F').observed_on).toBe(0);
}));

test('达到最低门槛才补位；额度、登录和 429 跳过保留降智时间',()=>lab(async({db,host,clock,tick})=>{
  const original=host.eligibility;
  host.eligibility=async account=>account.accountKey==='D'?{...host.status,login:'required'}:
    account.accountKey==='E'?{...host.status,cooldown:'active'}:original(account);
  const before=db.query('SELECT account_key,failed_at FROM recovery_checks ORDER BY account_key').all();
  await tick();await tick();clock.advance(4*minute-1);await tick();
  expect(host.calls.filter(([key])=>key>='D')).toEqual([]);
  expect(db.query('SELECT account_key,failed_at FROM recovery_checks ORDER BY account_key').all()).toEqual(before);
  clock.advance(1);await tick();await tick();
  expect(host.calls.filter(([key])=>key>='D')).toEqual([['F','candy']]);
  expect(getAccount(db,'F').observed_on).toBe(1);
}));

test('窗口外按低频和原静置到期复测，手动禁用账号通过也恢复',()=>lab(async({db,host,clock,tick})=>{
  host.recentConversationAccounts=async()=>new Map([['A',{key:'A',last:clock.now(),inflight:1}]]);
  db.exec("UPDATE accounts SET manual='manual_off' WHERE account_key='F'");
  await tick();clock.advance(55*minute-1);await tick();
  expect(host.calls.filter(([key])=>key>='D')).toEqual([]);
  clock.advance(1);await tick();await tick();
  expect(host.calls.filter(([key])=>key>='D')).toEqual([['D','candy']]);
  expect(getAccount(db,'D').observed_on).toBe(1);
  clock.advance(40*minute);await tick();await tick();await tick();
  expect(getAccount(db,'E').observed_on).toBe(1);expect(getAccount(db,'F').observed_on).toBe(1);
}));
