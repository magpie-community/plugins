import { appState,getRule,getSettings,getAccount } from '../db/catalog.mjs';
import { withWrite } from '../db/open.mjs';
import { enqueue } from './queue.mjs';
import {accountPlan} from '../db/groups.mjs';

function coveredJob(db,key,channel,settings,policyRev,ruleRev){
  const wanted=channel==='bps'?['candy']:['probe','candy'].filter(item=>settings[item]);
  const pending=db.query("SELECT * FROM jobs WHERE account_key=? AND mode='quality' AND policy_rev=? AND rule_rev=? AND state IN ('queued','running') ORDER BY due_at").all(key,policyRev,ruleRev);
  return pending.find(job=>{const options=JSON.parse(job.options_json);return (options.channel??'direct')===channel && wanted.every(item=>options.items.includes(item));})?.job_id;
}

function enqueueEvent(db,key,channel,dedupe,now){
  const jobId=enqueue(db,{key,source:'event',mode:channel==='bps'?'candy':'quality',dedupe},now);
  db.query("UPDATE jobs SET options_json=json_set(options_json,'$.channel',?) WHERE job_id=?").run(channel,jobId);
  return jobId;
}

export function consumeEvent(db,event,cursor,now) {
  return withWrite(db,()=>{
    if(typeof cursor!=='string' || cursor.length>2048)throw Error('invalid_cursor');
    const state=appState(db),settings=event?.accountKey?accountPlan(db,event.accountKey,getSettings(db)):getSettings(db);
    db.query('UPDATE app_state SET feed_cursor=? WHERE singleton=1').run(cursor);
    const is5xx=value=>Number.isInteger(value) && value>=500 && value<=599;
    if(!event || state.paused || !settings.autoEnabled || !settings.trigger5xx || !settings.probe && !settings.candy || event.origin!=='business' || !['upstream','upstream_stream'].includes(event.statusSource)
      || !event.attemptId || !event.eventId || !['direct','bps'].includes(event.channel) || !is5xx(event.httpStatus) && !is5xx(event.streamStatus))return null;
    const key=event.accountKey,rule=getRule(db,key),account=getAccount(db,key);
    if(!rule?.selected || !account?.present || account.kind!=='oauth')return null;
    const ids=[['event',event.eventId],['attempt',event.attemptId]].map(parts=>JSON.stringify([key,...parts]));
    const known=db.query('SELECT job_id FROM seen_events WHERE event_key IN (?,?) LIMIT 1').get(...ids);
    if(known)return known.job_id;
    if(event.channel==='bps' && !settings.candy)return null;
    let jobId=coveredJob(db,key,event.channel,settings,state.policy_rev,rule.rule_rev)??null;
    if(!jobId){
      if(settings.restEnabled && account.rest_until>now){
        db.query(`INSERT INTO resting_events VALUES (?,?,?,?) ON CONFLICT(account_key,channel) DO UPDATE SET rule_rev=excluded.rule_rev,policy_rev=excluded.policy_rev`)
          .run(key,event.channel,rule.rule_rev,state.policy_rev);
      }else jobId=enqueueEvent(db,key,event.channel,ids[1],now);
    }
    for(const id of ids)db.query('INSERT INTO seen_events VALUES (?,?,?)').run(id,jobId,now);
    return jobId;
  });
}

export function promoteRestingEvents(db,now,windowKeys){
  const settings=getSettings(db),state=appState(db);
  if(state.paused || !settings.trigger5xx)return;
  withWrite(db,()=>{
    const rows=db.query(`SELECT e.*,a.rest_until,a.present,r.selected,r.rule_rev AS current_rule_rev FROM resting_events e
      JOIN accounts a USING(account_key) LEFT JOIN rules r USING(account_key)`).all();
    for(const row of rows){
      const key=row.account_key,plan=accountPlan(db,key,settings);
      const valid=row.present && row.selected && row.policy_rev===state.policy_rev && row.rule_rev===row.current_rule_rev &&
        plan.autoEnabled && (row.channel==='bps'?plan.candy:plan.probe||plan.candy);
      if(valid && (plan.restEnabled && row.rest_until>now || windowKeys && !windowKeys.has(key)))continue;
      if(valid && !coveredJob(db,key,row.channel,plan,row.policy_rev,row.rule_rev))enqueueEvent(db,key,row.channel,`rest-event:${crypto.randomUUID()}`,now);
      db.query('DELETE FROM resting_events WHERE account_key=? AND channel=?').run(key,row.channel);
    }
  });
}
