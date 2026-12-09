import { createHash } from 'node:crypto';
import { appState, getAccount, getRule, getSettings } from '../db/catalog.mjs';
import { withWrite } from '../db/open.mjs';
import { accountPlan } from '../db/groups.mjs';

export function onceWithState(db, requestId, payload, now, operation) {
  if (typeof requestId !== 'string' || !/^[\w:-]{1,128}$/.test(requestId)) throw Error('invalid_request_id');
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])])) : value;
  const signature=createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
  return withWrite(db, () => {
    const existing=db.query('SELECT * FROM commands WHERE request_id=?').get(requestId);
    if (existing) {
      if (existing.fingerprint !== signature) throw Error('request_conflict');
      return {created:false,reply:JSON.parse(existing.reply_json)};
    }
    db.query('INSERT INTO commands(request_id,fingerprint,created_at) VALUES (?,?,?)').run(requestId,signature,now);
    const reply=operation();
    db.query('UPDATE commands SET reply_json=? WHERE request_id=?').run(JSON.stringify(reply),requestId);
    return {created:true,reply};
  });
}

export function once(db, requestId, payload, now, operation) {
  return onceWithState(db,requestId,payload,now,operation).reply;
}

export function enqueue(db, {key,source,mode,dedupe,requestId=null,recovery}, now) {
  const state=appState(db);
  const account=getAccount(db,key);
  const rule=getRule(db,key);
  if (!account?.present || (source !== 'manual' && !rule?.selected)) throw Error('invalid_selection');
  const settings=accountPlan(db,key,getSettings(db));
  if((source==='scheduled' || source==='event') && !settings.autoEnabled)throw Error('group_paused');
  const requested=mode === 'quality' ? ['probe','candy'].filter(item => settings[item]) : [mode];
  if (!requested.length || requested.some(item => !['probe','candy','html'].includes(item))) throw Error('invalid_mode');
  const previous=db.query('SELECT job_id FROM jobs WHERE dedupe_key=?').get(dedupe);
  if (previous) return previous.job_id;
  const id=crypto.randomUUID();
  db.query(`INSERT INTO jobs(job_id,account_key,rule_id,request_id,dedupe_key,source,mode,state,config_rev,policy_rev,rule_rev,intent_rev,history_epoch,image_epoch,options_json,due_at)
    VALUES(?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?)`).run(id,key,rule?.rule_id ?? null,requestId,dedupe,source,mode === 'html' ? 'html':'quality',state.config_rev,state.policy_rev,rule?.rule_rev ?? null,account.intent_rev,state.history_epoch,state.image_epoch,JSON.stringify({items:requested,model:settings.model,effort:settings.effort,recovery}),now);
  return id;
}

export function claim(db, epoch, now, settings=getSettings(db), activeAccounts=new Map()) {
  return withWrite(db, () => {
    const state=appState(db);
    if (state.worker_epoch !== epoch) return null;
    const busy=new Map(activeAccounts);
    for(const row of db.query("SELECT account_key,mode FROM jobs WHERE state='running'").all())busy.set(row.account_key,row.mode);
    const html=[...busy.values()].filter(mode=>mode==='html').length;
    const qualityReady=!state.paused && busy.size-html<settings.detectionConcurrency;
    const htmlReady=html<settings.htmlConcurrency;
    if(!qualityReady && !htmlReady)return null;
    const job=db.query(`SELECT j.* FROM jobs j WHERE j.state='queued' AND due_at<=?
      AND ((mode='quality' AND ?) OR (mode='html' AND ?)) AND account_key NOT IN (SELECT value FROM json_each(?))
      ORDER BY CASE WHEN source IN ('manual','batch') THEN 0 WHEN source='event' THEN 1 ELSE 2 END,due_at,rowid LIMIT 1`).get(now,Number(qualityReady),Number(htmlReady),JSON.stringify([...busy.keys()]));
    if (!job) return null;
    db.query("UPDATE jobs SET state='running',worker_epoch=?,lease_until=? WHERE job_id=?").run(epoch,now+180000,job.job_id);
    return {...job,state:'running',worker_epoch:epoch};
  });
}

export function isCurrent(db, job) {
  const state=appState(db);
  const account=getAccount(db,job.account_key);
  const rule=getRule(db,job.account_key);
  return (!state.paused || job.mode==='html') && state.worker_epoch===job.worker_epoch && state.policy_rev===job.policy_rev && !!account?.present
    && account.intent_rev===job.intent_rev && (rule?.rule_rev ?? null)===job.rule_rev && (job.source==='manual' || !!rule?.selected)
    && db.query('SELECT state FROM jobs WHERE job_id=?').get(job.job_id)?.state==='running';
}

export function reserveAttempt(db, job, item, now) {
  return withWrite(db, () => isCurrent(db,job) && db.query('INSERT OR IGNORE INTO attempts(job_id,item,reserved_at) VALUES (?,?,?)').run(job.job_id,item,now).changes===1);
}
