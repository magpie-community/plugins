import { appState, getAccount } from '../db/catalog.mjs';
import { withWrite } from '../db/open.mjs';
import { once } from './queue.mjs';
import { requiredWindows } from '../host/eligibility.mjs';

export const holdsFor = (db,key) => db.query('SELECT reason FROM holds WHERE account_key=? ORDER BY reason').all(key).map(row=>row.reason);
export const quotaHeldSince = (db,key) => db.query("SELECT since_at FROM holds WHERE account_key=? AND reason='quota'").get(key)?.since_at ?? null;
export function queueAction(db,{key,jobId=null,ruleId=null,origin,enabled,revision,epoch,requestId=null},now) {
  const actionId=crypto.randomUUID();
  db.query(`INSERT INTO route_actions(action_id,account_key,job_id,rule_id,origin,desired_on,intent_rev,worker_epoch,request_id,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,'queued',?)`).run(actionId,key,jobId,ruleId,origin,Number(enabled),revision,epoch,requestId,now);
  return actionId;
}

export function userAction(db,key,enabled,revision,requestId,now) {
  if(typeof enabled!=='boolean') throw Error('invalid_enabled');
  return once(db,requestId,{key,enabled,revision},now,() => {
    const row=getAccount(db,key);
    if(!row?.present) throw Error('account_unavailable');
    if(row.intent_rev!==revision) throw Error('revision_conflict');
    db.query('UPDATE accounts SET intent_rev=intent_rev+1 WHERE account_key=?').run(key);
    db.query("UPDATE route_actions SET status='cancelled' WHERE account_key=? AND status IN ('queued','prepared','uncertain')").run(key);
    const actionId=queueAction(db,{key,enabled,origin:'user',revision:revision+1,epoch:appState(db).worker_epoch,requestId},now);
    return {actionId,intentRev:revision+1,observedOn:row.observed_on,actionStatus:'queued'};
  });
}

function settle(db,action,status,readback,reason=null) {
  db.query('UPDATE route_actions SET status=?,readback_on=?,reason_code=? WHERE action_id=?').run(status,readback,reason,action.action_id);
  if(action.job_id) db.query('UPDATE history SET after_on=COALESCE(?,after_on),action_status=? WHERE run_id=?').run(readback,status,action.job_id);
}

function passedDirectQuality(db,action){
  if(!action.job_id)return false;
  return !!db.query(`SELECT 1 FROM jobs j WHERE j.job_id=? AND j.account_key=? AND j.mode='quality' AND j.state='done'
    AND coalesce(json_extract(j.options_json,'$.channel'),'direct')='direct' AND json_array_length(j.options_json,'$.items')>0
    AND (SELECT count(*) FROM attempts WHERE job_id=j.job_id AND result='pass')=json_array_length(j.options_json,'$.items')`).get(action.job_id,action.account_key);
}

export async function dispatchAction(db,host,action,epoch,signal) {
  const key=action.account_key;
  const current=() => {
    const state=appState(db);
    const account=getAccount(db,key);
    if(signal?.aborted || state.worker_epoch!==epoch || !account?.present || account.intent_rev!==action.intent_rev)return false;
    if(action.origin==='user')return true;
    if(state.paused)return false;
    const policy=action.job_id ? db.query('SELECT policy_rev,rule_rev,source FROM jobs WHERE job_id=?').get(action.job_id):null;
    if(policy && policy.policy_rev!==state.policy_rev)return false;
    if(action.rule_id){
      const rule=db.query('SELECT selected,rule_rev FROM rules WHERE rule_id=? AND account_key=?').get(action.rule_id,key);
      if(!rule || (!rule.selected && policy?.source!=='manual') || policy && policy.rule_rev!==rule.rule_rev)return false;
    }
    if(!action.desired_on && (account.manual==='manual_on' || !holdsFor(db,key).length))return false;
    return true;
  };
  const grabbed=withWrite(db,()=>{
    if(!current()){settle(db,action,'cancelled',null);return false;}
    if(db.query("SELECT 1 FROM route_actions WHERE account_key=? AND status IN ('prepared','sent','uncertain')").get(key)) return false;
    const before=getAccount(db,key).observed_on;
    if(before===null){settle(db,action,'conflict',null,'unknown_routing');return false;}
    return db.query("UPDATE route_actions SET status='prepared',before_on=?,worker_epoch=? WHERE action_id=? AND status='queued'").run(before,epoch,action.action_id).changes===1;
  });
  if(!grabbed) return;
  let wasSent=false;
  try {
    const passed=action.origin==='auto' && action.desired_on===1 && passedDirectQuality(db,action);
    const actual=await host.readRouting(key);
    if(!current()){settle(db,action,'cancelled',null);return;}
    const before=Number(actual.observedOn);
    if(action.origin==='auto' && before!==getAccount(db,key).observed_on){
      withWrite(db,()=>{
        settle(db,action,'conflict',before);
        db.query("UPDATE accounts SET observed_on=?,owner='external' WHERE account_key=?").run(before,key);
      });return;
    }
    let readback=before;
    if(before!==action.desired_on){
      if(action.origin==='auto' && action.desired_on===1){
        const snapshot=await host.eligibility(actual,null,{refresh:true});
        if(!current()){settle(db,action,'cancelled',null);return;}
        const allows=snapshot.providerOn===true && snapshot.login==='ok' && snapshot.cooldown==='clear'
          && requiredWindows(snapshot.quota).every(window=>['ok','unlimited'].includes(window.state));
        if(!allows || holdsFor(db,key).length || (!passed && getAccount(db,key).owner!=='plugin')) {settle(db,action,'conflict',before,'restore_blocked');return;}
      }
      db.query("UPDATE route_actions SET status='sent',before_on=? WHERE action_id=?").run(before,action.action_id);
      wasSent=true;
      readback=Number((await host.setRouting(key,!!action.desired_on,current)).observedOn);
    }
    withWrite(db,()=>{
      if(!current()){settle(db,action,'conflict',readback,'intent_changed');return;}
      if(readback!==action.desired_on){
        db.query("UPDATE accounts SET observed_on=?,owner='uncertain' WHERE account_key=?").run(readback,key);
        settle(db,action,'conflict',readback,'readback_mismatch');return;
      }
      const held=holdsFor(db,key).length>0;
      const account=getAccount(db,key);
      let manual=account.manual;
      let owner=account.owner;
      if(action.origin==='user') {
        manual=readback ? (held ? 'manual_on':'auto') : 'manual_off';
        owner=readback ? 'none':'external';
      } else if(wasSent){
        owner=readback ? 'none':'plugin';
        if(readback && passed)manual='auto';
      }
      db.query('UPDATE accounts SET observed_on=?,manual=?,owner=?,override_risk_rev=? WHERE account_key=?').run(readback,manual,owner,manual==='manual_on' ? account.risk_rev:null,key);
      settle(db,action,'confirmed',readback);
    });
  } catch(error) {
    if(error.message==='stale_intent') {settle(db,action,'cancelled',null,'intent_changed');return;}
    const refused=/^(management_http_4\d\d|management_unauthorized|routing_reference_unavailable)$/.test(error.message);
    withWrite(db,()=>{
      settle(db,action,wasSent && !refused ? 'uncertain':'refused',null,refused ? error.message:'host_unreachable');
      if(wasSent && !refused) db.query("UPDATE accounts SET owner='uncertain' WHERE account_key=?").run(key);
    });
  }
}
