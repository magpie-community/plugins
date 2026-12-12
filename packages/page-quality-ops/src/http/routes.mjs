import { appState,getSettings,saveSettings } from '../db/catalog.mjs';
import { clearKind,hideBatch,listHistory,listPictures,prunePictures,undoBatch } from '../db/records.mjs';
import { once,onceWithState } from '../runtime/queue.mjs';
import { holdsFor,userAction } from '../runtime/actions.mjs';
import { checkUpdate } from '../host/releases.mjs';
import { changeGroup,listGroups } from '../db/groups.mjs';
import {readProgress} from '../db/progress.mjs';
import {maxAccountConcurrency} from '../host/magpie.mjs';

const routes = [
  ['run-progress','GET'],
  ['groups','POST'],
  ['pair','POST'],['connect','POST'], ['overview','GET'],['updates','GET'],['settings','PATCH'],['runs','POST'],['history','GET'],
  ['credentials/gateway','PUT'],['credentials/gateway/status','GET'],['credentials/gateway/reveal','POST'],
  ['ticket-setup','GET'],['ticket-setup/enable','POST'],['ticket-setup/restore','POST'],
  ['accounts/[^/]+/quota','POST'],
  ['accounts/[^/]+/reset','POST'],
  ['accounts/[^/]+/concurrency','PUT'],
  ['pictures','GET'],['deletions','POST'],['clear','POST'],['jobs/[^/]+','GET'],['actions/[^/]+','GET'],
  ['accounts/[^/]+/routing','POST'],['pictures/[^/]+','GET'],['deletions/[^/]+/undo','POST'],['selection-uploads/[\\w-]+/\\d+','PUT'],
].map(([pattern,method])=>[new RegExp(`^/api/${pattern}$`),method]);

const errorStatus = code => code==='pair_limited' ? 429 : code==='gateway_key_rejected' ? 401 : ['gateway_management_required','quota_reset_unauthorized'].includes(code) ? 403 : code==='undo_expired' ? 410
  : code.endsWith('conflict') || code==='group_paused' ? 409 : code==='not_found' || code==='account_unavailable' ? 404
  : code.startsWith('invalid_') ? 422 : 503;
const numeric=(params,field,fallback)=>params.has(field) ? Number(params.get(field)):fallback;

async function readCommand(request) {
  const limit=65536;
  if(Number(request.headers.get('content-length'))>limit)throw Error('command_too_large');
  const reader=request.body?.getReader();
  if(!reader)throw Error('invalid_json');
  const chunks=[];
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>limit){await reader.cancel();throw Error('command_too_large');}
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
}

