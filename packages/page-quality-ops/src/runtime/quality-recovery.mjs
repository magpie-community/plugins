import {randomUUID} from 'node:crypto';
import {withWrite} from '../db/open.mjs';
import {enqueue} from './queue.mjs';
import {preflight,requiredWindows} from '../host/eligibility.mjs';
import {qualityAccountKeys} from '../db/groups.mjs';

const minute=60000;

export function recordRecovery(db,key,result,finished){
  if(result.holdsToAdd.some(reason=>reason==='quality' || reason==='baseline')){
    db.query(`INSERT INTO recovery_checks(account_key,failed_at) VALUES(?,?) ON CONFLICT(account_key)
      DO UPDATE SET failed_at=excluded.failed_at,checked_at=NULL`).run(key,finished);
  }else if(result.holdsToRelease.includes('quality')){
    db.query('DELETE FROM recovery_checks WHERE account_key=?').run(key);
  }
}

export function unavailableForReserve(status){
  return status?.login==='required' || status?.cooldown==='active' || status?.providerOn===false ||
    Boolean(status?.quota && requiredWindows(status.quota).some(period=>period.state==='full'));
}

function reserveShortage(engine,now,enabled){
  const window=engine.window;
  const assigned=new Set([...window.sessions.values()].map(session=>session.key));
  const waiting=[...window.waiters].filter(ticket=>!window.sessions.has(ticket.session));
  const models=new Set(waiting.map(ticket=>ticket.model));
  if(!assigned.size && !waiting.length)return {urgent:false,models};
  const reserves=engine.db.query(`SELECT a.account_key AS key FROM accounts a JOIN rules USING(account_key)
    WHERE selected=1 AND present=1 AND quality='healthy' AND manual<>'manual_off'
    AND (observed_on=1 OR (owner='plugin' AND EXISTS(SELECT 1 FROM route_actions WHERE account_key=a.account_key
      AND desired_on=1 AND status IN ('queued','prepared','sent'))))
    AND NOT EXISTS(SELECT 1 FROM holds WHERE account_key=a.account_key)`).all();
  for(const row of reserves){
    if(!enabled.has(row.key) || assigned.has(row.key) || window.cooling.get(row.key)>now)continue;
    const status=engine.statusByKey.get(row.key);
    if(!status?.quota || status.providerOn!==true || preflight(status,{now}))continue;
    if(status.quota.report && now-status.quota.report.readAt>60000)continue;
    if(!models.size)return {urgent:false,models};
    const account=engine.catalog.find(entry=>entry.accountKey===row.key);
    for(const model of account?.models??[])models.delete(model.id);
    if(!models.size)return {urgent:false,models};
  }
  return {urgent:true,models};
}

export function recoveryCandidate(engine,now,settings){
  if(!settings.enabled || !settings.dynamicWindow)return null;
  const rows=engine.db.query(`SELECT a.account_key AS key,c.failed_at,c.checked_at,a.rest_until
    FROM recovery_checks c JOIN accounts a USING(account_key) JOIN rules USING(account_key)
    WHERE a.present=1 AND selected=1 AND a.observed_on IS NOT NULL
    AND EXISTS(SELECT 1 FROM holds h WHERE h.account_key=a.account_key AND h.reason IN ('quality','baseline'))
    AND c.failed_at<=? ORDER BY c.failed_at,a.account_key`).all(now-settings.minimumRestMinutes*minute);
  if(!rows.length)return null;
  const enabled=qualityAccountKeys(engine.db,settings);
  const {urgent,models}=reserveShortage(engine,now,enabled);
  const pending=new Set(engine.db.query(`SELECT account_key FROM jobs WHERE mode='quality' AND state IN ('queued','running')
    AND dedupe_key NOT GLOB 'recovery:*'`).all().map(row=>row.account_key));
  let ordinary=null;
  for(const row of rows){
    if(!enabled.has(row.key) || pending.has(row.key))continue;
    const last=row.checked_at??row.failed_at;
    const supportsDemand=!models.size || engine.catalog.find(account=>account.accountKey===row.key)?.models.some(model=>models.has(model.id));
    if(urgent && supportsDemand && (row.checked_at===null || now-last>=Math.min(settings.qualityMinutes,settings.recoveryMinutes)*minute)){
      return {key:row.key,reason:'shortage'};
    }
    if(!ordinary && now-last>=settings.recoveryMinutes*minute && !(settings.restEnabled && row.rest_until>now))ordinary={key:row.key,reason:'periodic'};
  }
  return ordinary;
}

export function scheduleRecovery(engine,now,settings){
  const db=engine.db;
  if(db.query("SELECT 1 FROM jobs WHERE dedupe_key GLOB 'recovery:*' AND state IN ('queued','running') LIMIT 1").get())return;
  const candidate=recoveryCandidate(engine,now,settings);
  if(!candidate)return;
  withWrite(db,()=>enqueue(db,{key:candidate.key,source:'scheduled',mode:'quality',
    dedupe:`recovery:${randomUUID()}`,recovery:candidate.reason},now));
}
