import { appState,getAccount,getRule,getSettings } from '../db/catalog.mjs';
import { withWrite } from '../db/open.mjs';
import { holdsFor,queueAction,quotaHeldSince } from './actions.mjs';
import { enqueue } from './queue.mjs';
import { accountPlan } from '../db/groups.mjs';
import { requiredWindows } from '../host/eligibility.mjs';

export async function reconcileDue(engine,time,windowKeys=null) {
  const {db,host,epoch}=engine;
  const signal=engine.work.signal;
  const state=appState(db);
  if(state.worker_epoch!==epoch || state.paused)return;
  const recheckKeys=windowKeys && new Set(windowKeys);
  if(recheckKeys){
    for(const [key,status] of engine.statusByKey){
      if(status.login==='required' || status.providerOn===false || status.cooldown==='active')recheckKeys.add(key);
    }
  }
  const due=db.query(`SELECT a.*,r.rule_id,r.rule_rev FROM accounts a JOIN rules r USING(account_key) WHERE r.selected=1 AND a.present=1
    AND (? IS NULL OR a.account_key IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM holds h WHERE h.account_key=a.account_key))
    AND (quota_check_at IS NULL OR quota_check_at<=? OR limit_check_at<=?) AND NOT EXISTS
    (SELECT 1 FROM jobs j WHERE j.account_key=a.account_key AND j.state='running') ORDER BY COALESCE(quota_check_at,0),a.account_key LIMIT 2`).all(recheckKeys?1:null,JSON.stringify([...(recheckKeys??[])]),time,time);
  for(const row of due) {
    if(signal.aborted)return;
    const key=row.account_key;
    const prior=holdsFor(db,key);
    const settings=accountPlan(db,key,getSettings(db));
    const account=engine.catalog.find(entry=>entry.accountKey===key) ?? await host.readRouting(key).catch(()=>null);
    if(signal.aborted)return;
    if(!account) {db.query('UPDATE accounts SET quota_check_at=? WHERE account_key=?').run(time+60000,key);continue;}
    const snapshot=await host.eligibility(account,settings.model,{refresh:prior.includes('quota') || prior.includes('limit'),quotaSince:quotaHeldSince(db,key)});
    if(signal.aborted)return;
    if(!snapshot) continue;
    withWrite(db,()=>{
      const actual=getAccount(db,key), rule=getRule(db,key), current=appState(db);
      if(current.paused || current.worker_epoch!==epoch || current.policy_rev!==state.policy_rev || !rule?.selected || rule.rule_rev!==row.rule_rev ||
        !actual?.present || actual.intent_rev!==row.intent_rev || actual.risk_rev!==row.risk_rev ||
        db.query("SELECT 1 FROM jobs WHERE account_key=? AND mode='quality' AND state='running'").get(key))return;
      const readAt=snapshot.quota?.report?.readAt;
      if(Number.isFinite(readAt) && readAt<engine.statusByKey.get(key)?.quotaReadAt)return;
      engine.updateAccountStatus(key,snapshot);
      const windows=requiredWindows(snapshot.quota);
      const full=windows.some(win=>win.state==='full');
      const available=windows.every(win=>['ok','unlimited'].includes(win.state));
      let changed=false;
      if(full && settings.quotaProtection) changed=!!db.query("INSERT OR IGNORE INTO holds VALUES (?,'quota',?,?)").run(key,rule.rule_id,time).changes;
      if(available)changed=!!db.query("DELETE FROM holds WHERE account_key=? AND reason='quota'").run(key).changes || changed;
      if(snapshot.cooldown==='active') changed=!!db.query("INSERT OR IGNORE INTO holds VALUES (?,'limit',?,?)").run(key,rule.rule_id,time).changes || changed;
      const nextQuota=Math.min(time+60000,...windows.filter(win=>win.state==='full' && win.resetAt>time).map(win=>win.resetAt));
      const holds=holdsFor(db,key);
      const plan=accountPlan(db,key,getSettings(db));
      const resting=plan.restEnabled && actual.rest_until>time;
      const nextLimit=holds.includes('limit') ? snapshot.until>time ? snapshot.until : snapshot.cooldown==='clear' && resting ? actual.rest_until : time+60000 : null;
      const manual=changed && actual.manual==='manual_on' ? 'auto':actual.manual;
      db.query('UPDATE accounts SET quota_check_at=?,limit_check_at=?,manual=?,risk_rev=risk_rev+? WHERE account_key=?').run(nextQuota,nextLimit,manual,Number(changed),key);
      const lateLimit=row.limit_check_at==null || row.limit_check_at<=time;
      if(!resting && (!windowKeys || (windowKeys.has(key) && !holds.includes('quality'))) && lateLimit && holds.includes('limit') &&
        snapshot.cooldown==='clear' && available && snapshot.login==='ok' && snapshot.providerOn===true && (plan.probe||plan.candy) && plan.autoEnabled) {
        const pending=db.query("SELECT 1 FROM jobs WHERE account_key=? AND mode='quality' AND state IN ('queued','running')").get(key);
        if(!pending) enqueue(db,{key,source:'scheduled',mode:'quality',dedupe:`limit:${key}:${time}`},time);
      }
      const pending=db.query("SELECT 1 FROM route_actions WHERE account_key=? AND status IN ('queued','prepared','sent','uncertain')").get(key);
      if(pending) return;
      const wantsOff=holds.length && manual!=='manual_on' && actual.observed_on===1;
      const wantsOn=!holds.length && manual==='auto' && actual.owner==='plugin' && actual.observed_on===0 && available && snapshot.cooldown==='clear' && snapshot.login==='ok' && snapshot.providerOn===true;
      if(wantsOff||wantsOn)queueAction(db,{key,enabled:!!wantsOn,origin:'auto',ruleId:rule.rule_id,revision:actual.intent_rev,epoch},time);
    });
  }
}