export function apiHandler(app,port,pageAccess) {
  const {db,engine,now}=app;
  const uploads=new Map();
  const resetting=new Set();
  return async function handle(request,url) {
    const path=url.pathname;
    const method=routes.find(([regex])=>regex.test(path))?.[1];
    const origin=request.headers.get('origin');
    const origins=['null',`http://127.0.0.1:${port}`,`http://localhost:${port}`];
    const headers=new Headers({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'});
    const json=(data,status=200)=>Response.json(data,{status,headers});
    const fail=(code,status)=>json({error:{code,message:code}},status);
    const badBody=error=>error.message==='command_too_large'?fail(error.message,413):fail('invalid_json',400);
    if(origin && !origins.includes(origin)) return fail('forbidden_origin',403);
    if(origin) headers.set('Access-Control-Allow-Origin',origin);
    if(path==='/api/page-call') {
      if(request.method!=='POST' || request.headers.get('content-type')?.split(';')[0]!=='text/plain')return fail('invalid_envelope',415);
      let call;
      try {call=await readCommand(request);}catch(error){return badBody(error);}
      if(!call || typeof call.path!=='string' || !/^[a-z][a-z0-9/-]*(?:\?[^#\r\n]*)?$/i.test(call.path)
        || !['GET','POST','PUT','PATCH'].includes(call.method))return fail('invalid_envelope',400);
      const endpoint=new URL(`/api/${call.path}`,url.origin);
      if(!routes.some(([pattern,allowed])=>pattern.test(endpoint.pathname) && allowed===call.method))return fail('not_found',404);
      const forwarded=new Headers({'content-type':'application/json'});
      if(origin)forwarded.set('origin',origin);
      if(typeof call.session==='string') forwarded.set('x-quality-session',call.session);
      const inner=new Request(endpoint,{method:call.method,headers:forwarded,body:call.method==='GET'?undefined:JSON.stringify(call.body??{})});
      return handle(inner,endpoint);
    }
    if(!method) return fail('not_found',404);
    if(request.method==='OPTIONS') {
      if(!origin || request.headers.get('access-control-request-method')!==method) return fail('forbidden_method',403);
      const asked=(request.headers.get('access-control-request-headers') ?? '').toLowerCase().split(',').map(value=>value.trim()).filter(Boolean);
      if(asked.some(name=>!['content-type','x-quality-session'].includes(name))) return fail('forbidden_header',403);
      headers.set('Access-Control-Allow-Methods',method);
      headers.set('Access-Control-Allow-Headers','Content-Type, X-Quality-Session');
      return new Response(null,{status:204,headers});
    }
    if(request.method!==method) return fail('method_not_allowed',405);
    const session=request.headers.get('x-quality-session');
    if(!['/api/pair','/api/connect'].includes(path) && !app.sessions.has(session)) return fail('pair_required',401);
    let body={};
    if(method!=='GET') {
      if(request.headers.get('content-type')?.split(';')[0]!=='application/json') return fail('invalid_content_type',415);
      try {body=await readCommand(request);}catch(error){return badBody(error);}
      if(!body || typeof body!=='object' || Array.isArray(body)) return fail('invalid_json',400);
    }
    const params=url.searchParams;
    const command=operation=>once(db,body.requestId,{path,body},now(),operation);
    const segments=path.split('/');
    try {
      if(path==='/api/pair'){
        if(Object.hasOwn(body,'code'))return fail('invalid_pair_method',422);
        return json(await app.sessions.pair(body.gatewayKey));
      }
      if(path==='/api/connect'){
        if(!pageAccess?.verify(body.pageAccess))return fail('pair_required',401);
        const key=await app.credentials.key('admin');
        if(!key)return fail('pair_required',401);
        await app.host.verifyManagementKey(key);
        return json(app.sessions.issue());
      }
      if(path==='/api/credentials/gateway/status') return json(await app.credentials.status());
      if(path==='/api/credentials/gateway/reveal') return json({key:await app.credentials.reveal()});
      if(path==='/api/credentials/gateway') return json(await app.credentials.save(body.key));
      if(path==='/api/updates') return json(await checkUpdate(getSettings(db).repository));
      if(path==='/api/groups'){
        const result=command(()=>changeGroup(db,body,getSettings(db),now()));
        engine.cancelStaleJobs();
        return json(result);
      }
      if(path==='/api/ticket-setup')return json(await app.host.ticketStatus?.() ?? {state:'unknown'});
      if(path==='/api/ticket-setup/enable' || path==='/api/ticket-setup/restore'){
        if(body.confirmed!==true)return fail('invalid_confirmation',422);
        if(appState(db).paused)return fail('plugin_paused',409);
        if(!app.host.configureTicketHeader)throw Error('ticket_status_unknown');
        return json(await app.host.configureTicketHeader(path.endsWith('/enable')));
      }
      if(path==='/api/overview') {
        const online=await engine.reload().then(()=>true,()=>false);
        const concurrency=online && app.host.accountConcurrency?await app.host.accountConcurrency(engine.catalog):new Map();
        const settings=getSettings(db);
        const windowRoles=settings.enabled && settings.dynamicWindow ? engine.window.roles() : new Map();
        const roleCounts={active:0,retained:0,reserve:0};
        for(const role of windowRoles.values())roleCounts[role]++;
        const activeManualModes=new Map();
        for(const {account_key,mode} of db.query(`SELECT DISTINCT account_key,json_extract(options_json,'$.items[0]') AS mode
          FROM jobs WHERE source='manual' AND state IN ('queued','running')`).all()){
          if(!activeManualModes.has(account_key))activeManualModes.set(account_key,[]);
          activeManualModes.get(account_key).push(mode);
        }
        const accounts=db.query(`SELECT a.*,m.group_id,c.failed_at,
          (SELECT j.finished_at FROM jobs j WHERE j.account_key=a.account_key AND j.mode='quality' AND j.state='done'
            AND EXISTS(SELECT 1 FROM attempts WHERE job_id=j.job_id) ORDER BY j.finished_at DESC LIMIT 1) AS last_quality_at
          FROM accounts a LEFT JOIN group_members m USING(account_key)
          LEFT JOIN recovery_checks c USING(account_key) WHERE present=1 ORDER BY label,account_key`).all().map(account=>{
          const key=account.account_key;
          const raw=engine.catalog.find(item=>item.accountKey===key);
          const status=engine.statusByKey.get(key);
          const routing=account.observed_on===0 ? db.query(`SELECT status,reason_code AS reason FROM route_actions WHERE account_key=? AND desired_on=1
            AND intent_rev=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(key,account.intent_rev):null;
          const last=db.query('SELECT before_quality,after_quality,evidence_json FROM history WHERE account_key=? AND mode<>\'html\' AND deleted_by IS NULL ORDER BY finished_at DESC,run_id DESC LIMIT 1').get(key);
          const latestPicture=db.query('SELECT picture_id,captured_at FROM pictures WHERE account_key=? AND deleted_by IS NULL ORDER BY captured_at DESC,picture_id DESC LIMIT 1').get(key);
          return {accountKey:key,label:account.label,user:raw?.user??'',groupId:account.group_id,kind:account.kind,quality:account.quality,observedOn:account.observed_on===null ? null : !!account.observed_on,
            owner:account.owner,manual:account.manual,intentRev:account.intent_rev,holds:holdsFor(db,key),routing:routing??null,models:raw?.models ?? [],plan:status?.subscription?.plan || raw?.plan || null,
            paidUntil:status?.subscription?.paidUntil??null,restSince:account.failed_at,restUntil:settings.restEnabled?account.rest_until:null,
            lastQualityAt:account.last_quality_at,activeManualModes:activeManualModes.get(key)??[],
            concurrency:concurrency.get(key)??null,windowRole:windowRoles.get(key)??null,
            latestEvidence:last ? JSON.parse(last.evidence_json):[],beforeQuality:last?.before_quality ?? null,
            quota:status?.quota ?? null,resetCredits:status?.resetCredits??null,login:status?.login ?? 'unknown',
            latestPictureId:latestPicture?.picture_id ?? null,latestPictureAt:latestPicture?.captured_at ?? null};
        });
        let nextQualityAt=null;
        if(settings.dynamicWindow){
          const observedAt=now();
          for(const slot of engine.window.slots.values()){
            const due=Math.max(slot.readyUntil,slot.retryAt);
            if(due>observedAt && (nextQualityAt===null || due<nextQualityAt))nextQualityAt=due;
          }
        }else{
          nextQualityAt=db.query('SELECT MIN(next_quality) AS due FROM rules JOIN accounts USING(account_key) WHERE selected=1 AND present=1').get().due;
        }
        const lastScheduled=db.query("SELECT category,finished_at FROM history WHERE source='scheduled' AND mode<>'html' AND deleted_by IS NULL ORDER BY finished_at DESC LIMIT 1").get();
        return json({accounts,online,nextQualityAt,lastScheduled,windowStatus:{...roleCounts,targets:windowRoles.size,waiting:engine.window.waiters.size,trace:engine.window.traceStatus,port},settings,configRev:appState(db).config_rev,capabilities:{...app.host.capabilities,html:!!engine.render,accountConcurrencyMax:app.host.setAccountConcurrency?maxAccountConcurrency:null},
          groups:listGroups(db),selectedKeys:db.query('SELECT account_key FROM rules WHERE selected=1').all().map(row=>row.account_key)});
      }
      if(path==='/api/settings') {
        const before=appState(db).policy_rev;
        const previous=getSettings(db);
        const saved=command(()=>{const result=saveSettings(db,body.expectedRev,body.patch,now());if(result.settings.enabled)prunePictures(db,now());return result;});
        const current=getSettings(db);
        if(before!==appState(db).policy_rev || previous.enabled!==current.enabled)engine.configurationChanged();
        else if(previous.ungroupedEnabled!==current.ungroupedEnabled)engine.cancelStaleJobs();
        if(Object.hasOwn(body.patch,'detectionConcurrency') || Object.hasOwn(body.patch,'htmlConcurrency'))engine.fillSlots();
        return json(saved);
      }
      if(path==='/api/runs' && appState(db).paused && body.mode!=='html')return fail('plugin_paused',409);
      if(path==='/api/runs') {
        const reply=engine.submit(body);
        engine.fillSlots();
        return json(reply,202);
      }
      if(path==='/api/run-progress')return json(readProgress(db,numeric(params,'after',null),params.get('requestId')));
      if(segments[2]==='jobs' || segments[2]==='actions') {
        const job=segments[2]==='jobs';
        const row=job ? db.query('SELECT job_id AS id,state,finished_at FROM jobs WHERE job_id=?').get(segments[3])
          : db.query('SELECT action_id AS actionId,account_key AS accountKey,status,desired_on AS desiredOn,readback_on AS observedOn,reason_code AS reasonCode,intent_rev AS intentRev FROM route_actions WHERE action_id=?').get(segments[3]);
        return row ? json(row) : fail('not_found',404);
      }
      if(segments[2]==='accounts' && segments[4]==='quota') {
        const signal=engine.controller.signal;
        const account=await app.host.readRouting(segments[3]);
        if(signal.aborted)return fail('plugin_paused',409);
        const snapshot=app.host.refreshQuotaForDisplay ? await app.host.refreshQuotaForDisplay(account) : {quota:await app.host.refreshAccountQuota(account)};
        if(signal.aborted)return fail('plugin_paused',409);
        const subscription=engine.updateAccountStatus(account.accountKey,snapshot);
        const status=engine.statusByKey.get(account.accountKey);
        return json({quota:status.quota??null,resetCredits:status.resetCredits??null,resetRead:!!snapshot.quota?.report?.resets,
          login:status.login??'unknown',plan:subscription?.plan || account.plan || null,paidUntil:subscription?.paidUntil??null});
      }
      if(segments[2]==='accounts' && segments[4]==='reset') {
        if(!app.host.useReset)throw Error('quota_reset_unavailable');
        if(body.confirmed!==true)return fail('invalid_confirmation',422);
        const key=segments[3];
        if(resetting.has(key))return fail('quota_reset_conflict',409);
        let reservation;
        try {reservation=onceWithState(db,body.requestId,{path,body},now(),()=>({code:'quota_reset_pending'}));}
        catch(error) {
          const code=error.message==='request_conflict'?'request_conflict':error.message;
          return fail(code,errorStatus(code));
        }
        const prior=reservation.reply;
        if(!reservation.created){
          if(prior.code==='reset')return json(prior);
          return fail(prior.code==='quota_reset_pending'?'quota_reset_conflict':prior.code??'quota_reset_uncertain',409);
        }
        if(prior.code!=='quota_reset_pending')return prior.code==='reset'?json(prior):fail(prior.code,errorStatus(prior.code));
        resetting.add(key);
        const save=result=>db.query('UPDATE commands SET reply_json=? WHERE request_id=?').run(JSON.stringify(result),body.requestId);
        try {
          const account=await app.host.readRouting(key);
          if(engine.controller.signal.aborted)throw Error('plugin_paused');
          await app.host.useReset(account);
          save({code:'reset'});
          const snapshot=await app.host.refreshQuotaForDisplay(account).catch(()=>null);
          if(snapshot)engine.updateAccountStatus(key,snapshot);
          return json({code:'reset',refreshed:!!snapshot?.quota?.report});
        } catch(error) {
          const code=['no_credit','nothing_to_reset','quota_reset_unauthorized','quota_reference_unavailable','account_unavailable','plugin_paused'].includes(error.message)
            ? error.message:'quota_reset_uncertain';
          save({code});return fail(code,errorStatus(code));
        } finally {resetting.delete(key);}
      }
      if(segments[2]==='accounts' && segments[4]==='concurrency') {
        if(!app.host.setAccountConcurrency)throw Error('account_concurrency_unavailable');
        const {limit}=body;
        if(limit!==null && (!Number.isSafeInteger(limit) || limit<0 || limit>maxAccountConcurrency))return fail('invalid_account_concurrency',422);
        return json(await app.host.setAccountConcurrency(segments[3],limit,engine.controller.signal));
      }
      if(segments[2]==='accounts') return json(userAction(db,segments[3],body.enabled,body.expectedIntentRev,body.requestId,now()),202);
      if(path==='/api/history') {
        const search=(params.get('search')??'').trim().toLowerCase();
        const aliasKeys=search ? engine.catalog.filter(row=>[row.user,row.label].some(value=>value?.toLowerCase().includes(search))).map(row=>row.accountKey) : [];
        return json(listHistory(db,{key:params.get('accountKey'),source:params.get('source'),search,aliasKeys,types:params.has('categories') ? params.get('categories').split(',').filter(Boolean):undefined,
          includeHtml:params.get('includeHtml')==='true',pending:params.get('pending')==='true',from:numeric(params,'fromMs',null),to:numeric(params,'toMs',null),page:numeric(params,'page',1),size:numeric(params,'pageSize',10),now:now()}));
      }
      if(path==='/api/pictures') {
        if(!params.get('accountKey')) return fail('invalid_account',422);
        const items=listPictures(db,params.get('accountKey'));return json({items,total:items.length});
      }
      if(segments[2]==='pictures') {
        const picture=params.get('animation')==='1'
          ? db.query('SELECT animation AS media FROM pictures WHERE picture_id=? AND deleted_by IS NULL').get(segments[3])
          : db.query('SELECT webp AS media FROM pictures WHERE picture_id=? AND deleted_by IS NULL').get(segments[3]);
        if(!picture?.media) return fail('not_found',404);
        headers.set('Content-Type','image/webp');return new Response(picture.media,{headers});
      }
      if(segments[2]==='selection-uploads') {
        for(const [key,upload] of uploads) if(upload.expires<=now()) uploads.delete(key);
        const key=`${session}/${segments[3]}`,part=Number(segments[4]);
        if(part>199 || !Array.isArray(body.ids) || body.ids.length>500 || body.ids.some(id=>typeof id!=='string'||id.length>128)) return fail('invalid_ids',422);
        const upload=uploads.get(key) ?? {parts:new Map(),kind:body.kind,accountKey:body.accountKey ?? null,expires:now()+300000};
        if(upload.kind!==body.kind || upload.accountKey!==(body.accountKey??null)) return fail('selection_conflict',409);
        const old=upload.parts.get(part);
        if(old && JSON.stringify(old)!==JSON.stringify(body.ids)) return fail('selection_conflict',409);
        upload.parts.set(part,body.ids);uploads.set(key,upload);return json({part});
      }
      if(path==='/api/deletions') return json(command(()=>{
        let ids=body.ids;
        if(body.uploadId){const upload=uploads.get(`${session}/${body.uploadId}`);
          if(!upload || upload.expires<=now() || upload.kind!==body.kind || upload.accountKey!==(body.accountKey??null) || upload.parts.size!==body.partCount) throw Error('selection_conflict');
          ids=[];for(let index=0;index<body.partCount;index++){const part=upload.parts.get(index);if(!part) throw Error('selection_conflict');ids.push(...part);}}
        return hideBatch(db,body.kind,ids,body.accountKey??null,now());
      }));
      if(segments[2]==='deletions') return json(command(()=>undoBatch(db,segments[3],now())));
      if(path==='/api/clear' && body.confirmed===true && ['history','image'].includes(body.kind)) return json(command(()=>clearKind(db,body.kind)));
      return fail('invalid_command',422);
    } catch(error) {
      const code=/^[a-z_]+(?::[a-zA-Z_]+)?$/.test(error.message) ? error.message : 'service_unavailable';
      return fail(code,errorStatus(code));
    }
  };
}
