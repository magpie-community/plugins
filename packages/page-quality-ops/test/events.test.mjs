import { expect, test } from 'bun:test';
import { appState, getRule, saveSettings, selectAccounts } from '../src/db/catalog.mjs';
import { openStore } from '../src/db/open.mjs';
import { Engine } from '../src/runtime/engine.mjs';
import { FakeClock, FakeHost } from './support/fakes.mjs';
import { readProgress } from '../src/db/progress.mjs';
import { listHistory } from '../src/db/records.mjs';
import { enqueue } from '../src/runtime/queue.mjs';

async function withFeed(operation) {
  const db = openStore(':memory:');
  const clock = new FakeClock();
  const host = new FakeHost();
  host.rows.push({...host.rows[0], accountKey:'C', hostId:'C', kind:'key'});
  host.capabilities.event5xx = true;
  let messages = [];
  let sequence = 0;
  host.readEvents = async () => messages.splice(0);
  const engine = new Engine(db, host, {now:clock.now});
  try {
    const rows = await engine.reload();
    saveSettings(db, 1, {probe:false, candy:true, model:'gpt-test', effort:'medium', htmlAuto:false, trigger5xx:true});
    selectAccounts(db, 2, rows.map(row => row.accountKey), rows, clock.now());
    function send(overrides = {}) {
      const cursor = String(++sequence);
      const event = {eventId:`event-${cursor}`, attemptId:`try-${cursor}`, accountKey:'A', origin:'business', channel:'direct', statusSource:'upstream', httpStatus:503, ...overrides};
      messages.push({cursor, event});
      return event;
    }
    const jobs = () => db.query("SELECT account_key,state FROM jobs WHERE source='event' ORDER BY rowid").all();
    const drain = async () => {
      await engine.tick();
      await Promise.all(engine.running);
      await engine.tick();
    };
    await operation({db, engine, host, clock, send, jobs, drain});
  } finally {await engine.stop();db.close();}
}

test('503 只给失败的 OAuth 账号排检测，回退成功、自测、网关错误和无归属事件均跳过', () => withFeed(async ({db, host, send, jobs, drain, clock}) => {
  const normalDue = getRule(db, 'A').next_quality;
  send();
  send({accountKey:'B', httpStatus:200});
  send({statusSource:'gateway', httpStatus:502});
  send({origin:'self_test'});
  send({accountKey:null});
  send({accountKey:'C'});
  await drain();
  expect(jobs()).toEqual([{account_key:'A', state:'done'}]);
  expect(host.calls).toEqual([['A','candy']]);
  expect(appState(db).feed_cursor).toBe('6');
  send({statusSource:'upstream_stream', httpStatus:200, streamStatus:503});
  await drain();
  expect(host.calls).toEqual([['A','candy'],['A','candy']]);
  expect(getRule(db, 'A').next_quality).toBe(normalDue);
  saveSettings(db, appState(db).config_rev, {trigger5xx:false}, clock.now());
  send();await drain();
  expect(jobs()).toHaveLength(2);
  expect(host.writes).toEqual([]);
}));

test('静置期间接收的多个 503 不进入进度，到期只执行一轮', () => withFeed(async ({db,host,clock,send,jobs,drain}) => {
  const restEnd=clock.now()+90000;
  db.query("UPDATE accounts SET rest_until=? WHERE account_key='A'").run(restEnd);
  const first=send();send();send(first);
  await drain();
  expect(appState(db).feed_cursor).toBe('3');
  expect(jobs()).toEqual([]);
  expect(readProgress(db,null)).toMatchObject({total:0,queued:0,running:0});
  expect(listHistory(db,{pending:true,now:clock.now()}).pendingTotal).toBe(0);
  clock.advance(restEnd-clock.now()-1);await drain();expect(host.calls).toEqual([]);
  clock.advance(1);await drain();
  expect(jobs()).toEqual([{account_key:'A',state:'done'}]);
  expect(host.calls).toEqual([['A','candy']]);
  send(first);await drain();expect(jobs()).toHaveLength(1);
}));

test('重启把旧版尚未到期的 5xx 队列转为等待，到期后不会漏测', () => withFeed(async ({db,host,clock,engine}) => {
  const restEnd=clock.now()+90000;
  db.query("UPDATE accounts SET rest_until=? WHERE account_key='A'").run(restEnd);
  enqueue(db,{key:'A',source:'event',mode:'quality',dedupe:'legacy-rest-event'},restEnd);
  await engine.stop();
  const next=new Engine(db,host,{now:clock.now});
  try{
    await next.reload();await next.tick();
    expect(readProgress(db,null)).toMatchObject({total:0,queued:0});
    expect(host.calls).toEqual([]);
    clock.advance(90000);await next.tick();await Promise.all(next.running);
    expect(host.calls).toEqual([['A','candy']]);
    expect(db.query("SELECT state FROM jobs WHERE source='event' ORDER BY rowid").all()).toEqual([{state:'cancelled'},{state:'done'}]);
  }finally{await next.stop();}
}));

test('HTML 运行时合并两条 5xx，质量轮运行中再合并，轮后新错误同秒可再入队', () => withFeed(async ({host, engine, send, jobs, drain}) => {
  const htmlStarted = Promise.withResolvers(), finishHtml = Promise.withResolvers();
  const candyStarted = Promise.withResolvers(), finishCandy = Promise.withResolvers();
  engine.render = async () => {htmlStarted.resolve();return finishHtml.promise;};
  const original = host.runPinned.bind(host);
  host.runPinned = async (...args) => {
    const result = await original(...args);
    if (!args[3].includes('HTML')) {candyStarted.resolve();await finishCandy.promise;}
    return result;
  };
  try {
    engine.submit({source:'manual', mode:'html', accountKey:'A', requestId:'manual-html'});
    await engine.tick();await htmlStarted.promise;
    const first = send();send();await engine.tick();
    expect(jobs()).toEqual([{account_key:'A', state:'queued'}]);
    finishHtml.resolve(null);await Promise.all(engine.running);
    await engine.tick();await candyStarted.promise;
    send();send({statusSource:'upstream_stream',httpStatus:200,streamStatus:503,attemptId:first.attemptId});
    await engine.tick();expect(jobs()).toEqual([{account_key:'A',state:'running'}]);
    finishCandy.resolve();await Promise.all(engine.running);
    send(first);await drain();expect(jobs()).toHaveLength(1);
    send();await drain();expect(jobs()).toHaveLength(2);
    expect(host.calls).toEqual([['A','html'],['A','candy'],['A','candy']]);
  } finally {finishHtml.resolve(null);finishCandy.resolve();}
}));

test('BPS 的错误只运行糖果观察，答对后保留直连质量隔离', () => withFeed(async ({db, host, send, drain}) => {
  const {rule_id} = getRule(db,'A');
  db.query("INSERT INTO holds VALUES ('A','quality',?,0)").run(rule_id);
  db.exec("UPDATE accounts SET quality='degraded',observed_on=0,owner='plugin' WHERE account_key='A'");
  host.rows[0].observedOn=false;
  const calls=[];
  host.runBpsCandy = async (account) => {calls.push(account.accountKey);return {outcome:'completed',text:'21'};};
  send({channel:'bps'});await drain();
  expect(calls).toEqual(['A']);expect(host.calls).toEqual([]);
  expect(db.query("SELECT quality,observed_on FROM accounts WHERE account_key='A'").get()).toEqual({quality:'degraded',observed_on:0});
  expect(db.query("SELECT reason FROM holds WHERE account_key='A'").all()).toEqual([{reason:'quality'}]);
  expect(host.writes).toEqual([]);
}));
