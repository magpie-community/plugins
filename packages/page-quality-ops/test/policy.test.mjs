import { test,expect } from 'bun:test';
import { countOAuthRound } from '../src/domain/oauth401.mjs';
import { openStore } from '../src/db/open.mjs';
import { consumeEvent } from '../src/runtime/events.mjs';
import { saveSettings,selectAccounts } from '../src/db/catalog.mjs';
import { FakeHost,FakeClock } from './support/fakes.mjs';
import { Engine } from '../src/runtime/engine.mjs';

test('OAuth 401 按完整轮次计数，跳过不计数，含模型跳过需同代撤销',()=>{
  const base={rule:{count401:5,max401:6,credential_epoch:'e1',revoked_epoch:'e1'},kind:'oauth',credential:{epoch:'e1',current401:'yes'}};
  expect(countOAuthRound({...base,samples:[{outcome:'own_401',epoch:'e1',direct:true}]}).count).toBe(6);
  expect(countOAuthRound({...base,samples:[],skipped:true}).count).toBe(5);
  expect(countOAuthRound({...base,credential:{epoch:'e1',current401:'yes'},samples:[{outcome:'own_401',epoch:'e1',direct:true},{outcome:'model_unavailable'}]}).count).toBe(6);
  expect(countOAuthRound({...base,credential:{epoch:'e1',current401:'yes'},samples:[{outcome:'own_401',epoch:'e1',direct:true},{outcome:'model_unavailable'}],rule:{...base.rule,revoked_epoch:null}}).count).toBe(0);
  expect(countOAuthRound({...base,kind:'key',samples:[{outcome:'own_401',epoch:'e1',direct:true}]}).count).toBe(0);
});

test('无账号归属或非业务来源的 5xx 不排队，可信事件按 event 和 attempt 去重',async()=>{
  const db=openStore(':memory:'),host=new FakeHost(),clock=new FakeClock();
  const engine=new Engine(db,host,{now:clock.now});const rows=await engine.reload();saveSettings(db,1,{model:'gpt-test',effort:'medium',trigger5xx:true});selectAccounts(db,2,['A'],rows,clock.now());
  try {
    expect(consumeEvent(db,{eventId:'route',attemptId:'1',accountKey:null,origin:'business',statusSource:'upstream',httpStatus:503},'c1',clock.now())).toBeNull();
    expect(consumeEvent(db,{eventId:'e',attemptId:'1',accountKey:'A',origin:'business',statusSource:'upstream',httpStatus:503,channel:'direct'},'c2',clock.now())).toBeString();
    expect(consumeEvent(db,{eventId:'e',attemptId:'1',accountKey:'A',origin:'business',statusSource:'upstream',httpStatus:503,channel:'direct'},'c3',clock.now())).toBeTruthy();
    expect(db.query("SELECT count(*) AS count FROM jobs WHERE account_key='A'").get().count).toBe(1);
    expect(consumeEvent(db,{eventId:'bps',attemptId:'2',accountKey:'A',origin:'business',statusSource:'upstream',httpStatus:503,channel:'bps'},'c4',clock.now())).toBeString();
  } finally {await engine.stop();db.close();}
});
