import { appState, getSettings } from './catalog.mjs';
import { accountPlan,qualityAccountKeys } from './groups.mjs';
import { withWrite } from './open.mjs';

const targets={image:{table:'pictures',id:'picture_id',epoch:'image_epoch'},history:{table:'history',id:'run_id',epoch:'history_epoch'}};
const categories=['pass','fail','limit','unknown','skip','html'];
const targetOf = kind => {
  if (!Object.hasOwn(targets,kind)) throw Error('invalid_kind');
  return targets[kind];
};

export function listHistory(db, {key=null, source=null, search='', aliasKeys=[], from=null, to=null, types=categories, includeHtml=false,pending=false,page=1,size=10,now=Date.now()}={}) {
  if (![10,20,50].includes(size) || !Number.isSafeInteger(page) || page<1 || !Array.isArray(types) || types.some(type => !categories.includes(type))) throw Error('invalid_page');
  const visible=[...new Set(includeHtml ? [...types,'html'] : types)];
  const conditions=['deleted_by IS NULL'];
  const params=[];
  if (key) {conditions.push('account_key=?');params.push(key);}
  if (source) {
    if(!['manual','batch','scheduled','event'].includes(source))throw Error('invalid_source');
    conditions.push('source=?');params.push(source);
  }
  if(search.trim()) {
    conditions.push('(instr(lower(label),lower(?))>0 OR account_key IN (SELECT value FROM json_each(?)))');
    params.push(search.trim(),JSON.stringify(aliasKeys));
  }
  const activeConditions=conditions.slice(1),activeParams=[...params];
  for(const [bound,comparison] of [[from,'>='],[to,'<']]) {
    if(bound === null) continue;
    if(!Number.isSafeInteger(bound)) throw Error('invalid_date');
    conditions.push(`finished_at${comparison}?`); params.push(bound);
    activeConditions.push(`run_at${comparison}?`);activeParams.push(bound);
  }
  if (!visible.length) conditions.push('0');
  else { conditions.push(`category IN (${visible.map(() => '?').join(',')})`); params.push(...visible); }
  const where=conditions.join(' AND ');
  const timeline=includeHtml && key ? `WITH timeline AS (
    SELECT h.*,NULL AS standalone_picture FROM history h
    UNION ALL
    SELECT p.picture_id,p.account_key,NULL,a.label,p.captured_at,p.captured_at,p.source,'html',p.model,p.effort,'html',
      NULL,NULL,NULL,NULL,'none','[]',NULL,p.picture_id FROM pictures p JOIN accounts a USING(account_key)
      WHERE p.account_key=? AND p.deleted_by IS NULL AND NOT EXISTS
      (SELECT 1 FROM history h WHERE h.run_id=p.run_id AND h.deleted_by IS NULL))` : '';
  const table=timeline ? 'timeline':'history';
  const bindings=timeline ? [key,...params]:params;
  return db.transaction(() => {
    const total=db.query(`${timeline} SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).get(...bindings).total;
    const current=Math.min(page,Math.max(1,Math.ceil(total/size)));
    const offset=(current-1)*size;
    const items=db.query(`${timeline} SELECT * FROM ${table} WHERE ${where} ORDER BY finished_at DESC,run_id DESC LIMIT ? OFFSET ?`).all(...bindings,size,offset)
      .map(({evidence_json,...row}) => ({...row,evidence:JSON.parse(evidence_json)}));
    const result={items,total,page:current,pageSize:size,first:total ? offset+1:0,last:total ? offset+items.length:0};
    if(!pending)return result;
    if(!visible.includes('html'))activeConditions.push("mode<>'html'");
    const activeWhere=activeConditions.length?'WHERE '+activeConditions.join(' AND '):'';
    const active=db.query(`WITH active AS (
      SELECT j.job_id,j.account_key,a.label,j.source,j.mode,j.state,j.due_at,a.rest_until,
        j.dedupe_key GLOB 'limit:*' AS limit_recheck,
        coalesce((SELECT min(reserved_at) FROM attempts WHERE job_id=j.job_id),j.due_at) AS run_at,
        (SELECT item FROM attempts WHERE job_id=j.job_id AND result IS NULL ORDER BY reserved_at DESC LIMIT 1) AS item,
        json_extract(j.options_json,'$.items') AS methods
      FROM jobs j JOIN accounts a USING(account_key) WHERE j.state IN ('queued','running') AND a.present=1
    ) SELECT *,count(*) OVER () AS total_active FROM active ${activeWhere}
      ORDER BY state='running' DESC,due_at,job_id LIMIT 50`).all(...activeParams);
    const settings=getSettings(db);
    const jobs=active.map(({total_active,methods,rest_until,limit_recheck,...job})=>({
      ...job,methods:JSON.parse(methods??'[]'),limitRecheck:!!limit_recheck,
      wait:job.state==='queued' && job.due_at>now ? settings.restEnabled && job.mode==='quality' && rest_until===job.due_at?'rest':'scheduled':null,
    }));
    const waiting=settings.enabled && !appState(db).paused && (!source || source==='scheduled') ? db.query(`WITH waiting AS (
      SELECT a.account_key,a.label,'scheduled' AS source,'quality' AS mode,
        CASE WHEN ? THEN a.rest_until END AS rest_until,coalesce(CASE WHEN ? THEN a.rest_until END,h.since_at) AS run_at
      FROM holds h JOIN accounts a USING(account_key)
      WHERE h.reason='limit' AND a.account_key IN (SELECT value FROM json_each(?)) AND NOT EXISTS
        (SELECT 1 FROM jobs j WHERE j.account_key=a.account_key AND j.mode='quality' AND j.state IN ('queued','running'))
    ) SELECT *,count(*) OVER () AS total_waiting FROM waiting ${activeWhere} ORDER BY run_at,account_key LIMIT 50`)
      .all(+settings.restEnabled,+settings.restEnabled,JSON.stringify([...qualityAccountKeys(db,settings)]),...activeParams) : [];
    const waitingRechecks=waiting.map(({total_waiting,rest_until,...row})=>{
      const plan=accountPlan(db,row.account_key,settings);
      return {...row,resting:rest_until>now,restUntil:rest_until,methods:['probe','candy'].filter(item=>plan[item])};
    });
    return {...result,pendingTotal:active[0]?.total_active??0,pending:jobs,waitingRecheckTotal:waiting[0]?.total_waiting??0,waitingRechecks};
  })();
}

export function listPictures(db,key) {
  return db.query(`SELECT picture_id,account_key,run_id,captured_at,source,model,effort,width,height,animation IS NOT NULL AS animated FROM pictures
    WHERE account_key=? AND deleted_by IS NULL ORDER BY captured_at DESC,picture_id DESC`).all(key);
}
export function prunePictures(db, now) {
  const settings=getSettings(db);
  db.query('DELETE FROM pictures WHERE captured_at<?').run(now-settings.imageDays*86400000);
  db.query(`DELETE FROM pictures WHERE picture_id IN (SELECT picture_id FROM
    (SELECT picture_id,row_number() OVER (PARTITION BY account_key ORDER BY captured_at DESC,picture_id DESC) AS rank
    FROM pictures WHERE deleted_by IS NULL) WHERE rank>?)`).run(settings.imageLimit);
}

export function appendHistory(db,job,record,options) {
  db.query(`INSERT INTO history(run_id,account_key,rule_id,label,started_at,finished_at,source,mode,model,effort,category,before_quality,after_quality,before_on,after_on,action_status,evidence_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(job.job_id,job.account_key,record.ruleId,record.label,record.started,record.finished,job.source,options.items.join('+'),options.model ?? '',options.effort ?? '',record.category,
      record.beforeQuality,record.afterQuality,record.beforeOn,record.beforeOn,record.actionStatus,JSON.stringify(record.evidence));
}

export function savePicture(db,job,image,options,finished,runId) {
  if (!image || !(image.bytes instanceof Uint8Array) || image.bytes.length<12 || image.bytes.length>1048576
    || Buffer.from(image.bytes.subarray(0,4)).toString()!=='RIFF' || Buffer.from(image.bytes.subarray(8,12)).toString()!=='WEBP') throw Error('invalid_image');
  db.query(`INSERT INTO pictures(picture_id,account_key,run_id,captured_at,source,model,effort,width,height,webp,animation)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(),job.account_key,runId,finished,job.source,options.model,options.effort,image.width,image.height,image.bytes,image.animation??null);
  prunePictures(db,finished);
}

export function expireDeletions(db,now) {
  return withWrite(db, () => {
    for (const {table} of Object.values(targets)) db.query(`DELETE FROM ${table} WHERE deleted_by IN (SELECT batch_id FROM deletions WHERE expires_at<=?)`).run(now);
    db.query('DELETE FROM deletions WHERE expires_at<=?').run(now);
  });
}

export function hideBatch(db,kind,ids,accountKey,now) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.length)) throw Error('invalid_ids');
  const {table,id,epoch}=targetOf(kind), selection=[...new Set(ids)], batchId=crypto.randomUUID();
  return withWrite(db, () => {
    db.query('INSERT INTO deletions VALUES (?,?,?,?,?)').run(batchId,kind,appState(db)[epoch],selection.length,now+3000);
    const update=db.query(`UPDATE ${table} SET deleted_by=? WHERE ${id}=? AND deleted_by IS NULL AND (? IS NULL OR account_key=?)`);
    for(const selected of selection) if(update.run(batchId,selected,accountKey,accountKey).changes!==1) throw Error('selection_conflict');
    return {batchId,count:selection.length,expiresAt:now+3000,serverNow:now};
  });
}

export function undoBatch(db,batchId,now) {
  return withWrite(db, () => {
    const batch=db.query('SELECT * FROM deletions WHERE batch_id=?').get(batchId);
    if(!batch || now>=batch.expires_at) throw Error('undo_expired');
    const {table,id,epoch}=targetOf(batch.target);
    if(appState(db)[epoch]!==batch.epoch) throw Error('undo_expired');
    const hidden=db.query(`SELECT ${id} AS id FROM ${table} WHERE deleted_by=?`).all(batchId);
    if(batch.target==='history' && hidden.length!==batch.item_count) throw Error('undo_expired');
    db.query(`UPDATE ${table} SET deleted_by=NULL WHERE deleted_by=?`).run(batchId);
    if(batch.target==='image') prunePictures(db,now);
    const present=db.query(`SELECT 1 FROM ${table} WHERE ${id}=?`);
    const restored=hidden.filter(row => present.get(row.id)).length;
    db.query('DELETE FROM deletions WHERE batch_id=?').run(batchId);
    return {restored,retentionExcluded:batch.item_count-restored,serverNow:now};
  });
}

export function clearKind(db,kind) {
  const {table,epoch}=targetOf(kind);
  return withWrite(db, () => {
    const affected=db.query(`DELETE FROM ${table}`).run().changes;
    db.query('DELETE FROM deletions WHERE target=?').run(kind);
    db.exec(`UPDATE app_state SET ${epoch}=${epoch}+1 WHERE singleton=1`);
    return {affected,epoch:appState(db)[epoch]};
  });
}
