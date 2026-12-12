import { createHash, timingSafeEqual } from 'node:crypto';
import { appState, getSettings } from '../db/catalog.mjs';

const digest=value=>createHash('sha256').update(value).digest();
const failure=(status,code)=>Response.json({error:{type:'quality_admission',code,message:code}},{status,headers:{'Cache-Control':'no-store'}});

export async function admitConversation(app,request,onAdmittedClient=()=>{}) {
  if(request.method!=='POST')return failure(405,'method_not_allowed');
  if(request.headers.has('origin') || request.headers.has('sec-fetch-site'))return failure(403,'local_client_required');
  const bearer=request.headers.get('authorization')?.match(/^Bearer ([!-~]+)$/i)?.[1];
  const credential=bearer && await app.credentials.key('gateway');
  if(!credential || !timingSafeEqual(digest(credential),digest(bearer)))return failure(401,'gateway_key_required');
  onAdmittedClient();
  const session=request.headers.get('x-magpie-session') || request.headers.get('session_id');
  if(!session || session.length>256)return failure(400,'stable_session_id_required');
  const body=await request.json().catch(()=>null);
  if(!body || typeof body.model!=='string' || !/^(?:codex\/)?[\w.-]+$/.test(body.model))return failure(400,'codex_model_required');
  const model=body.model.replace(/^codex\//,'');
  const {engine,db,host}=app;
  const settings=getSettings(db);
  if(!settings.enabled || !settings.dynamicWindow)return failure(503,'window_disabled');
  let signal=AbortSignal.any([request.signal,engine.admission.signal,engine.controller.signal]);
  let lease;
  try {
    lease=await engine.window.acquire(digest(session).toString('hex'),model,AbortSignal.any([signal,AbortSignal.timeout(120000)]));
    signal=AbortSignal.any([signal,lease.signal]);
    signal.throwIfAborted();
    if(appState(db).paused)throw Error('window_disabled');
    const reply=await host.forwardConversation(lease.target,model,session,body,bearer,signal,new URL(request.url).pathname);
    const headers=new Headers({'cache-control':'no-store','content-type':reply.headers.get('content-type') || 'application/json'});
    if(!reply.body){lease.release();return new Response(null,{status:reply.status,headers});}
    const reader=reply.body.getReader();
    const release=()=>{signal.removeEventListener('abort',release);lease.release();};
    signal.addEventListener('abort',release,{once:true});
    if(signal.aborted)release();
    const stream=new ReadableStream({
      async pull(controller) {
        try {
          const part=await reader.read();
          if(part.done){release();controller.close();}else {lease.touch();controller.enqueue(part.value);}
        } catch(error){release();controller.error(error);}
      },
      async cancel(){try{await reader.cancel();}finally{release();}},
    });
    return new Response(stream,{status:reply.status,headers});
  } catch(error){
    lease?.release();
    const code=['window_queue_full','window_no_accounts','window_disabled'].includes(error.message)?error.message:'window_not_ready';
    return failure(code==='window_queue_full'?429:503,code);
  }
}
