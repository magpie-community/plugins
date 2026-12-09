import {validateSettings} from '../domain/settings.mjs';

export function listGroups(db) {
  return db.query('SELECT id,name,model,effort,probe,candy,enabled FROM monitor_groups ORDER BY rowid').all()
    .map(group=>({...group,probe:!!group.probe,candy:!!group.candy,enabled:!!group.enabled}));
}

export function accountPlan(db,key,defaults) {
  const group=db.query('SELECT g.* FROM group_members m JOIN monitor_groups g ON g.id=m.group_id WHERE m.account_key=?').get(key);
  const autoEnabled=group ? !!group.enabled : defaults.ungroupedEnabled!==false;
  const plan=group ? {...defaults,model:group.model??defaults.model,effort:group.effort??defaults.effort,probe:!!group.probe,candy:!!group.candy,
    customModels:group.model?[...defaults.customModels,group.model]:defaults.customModels}:defaults;
  return {...plan,autoEnabled};
}

export function qualityAccountKeys(db,settings){
  const rows=db.query(`SELECT a.account_key FROM accounts a JOIN rules r USING(account_key)
    LEFT JOIN group_members m USING(account_key) LEFT JOIN monitor_groups g ON g.id=m.group_id
    WHERE a.present=1 AND r.selected=1 AND coalesce(g.enabled,?) AND (coalesce(g.probe,?) OR coalesce(g.candy,?))`).all(+settings.ungroupedEnabled,+settings.probe,+settings.candy);
  return new Set(rows.map(row=>row.account_key));
}

export function changeGroup(db,command,settings,now) {
  if(db.query('SELECT config_rev FROM app_state').get().config_rev!==command.expectedRev)throw Error('revision_conflict');
  const {action,id}=command;
  const group=id?db.query('SELECT * FROM monitor_groups WHERE id=?').get(id):null;
  if(action!=='create' && !(action==='assign' && id===null) && !group)throw Error('invalid_group');
  let affected=[],autoChanged=[];
  if(action==='create' || action==='update'){
    const name=command.name?.trim();
    if(typeof name!=='string' || !name || name.length>64 || /[\x00-\x1f]/.test(name) || name==='未分组')throw Error('invalid_group_name');
    const duplicate=db.query('SELECT id FROM monitor_groups WHERE name=?').get(name);
    if(duplicate && (action==='create' || duplicate.id!==id))throw Error('group_name_conflict');
    const {model=group?.model??settings.model,effort=group?.effort??settings.effort,
      probe=group?!!group.probe:settings.probe,candy=group?!!group.candy:settings.candy,enabled=group?!!group.enabled:true}=command;
    validateSettings({model,effort,probe,candy,enabled});
    if(action==='create')db.query('INSERT INTO monitor_groups(id,name,model,effort,probe,candy,enabled) VALUES(?,?,?,?,?,?,?)').run(crypto.randomUUID(),name,model,effort,+probe,+candy,+enabled);
    else {
      if(group.model!==model || group.effort!==effort || group.probe!==+probe || group.candy!==+candy)affected=members();
      else if(group.enabled!==+enabled)autoChanged=members();
      db.query('UPDATE monitor_groups SET name=?,model=?,effort=?,probe=?,candy=?,enabled=? WHERE id=?').run(name,model,effort,+probe,+candy,+enabled,id);
    }
  }else if(action==='delete'){
    affected=members();
    db.query('DELETE FROM monitor_groups WHERE id=?').run(id);
  }else if(action==='assign'){
    if(!Array.isArray(command.accountKeys) || !command.accountKeys.length)throw Error('invalid_selection');
    for(const key of new Set(command.accountKeys)){
      if(typeof key!=='string' || !db.query("SELECT 1 FROM accounts WHERE account_key=? AND present=1 AND provider='codex'").get(key))throw Error('invalid_selection');
      const previous=db.query('SELECT group_id FROM group_members WHERE account_key=?').get(key);
      if((previous?.group_id??null)===id)continue;
      if(id===null)db.query('DELETE FROM group_members WHERE account_key=?').run(key);
      else db.query('INSERT INTO group_members VALUES(?,?) ON CONFLICT(account_key) DO UPDATE SET group_id=excluded.group_id').run(key,id);
      affected.push(key);
    }
  }else throw Error('invalid_group_action');
  for(const key of affected){
    const plan=accountPlan(db,key,settings);
    db.query('UPDATE rules SET rule_rev=rule_rev+1,next_quality=?,next_html=?,count401=0,revoked_epoch=NULL WHERE account_key=? AND selected=1')
      .run(settings.enabled && plan.autoEnabled && (plan.probe||plan.candy)?now+plan.qualityMinutes*60000:null,plan.autoEnabled && plan.htmlAuto?now+plan.htmlMinutes*60000:null,key);
    db.query("UPDATE jobs SET state='cancelled',finished_at=?,lease_until=NULL WHERE account_key=? AND state IN ('queued','running')").run(now,key);
  }
  for(const key of autoChanged){
    const plan=accountPlan(db,key,settings);
    db.query('UPDATE rules SET next_quality=?,next_html=? WHERE account_key=? AND selected=1')
      .run(settings.enabled && plan.autoEnabled && (plan.probe||plan.candy)?now+plan.qualityMinutes*60000:null,plan.autoEnabled && plan.htmlAuto?now+plan.htmlMinutes*60000:null,key);
    if(!plan.autoEnabled){
      db.query("UPDATE jobs SET state='cancelled',finished_at=?,lease_until=NULL WHERE account_key=? AND source IN ('scheduled','event') AND state IN ('queued','running')").run(now,key);
      db.query('DELETE FROM resting_events WHERE account_key=?').run(key);
    }
  }
  db.exec('UPDATE app_state SET config_rev=config_rev+1');
  return {groups:listGroups(db)};

  function members(){return db.query('SELECT account_key FROM group_members WHERE group_id=?').all(id).map(row=>row.account_key);}
}
