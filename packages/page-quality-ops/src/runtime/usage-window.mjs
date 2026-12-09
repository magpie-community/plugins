import { randomUUID } from 'node:crypto';
import { appState, getSettings } from '../db/catalog.mjs';
import { enqueue } from './queue.mjs';
import { preflight } from '../host/eligibility.mjs';
import { accountPlan,qualityAccountKeys } from '../db/groups.mjs';
import {unavailableForReserve} from './quality-recovery.mjs';

export class UsageWindow {
  constructor(engine) {
    this.engine=engine;
    this.startedAt=engine.now();
    this.reset();
  }

  reset() {
    this.sessions=new Map();
    this.slots=new Map();
    this.recentChecks=new Map();
    this.checks=new Map();
    this.waiters=new Set();
    this.cooling=new Map();
    this.expired=new Map();
    this.cold=true;
    this.initialPlan=true;
    this.policy=null;
    this.observedAt=-Infinity;
    this.traceStatus='waiting';
  }

  async observe(now,settings,signal) {
    if(!this.engine.host.recentConversationAccounts || now-this.observedAt<5000)return;
    this.observedAt=now;
    const selected=new Set(this.engine.db.query('SELECT account_key FROM rules WHERE selected=1').all().map(row=>row.account_key));
    if(!selected.size)return;
    try {
      const catalog=this.engine.catalog.length?this.engine.catalog:await this.engine.reload();
      const since=now-settings.idleMinutes*60000;
      const legacyAttempt=(key,start)=>start<=this.startedAt && !!this.engine.db.query(`SELECT 1 FROM jobs j JOIN attempts a USING(job_id)
        WHERE j.account_key=? AND a.reserved_at<=? AND coalesce(j.finished_at,?)>=? LIMIT 1`).get(key,start,this.startedAt,start);
      const observations=await this.engine.host.recentConversationAccounts(catalog.filter(row=>selected.has(row.accountKey)),since,signal,legacyAttempt);
      if(signal.aborted)return;
      this.traceStatus='available';
      for(const [session,seen] of observations){
        if(!selected.has(seen.key) || seen.last<=since)continue;
        const existing=this.sessions.get(session);
        if(existing && (!existing.native || (existing.start??existing.last)>(seen.start??seen.last)))continue;
        this.cold=false;
        this.sessions.set(session,{...seen,inflight:seen.inflight??0,native:true});
      }
      for(const [session,lease] of this.sessions)if(lease.native && !observations.has(session))lease.inflight=0;
    }catch{if(!signal.aborted)this.traceStatus='unavailable';}
  }

  roles(){
    const roles=new Map([...this.slots.keys()].map(key=>[key,'reserve']));
    for(const lease of this.sessions.values()){
      if(!roles.has(lease.key) || roles.get(lease.key)==='active')continue;
      roles.set(lease.key,lease.inflight>0?'active':'retained');
    }
    return roles;
  }

  syncPolicy() {
    const revision=appState(this.engine.db).policy_rev;
    if(this.policy===revision)return;
    this.policy=revision;
    this.slots.clear();this.checks=new Map();this.recentChecks.clear();
    this.initialPlan=this.sessions.size===0;
    this.observedAt=-Infinity;
  }

