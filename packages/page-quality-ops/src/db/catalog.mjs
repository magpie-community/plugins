import { defaults, defaultRepository, validateSettings, suggestedModel } from '../domain/settings.mjs';
import { withWrite } from './open.mjs';
import { accountPlan,qualityAccountKeys } from './groups.mjs';

export const appState = db => db.query('SELECT * FROM app_state WHERE singleton=1').get();
export const getSettings = db => {
  const stored=JSON.parse(appState(db).settings_json);
  return {...defaults,...stored,repository:stored.repository||defaultRepository};
};
export const getAccount = (db,key) => db.query('SELECT * FROM accounts WHERE account_key=?').get(key);
export const getRule = (db,key) => db.query('SELECT * FROM rules WHERE account_key=?').get(key);

export function syncAccounts(db, rows, instance, protectedRouting = new Set()) {
  return withWrite(db, () => {
    db.query('UPDATE accounts SET present=0 WHERE host_instance=?').run(instance);
    const externalChange=db.query(`UPDATE accounts SET intent_rev=intent_rev+1,owner=?,manual=?,override_risk_rev=NULL
      WHERE account_key=? AND observed_on IS NOT NULL AND observed_on<>? AND NOT EXISTS
      (SELECT 1 FROM route_actions WHERE account_key=accounts.account_key AND status IN ('prepared','sent','uncertain'))`);
    const save = db.query(`INSERT INTO accounts(account_key,host_instance,provider,host_id,kind,label,observed_on,owner)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(account_key) DO UPDATE SET present=1,label=excluded.label,kind=excluded.kind,observed_on=excluded.observed_on`);
    return rows.map(row=>{
      const held=!!db.query('SELECT 1 FROM holds WHERE account_key=?').get(row.accountKey);
      const known=protectedRouting.has(row.accountKey)?getAccount(db,row.accountKey):null;
      const observedOn=known?.observed_on!=null?Boolean(known.observed_on):row.observedOn;
      if(!known)externalChange.run(observedOn ? 'none':'external',observedOn ? held ? 'manual_on':'auto':'manual_off',row.accountKey,Number(observedOn));
      save.run(row.accountKey,instance,row.provider,row.hostId,row.kind,row.label,Number(observedOn),observedOn ? 'none':'external');
      return observedOn===row.observedOn?row:{...row,observedOn};
    });
  });
}

function checkRevision(db, revision) {
  if (appState(db).config_rev !== revision) throw Error('revision_conflict');
}

export function syncProviderRules(db, catalog, now) {
  const retired=new Set(db.query('SELECT account_key FROM retired_provider_rules').all().map(row=>row.account_key));
  const keys=catalog.filter(account=>account.provider==='codex' && !retired.has(account.accountKey)).map(account=>account.accountKey);
  const selected=new Set(db.query('SELECT account_key FROM rules WHERE selected=1').all().map(row=>row.account_key));
  if(keys.length!==selected.size || keys.some(key=>!selected.has(key))) {
    selectAccounts(db,appState(db).config_rev,keys,catalog,now);
  }
}

