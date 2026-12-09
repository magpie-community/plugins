import {test,expect} from 'bun:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startService} from '../src/http/service.mjs';
import {MagpieHost} from '../src/host/magpie.mjs';
import {FakeHost} from './support/fakes.mjs';

test('两个 HTTP 入口在检测后才转发，保留流、长对话、账号绑定与管理体积上限',async()=>{
  const key=crypto.randomUUID();
  const storage=new Map([['shared-gateway',key]]);
  const store={get:async name=>storage.get(name),set:async(name,value)=>storage.set(name,value),remove:async name=>storage.delete(name)};
  const forwarded=[];
  const upstream=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const body=await request.json();
    forwarded.push([new URL(request.url).pathname,request.headers.get('x-magpie-session'),decodeURIComponent(request.headers.get('x-magpie-account')),body.model,request.headers.get('authorization')===`Bearer ${key}`]);
    return body.stream?new Response('data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}):Response.json({received:body.input.length});
  }});
  const host=new FakeHost();
  host.verifyManagementKey=async input=>{if(input!==key)throw Error('gateway_key_rejected');};
  const transport=new MagpieHost({address:`127.0.0.1:${upstream.port}`});
  host.forwardConversation=transport.forwardConversation.bind(transport);
  const started=Promise.withResolvers(),answer=Promise.withResolvers();
  host.runPinned=async()=>{started.resolve();return answer.promise;};
  const reservation=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});
  const port=reservation.port;await reservation.stop(true);
  const service=startService({port,application:{directory:mkdtempSync(join(tmpdir(),'quality-admission-')),host,store}});
  const origin=`http://127.0.0.1:${port}`;
  let session='';
  const command=(path,method,body)=>fetch(origin+'/api/'+path,{method,headers:{'content-type':'application/json','x-quality-session':session},body:JSON.stringify(body)});
  const send=(path,body)=>fetch(origin+path,{method:'POST',headers:{authorization:`Bearer ${key}`,'x-magpie-session':'thread-a','content-type':'application/json'},body:JSON.stringify(body)});
  try{
    session=(await (await command('pair','POST',{gatewayKey:key})).json()).token;
    const overview=await (await command('overview','GET')).json();
    expect(overview.selectedKeys.sort()).toEqual(['A','B']);
    const setup=await (await command('settings','PATCH',{requestId:'setup',expectedRev:overview.configRev,patch:{dynamicWindow:true,candy:true,probe:false,htmlAuto:false}})).json();
    const large='x'.repeat(70000);
    expect((await command('runs','POST',{extra:large})).status).toBe(413);
    const pending=send('/v1/responses',{model:'gpt-test',input:large});
    await started.promise;expect(forwarded).toHaveLength(0);
    answer.resolve({outcome:'completed',text:'21'});
    const result=await pending;expect(result.status).toBe(200);expect(await result.json()).toEqual({received:large.length});
    const stream=await send('/v1/chat/completions',{model:'codex/gpt-test',messages:[],stream:true});
    expect(stream.headers.get('content-type')).toBe('text/event-stream');expect(await stream.text()).toBe('data: [DONE]\n\n');
    expect(forwarded).toEqual([['/v1/responses','thread-a','codex/A','codex/gpt-test',true],['/v1/chat/completions','thread-a','codex/A','codex/gpt-test',true]]);
    expect((await command('settings','PATCH',{requestId:'pause',expectedRev:setup.configRev,patch:{enabled:false}})).status).toBe(200);
    expect((await send('/v1/responses',{model:'gpt-test',input:'pause'})).status).toBe(503);
    expect(forwarded).toHaveLength(2);
  } finally {answer.resolve({outcome:'completed',text:'21'});await service.stop();await upstream.stop(true);}
},12000);
