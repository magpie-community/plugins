import { expect,test } from 'bun:test';
import { openStore } from '../src/db/open.mjs';
import { getRule,saveSettings,selectAccounts } from '../src/db/catalog.mjs';
import { Engine } from '../src/runtime/engine.mjs';
import { FakeHost,FakeClock } from './support/fakes.mjs';

async function cleanupFixture(action){
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  host.capabilities.credentialEvidence=true;
  host.readCredentialEvidence=async()=>({epoch:'fixture-1',current401:'yes'});
  host.textReply={outcome:'unknown',code:'auth_refused',authEvidence:{accountKey:'A',outcome:'own_401',direct:true,epoch:'fixture-1',revocationCode:'token_revoked'}};
  const engine=new Engine(db,host,{now:clock.now});
  try{
    const rows=await engine.reload();
    saveSettings(db,1,{probe:false,htmlAuto:false,model:'gpt-test',effort:'medium'});
    selectAccounts(db,2,['A','B'],rows,clock.now());
    const run=async(key='A')=>{
      const {jobIds}=engine.submit({source:'manual',mode:'candy',accountKey:key,requestId:crypto.randomUUID()});
      await engine.tick();await Promise.all(engine.running);await engine.tick();
      expect(db.query('SELECT state FROM jobs WHERE job_id=?').get(jobIds[0]).state).toBe('done');
    };
    await action({db,host,run});
  }finally{await engine.stop();db.close();}
}

test('达到六轮只清理对应 OAuth 规则和它的历史，对照记录与账号仍在',()=>cleanupFixture(async({db,host,run})=>{
  await run('B');
  for(let round=0;round<5;round++)await run();
  expect(getRule(db,'A').count401).toBe(5);
  await run();
  expect(getRule(db,'A')).toBeNull();expect(getRule(db,'B')).not.toBeNull();
  expect(db.query('SELECT count(*) AS n FROM accounts').get().n).toBe(2);
  expect(db.query("SELECT count(*) AS n FROM history WHERE account_key='A'").get().n).toBe(0);
  expect(db.query("SELECT count(*) AS n FROM history WHERE account_key='B'").get().n).toBe(1);
  expect(host.writes).toEqual([]);
}));

test('持有质量隔离时保留规则，凭据在轮次中更换不累加旧证据',()=>cleanupFixture(async({db,host,run})=>{
  const rule=getRule(db,'A');
  db.query("UPDATE rules SET max401=1 WHERE rule_id=?").run(rule.rule_id);
  db.query("INSERT INTO holds VALUES('A','quality',?,0)").run(rule.rule_id);
  await run();expect(getRule(db,'A').count401).toBe(1);
  db.query("UPDATE rules SET max401=6,count401=5 WHERE rule_id=?").run(rule.rule_id);
  let reads=0;host.readCredentialEvidence=async()=>({epoch:++reads===1?'fixture-1':'fixture-2',current401:'yes'});
  await run();expect(getRule(db,'A').count401).toBe(0);expect(getRule(db,'A').revoked_epoch).toBeNull();
}));
