export function readProgress(db,after,requestId=null){
  if(after!==null && (!Number.isSafeInteger(after) || after<0))throw Error('invalid_cursor');
  return db.transaction(()=>{
    const latest=db.query('SELECT coalesce(max(rowid),0) AS id FROM jobs').get().id;
    const start=after??db.query("SELECT min(rowid)-1 AS id FROM jobs WHERE state IN ('queued','running')").get().id??latest;
    const where=requestId?'j.request_id=?':'j.rowid>?';
    const rows=db.query(`SELECT j.state,h.category,json_extract(h.evidence_json,'$[0].code') AS reason,count(*) AS count
      FROM jobs j LEFT JOIN history h ON h.run_id=j.job_id WHERE ${where} GROUP BY j.state,h.category,reason`).all(requestId??start);
    const result={start,latest,total:0,finished:0,queued:0,running:0,stopped:0,skip:0,resting:0};
    for(const {state,category,reason,count} of rows){
      result.total+=count;
      if(state==='queued' || state==='running')result[state]+=count;
      else result.finished+=count;
      if(state==='interrupted' || state==='cancelled')result.stopped+=count;
      if(category==='skip')result.skip+=count;
      if(category==='skip' && reason==='resting')result.resting+=count;
    }
    if(result.running===1){
      result.stage=db.query(`SELECT a.item,a.reserved_at,json_array_length(j.options_json,'$.items') AS items,
        (SELECT count(*) FROM attempts prior WHERE prior.job_id=j.job_id AND prior.result IS NOT NULL) AS completed
        FROM jobs j JOIN attempts a USING(job_id)
        WHERE ${where} AND j.state='running' AND a.result IS NULL ORDER BY a.reserved_at DESC LIMIT 1`).get(requestId??start);
    }
    return result;
  })();
}
