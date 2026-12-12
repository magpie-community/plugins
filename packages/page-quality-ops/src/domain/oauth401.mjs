const revocations=new Set(['token_revoked','token_invalidated','refresh_token_invalidated','refresh_token_reused','invalid_grant']);

export function countOAuthRound({rule,kind,samples,credential,skipped=false}) {
  const empty={count:0,credentialEpoch:credential?.epoch ?? null,revokedEpoch:null};
  const old={count:rule.count401,credentialEpoch:rule.credential_epoch,revokedEpoch:rule.revoked_epoch};
  if(kind!=='oauth' || !rule.max401) return empty;
  if(skipped) return old;
  if(!samples.length || !credential?.epoch || credential.current401==='no') return empty;
  const same=credential.epoch===rule.credential_epoch;
  const own=sample=>sample.outcome==='own_401' && sample.epoch===credential.epoch && sample.direct===true;
  const pure=samples.every(own);
  const proved=pure && samples.some(sample=>revocations.has(sample.revocationCode));
  const revokedEpoch=proved ? credential.epoch:same ? rule.revoked_epoch:null;
  const qualified=pure || credential.current401==='yes' && revokedEpoch===credential.epoch && samples.every(sample=>own(sample)||sample.outcome==='model_unavailable');
  if(!qualified)return empty;
  return {count:Math.min(rule.max401,1+(same?rule.count401:0)),credentialEpoch:credential.epoch,revokedEpoch};
}

export function applyOAuthRound(db,job,account,samples,credential,skipped) {
  if(!job.rule_id || job.mode!=='quality' || account.kind!=='oauth')return;
  const rule=db.query('SELECT * FROM rules WHERE rule_id=? AND rule_rev=?').get(job.rule_id,job.rule_rev);
  if(!rule || !rule.max401)return;
  const next=countOAuthRound({rule,kind:account.kind,samples,credential,skipped});
  db.query('UPDATE rules SET count401=?,credential_epoch=?,revoked_epoch=? WHERE rule_id=?').run(next.count,next.credentialEpoch,next.revokedEpoch,rule.rule_id);
  if(skipped || next.count<rule.max401 || !credential?.epoch)return;
  const outstanding=db.query("SELECT 1 FROM route_actions WHERE account_key=? AND status IN ('queued','prepared','sent','uncertain')").get(account.account_key);
  if(outstanding || db.query('SELECT 1 FROM holds WHERE account_key=?').get(account.account_key) || ['plugin','uncertain'].includes(account.owner))return;
  db.query("UPDATE jobs SET state='cancelled' WHERE rule_id=? AND state='queued'").run(rule.rule_id);
  db.query('UPDATE route_actions SET rule_id=NULL WHERE rule_id=?').run(rule.rule_id);
  db.query('INSERT OR IGNORE INTO retired_provider_rules(account_key) VALUES (?)').run(account.account_key);
  db.query('DELETE FROM rules WHERE rule_id=?').run(rule.rule_id);
}