export function saveSettings(db, revision, patch, now=Date.now()) {
  validateSettings(patch);
  if(patch.repository==='')patch={...patch,repository:defaultRepository};
  return withWrite(db, () => {
    checkRevision(db, revision);
    const before = getSettings(db);
    const settings = {...before,...patch};
    const changed = Object.keys(patch).filter(field => JSON.stringify(before[field]) !== JSON.stringify(settings[field]));
    if (!changed.length) return {settings,configRev:revision};
    const methodsChanged=changed.includes('probe') || changed.includes('candy');
    const policy = changed.some(field => !['enabled','ungroupedEnabled','probe','candy','imageDays','imageLimit','qualityMinutes','htmlMinutes','customModels','repository','detectionConcurrency','htmlConcurrency','recoveryMinutes','minimumRestMinutes','timeZone'].includes(field));
    db.query('UPDATE app_state SET settings_json=?,config_rev=config_rev+1,policy_rev=policy_rev+? WHERE singleton=1').run(JSON.stringify(settings),Number(policy));
    if (policy) db.exec('UPDATE rules SET count401=0,credential_epoch=NULL,revoked_epoch=NULL WHERE selected=1');
    if (changed.includes('newRule401')) db.query('UPDATE rules SET max401=?,rule_rev=rule_rev+1 WHERE selected=1').run(settings.newRule401);
    if (changed.includes('enabled')) {
      db.query('UPDATE app_state SET paused=? WHERE singleton=1').run(Number(!settings.enabled));
      db.query("UPDATE jobs SET state='cancelled',finished_at=?,lease_until=NULL WHERE mode='quality' AND state IN ('queued','running')").run(now);
      db.exec("UPDATE route_actions SET status='cancelled' WHERE origin='auto' AND status='queued'");
      if(!settings.enabled)db.exec('DELETE FROM resting_events');
    }
    if (changed.includes('dynamicWindow')) db.exec("UPDATE jobs SET state='cancelled' WHERE mode='quality' AND source IN ('scheduled','event') AND state IN ('queued','running')");
    const resetQuality=changed.some(field=>['enabled','dynamicWindow','qualityMinutes'].includes(field));
    if(methodsChanged){
      db.exec(`UPDATE rules SET rule_rev=rule_rev+1,count401=0,revoked_epoch=NULL WHERE selected=1 AND account_key NOT IN (SELECT account_key FROM group_members);
        UPDATE jobs SET state='cancelled' WHERE state='queued' AND mode='quality' AND account_key NOT IN (SELECT account_key FROM group_members)`);
    }
    const scopeChanged=changed.includes('ungroupedEnabled');
    if(scopeChanged && !settings.ungroupedEnabled){
      db.query(`UPDATE jobs SET state='cancelled',finished_at=?,lease_until=NULL WHERE state IN ('queued','running') AND source IN ('scheduled','event') AND account_key NOT IN (SELECT account_key FROM group_members)`).run(now);
      db.exec('DELETE FROM resting_events WHERE account_key NOT IN (SELECT account_key FROM group_members)');
    }
    if(resetQuality || methodsChanged || scopeChanged){
      const keys=settings.enabled?qualityAccountKeys(db,settings):new Set();
      db.query(`UPDATE rules SET next_quality=CASE WHEN account_key IN (SELECT value FROM json_each(?)) THEN ? ELSE NULL END
        WHERE selected=1 AND (? OR account_key NOT IN (SELECT account_key FROM group_members))`).run(JSON.stringify([...keys]),now+settings.qualityMinutes*60000,+resetQuality);
    }
    const resetHtml=changed.includes('htmlMinutes') || changed.includes('htmlAuto');
    if (resetHtml || scopeChanged) {
      db.query(`UPDATE rules SET next_html=CASE WHEN coalesce((SELECT g.enabled FROM group_members m JOIN monitor_groups g ON g.id=m.group_id WHERE m.account_key=rules.account_key),?) THEN ? ELSE NULL END
        WHERE selected=1 AND (? OR account_key NOT IN (SELECT account_key FROM group_members))`).run(+settings.ungroupedEnabled,settings.htmlAuto ? now+settings.htmlMinutes*60000 : null,+resetHtml);
    }
    return {settings,configRev:revision+1};
  });
}

export function selectAccounts(db, revision, keys, catalog, now=Date.now()) {
  if (!Array.isArray(keys) || keys.some(key => !catalog.some(row => row.accountKey === key))) throw Error('invalid_selection');
  const selected = new Set(keys);
  return withWrite(db, () => {
    checkRevision(db,revision);
    const settings=getSettings(db);
    const old = db.query('SELECT * FROM rules').all();
    for (const rule of old) {
      if (rule.selected && !selected.has(rule.account_key)) db.query('UPDATE rules SET selected=0,rule_rev=rule_rev+1,count401=0,revoked_epoch=NULL,next_quality=NULL,next_html=NULL WHERE rule_id=?').run(rule.rule_id);
    }
    for (const key of selected) {
      if (getRule(db,key)?.selected) continue;
      const plan=accountPlan(db,key,settings);
      const quality = settings.enabled && plan.autoEnabled && (plan.probe || plan.candy) ? now+plan.qualityMinutes*60000 : null;
      const html = plan.autoEnabled && plan.htmlAuto ? now+plan.htmlMinutes*60000 : null;
      db.query(`INSERT INTO rules(rule_id,account_key,max401,next_quality,next_html) VALUES (?,?,?,?,?) ON CONFLICT(account_key) DO UPDATE SET
        selected=1,rule_rev=rule_rev+1,count401=0,revoked_epoch=NULL,next_quality=excluded.next_quality,next_html=excluded.next_html`).run(crypto.randomUUID(),key,settings.newRule401,quality,html);
    }
    const targets=catalog.filter(row => selected.has(row.accountKey));
    if (!settings.model && targets.length) Object.assign(settings,suggestedModel(targets));
    db.query('UPDATE app_state SET config_rev=config_rev+1,settings_json=? WHERE singleton=1').run(JSON.stringify(settings));
    return {selectedKeys:[...selected],configRev:revision+1,settings};
  });
}