  plan(now,settings) {
    const {db}=this.engine;
    this.syncPolicy();
    const idle=settings.idleMinutes*60000;
    const enabled=qualityAccountKeys(db,settings);
    const candidates=db.query(`SELECT a.account_key AS key,a.rest_until,r.rule_rev,
      (SELECT j.finished_at FROM jobs j WHERE j.account_key=a.account_key AND j.mode='quality' AND j.state='done'
        AND j.finished_at>? AND EXISTS(SELECT 1 FROM attempts WHERE job_id=j.job_id)
        ORDER BY j.finished_at DESC LIMIT 1) AS last_quality_at,
      EXISTS(SELECT 1 FROM holds WHERE account_key=a.account_key AND reason IN ('quality','baseline')) AS recovering,
      EXISTS(SELECT 1 FROM holds WHERE account_key=a.account_key AND reason='quota') AS quotaHold,
      EXISTS(SELECT 1 FROM holds WHERE account_key=a.account_key AND reason='limit') AS limitHold FROM rules r JOIN accounts a USING(account_key)
      WHERE r.selected=1 AND a.present=1 AND a.observed_on IS NOT NULL ORDER BY r.rowid`).all(now-settings.qualityMinutes*60000).filter(row=>enabled.has(row.key));
    const byKey=new Map(candidates.map(row=>[row.key,row]));
    for(const [session,lease] of this.sessions){
      if(!byKey.has(lease.key) || (lease.native || !lease.inflight) && now-lease.last>=idle){
        lease.controller?.abort();
        this.sessions.delete(session);
        this.expired.set(session,lease.key);
        if(this.expired.size>2048)this.expired.delete(this.expired.keys().next().value);
        this.cooling.set(lease.key,now+idle);
      }
    }
    for(const [key,until] of this.cooling)if(until<=now || !byKey.has(key))this.cooling.delete(key);
    const active=new Set([...this.sessions.values()].map(lease=>lease.key));
    for(const key of active)this.cooling.delete(key);
    const demand=[...this.waiters].some(waiter=>!this.sessions.has(waiter.session));
    const capacity=Math.max(this.initialPlan || this.cold ? settings.coldStartCount:0,demand ? 1:0,active.size*2);
    const keys=new Set(active);
    for(const [key,check] of this.recentChecks){
      if(check.until<=now || check.ruleRev!==byKey.get(key)?.rule_rev)this.recentChecks.delete(key);
    }
    const eligible=candidates.filter(row=>!row.recovering && !row.quotaHold && !this.cooling.has(row.key) &&
      !unavailableForReserve(this.engine.statusByKey.get(row.key)) && !(settings.restEnabled && row.rest_until>now));
    for(const row of eligible){
      const slot=this.slots.get(row.key);
      if(slot?.initialJob && slot.ruleRev===row.rule_rev){
        const state=db.query('SELECT state FROM jobs WHERE job_id=?').get(slot.initialJob)?.state;
        if(state==='queued' || state==='running')keys.add(row.key);
        else slot.initialJob=null;
      }
    }
    const models=new Set([...this.waiters].map(ticket=>ticket.model));
    const servesWaiting=row=>this.engine.catalog.some(account=>account.accountKey===row.key && account.models.some(entry=>models.has(entry.id)));
    for(const waiter of this.waiters){
      if(keys.size>=capacity)break;
      if(waiter.preferred && eligible.some(row=>row.key===waiter.preferred))keys.add(waiter.preferred);
    }
    const available=row=>{
      const slot=this.slots.get(row.key);
      return slot?.readyUntil>now || (row.last_quality_at===null && (!slot || slot.retryAt<=now));
    };
    const ranked=demand ? [...eligible.filter(row=>available(row) && servesWaiting(row)),...eligible.filter(available),...eligible] : eligible;
    for(const row of ranked){
      if(keys.size>=capacity)break;
      keys.add(row.key);
    }
    for(const [key,slot] of this.slots){
      if(!keys.has(key) || slot.ruleRev!==byKey.get(key)?.rule_rev){
        if(slot.job)db.query("UPDATE jobs SET state='cancelled' WHERE job_id=? AND state IN ('queued','running')").run(slot.job);
        this.slots.delete(key);
      }
    }
      const manualKeys=new Set(db.query("SELECT account_key FROM jobs WHERE source IN ('manual','batch') AND mode='quality' AND state IN ('queued','running')").all().map(row=>row.account_key));
    for(const key of keys){
      const candidate=byKey.get(key);
      const storedDue=candidate.last_quality_at===null?0:candidate.last_quality_at+settings.qualityMinutes*60000;
      let slot=this.slots.get(key);
      if(!slot){
        const mayReuse=storedDue>now && ![...this.waiters].some(waiter=>waiter.preferred===key) && db.query(`SELECT 1 FROM jobs j
          WHERE j.account_key=? AND j.mode='quality' AND j.state='done' AND j.finished_at=? AND j.rule_rev=? AND j.policy_rev=?
          AND coalesce(json_extract(j.options_json,'$.channel'),'direct')='direct'
          AND (SELECT count(*) FROM attempts WHERE job_id=j.job_id AND result='pass')=json_array_length(j.options_json,'$.items')
          ORDER BY j.rowid DESC LIMIT 1`).get(key,candidate.last_quality_at,candidate.rule_rev,this.policy);
        slot={readyUntil:mayReuse?storedDue:0,retryAt:storedDue,job:null,ruleRev:candidate.rule_rev};this.slots.set(key,slot);
      }
      const check=this.recentChecks.get(key);
      if(check){slot.readyUntil=check.passed?check.until:0;slot.retryAt=check.until;this.recentChecks.delete(key);}
      if(slot.job){
        const state=db.query('SELECT state FROM jobs WHERE job_id=?').get(slot.job)?.state;
        if(['queued','running'].includes(state))continue;
        slot.job=null;
      }
      if(manualKeys.has(key) || candidate.recovering || candidate.limitHold || slot.readyUntil>now || Math.max(slot.retryAt,storedDue)>now || settings.restEnabled && candidate.rest_until>now)continue;
      slot.job=enqueue(db,{key,source:'scheduled',mode:'quality',dedupe:`window:${randomUUID()}`},now);
      if(this.initialPlan)slot.initialJob=slot.job;
      slot.readyUntil=0;
    }
    if(keys.size)this.initialPlan=false;
    return keys;
  }

  record(job,category,now,period) {
    if(job.mode!=='quality')return;
    this.recentChecks.delete(job.account_key);
    if(job.source==='manual' || job.source==='batch' || (category==='pass' && /^(recovery|limit):/.test(job.dedupe_key))){
      if(category==='pass')this.cooling.delete(job.account_key);
      this.recentChecks.set(job.account_key,{until:now+period,passed:category==='pass',ruleRev:job.rule_rev});
    }
    const slot=this.slots.get(job.account_key);
    if(!slot || job.mode!=='quality')return;
    if(slot.job!==job.job_id){if(category!=='pass')slot.readyUntil=0;return;}
    slot.readyUntil=category==='pass'?now+period:0;
    slot.retryAt=now+period;
    if(category!=='pass' && this.waiters.size)this.cooling.set(job.account_key,now+period);
  }

  async canForward(target,model) {
    const id=JSON.stringify([target.accountKey,model]);
    const checks=this.checks;
    if(!checks.has(id)){
      const check=this.engine.host.eligibility(target,model,{refresh:true})
        .then(snapshot=>snapshot.providerOn===true && !preflight(snapshot))
        .catch(()=>false).finally(()=>checks.delete(id));
      checks.set(id,check);
    }
    return checks.get(id);
  }

  async acquire(session,model,signal) {
    const {db}=this.engine;
    const settings=getSettings(db);
    if(!settings.enabled || !settings.dynamicWindow)throw Error('window_disabled');
    if(!db.query('SELECT 1 FROM rules JOIN accounts USING(account_key) WHERE selected=1 AND present=1 LIMIT 1').get())throw Error('window_no_accounts');
    if(!qualityAccountKeys(db,settings).size)throw Error('window_disabled');
    this.plan(this.engine.now(),settings);
    const queue=this.waiters;
    if(queue.size>=128)throw Error('window_queue_full');
    const preferred=this.expired.get(session);
    if(preferred){
      this.cooling.delete(preferred);
      this.recentChecks.delete(preferred);
      const slot=this.slots.get(preferred);
      if(slot){slot.readyUntil=0;slot.retryAt=0;}
    }
    const ticket={session,preferred,model};queue.add(ticket);
    try {
      while(true){
        signal.throwIfAborted();
        if(queue!==this.waiters || this.engine.controller.signal.aborted || appState(db).paused)throw Error('window_disabled');
          const assigned=()=>this.sessions.get(session);
          const fits=key=>assigned()?assigned().key===key:![...this.sessions.values()].some(lease=>lease.key===key);
          for(const [key,slot] of this.slots){
            if(slot.readyUntil<=this.engine.now() || !fits(key))continue;
            if(preferred && key!==preferred)continue;
            const target=this.engine.catalog.find(row=>row.accountKey===key && row.models.some(entry=>entry.id===model));
            if(!target)continue;
            const eligible=await this.canForward(target,model);
            signal.throwIfAborted();
            if(queue!==this.waiters || appState(db).paused)throw Error('window_disabled');
            if(this.slots.get(key)!==slot || slot.readyUntil<=this.engine.now() || !fits(key))continue;
            if(!eligible){
              slot.readyUntil=0;slot.retryAt=this.engine.now()+accountPlan(db,key,settings).qualityMinutes*60000;
              this.cooling.set(key,slot.retryAt);continue;
            }
            const allowed=db.query(`SELECT 1 FROM accounts JOIN rules USING(account_key) WHERE account_key=? AND selected=1 AND present=1
              AND rule_rev=? AND observed_on=1 AND manual<>'manual_off' AND quality='healthy' AND NOT EXISTS(SELECT 1 FROM holds WHERE account_key=?)`).get(key,slot.ruleRev,key);
            if(!allowed || !accountPlan(db,key,getSettings(db)).autoEnabled)continue;
            this.cold=false;this.expired.delete(session);
            const lease=assigned()??{key,inflight:0,last:0};lease.native=false;lease.inflight++;lease.last=this.engine.now();this.sessions.set(session,lease);
            lease.controller??=new AbortController();
            let live=true;
            return {target,signal:lease.controller.signal,touch:()=>{if(live)lease.last=this.engine.now();},
              release:()=>{if(live){live=false;lease.inflight--;lease.last=this.engine.now();}}};
          }
        await Bun.sleep(100);
      }
    } finally {queue.delete(ticket);}
  }
}
