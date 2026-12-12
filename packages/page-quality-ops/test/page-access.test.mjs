import {test,expect} from 'bun:test';
import {existsSync,mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {startService} from '../src/http/service.mjs';
import {FakeHost} from './support/fakes.mjs';

test('桌面引导只读宿主资源，服务重启后沿用已保存密钥且不公开令牌',async()=>{
  const values=new Map();
  const store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const host=new FakeHost();
  host.verifyManagementKey=async key=>{if(key!=='saved-gateway-key')throw Error('gateway_management_required');};
  const directory=mkdtempSync(join(tmpdir(),'quality-page-access-'));
  const pageAccessFile=pathToFileURL(join(directory,'.quality-ops','quality-page-access.js'));
  const reservation=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});
  const port=reservation.port;await reservation.stop(true);
  const origin=`http://127.0.0.1:${port}`;
  const boot=readFileSync(new URL('../page/boot.js',import.meta.url),'utf8');
  const post=(path,body)=>fetch(`${origin}/api/${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  async function openPage(){
    const folder=`https://wails.localhost/_magpie/plugin/${'a'.repeat(32)}/`;
    const navigation=Promise.withResolvers();
    const sandbox={URL,Date,setTimeout,clearTimeout,window:{magpie:{ready:Promise.resolve({dark:true}),options:{get:async()=>({port})}}},
      location:{replace:navigation.resolve}};
    sandbox.document={baseURI:folder+'index.html',querySelector:()=>({addEventListener(){}}),
      createElement:()=>({remove(){},setAttribute(name,value){this[name]=value;}}),head:{appendChild(script){
      expect(script.src.startsWith('./')).toBe(true);
      const resource=new URL(script.src,folder);
      expect(resource.origin+resource.pathname).toBe(folder+'.quality-ops/quality-page-access.js');
      runInNewContext(readFileSync(pageAccessFile,'utf8'),sandbox);
      script.onload();
    }}};
    runInNewContext(boot,sandbox);
    const target=new URL(await navigation.promise);
    expect(target.origin).toBe(origin);
    return new URLSearchParams(target.hash.slice(1)).get('access');
  }
  const start=()=>startService({port,pageAccessFile,application:{directory,host,store}});
  let service=start();
  try {
    expect((await fetch(`${origin}/quality-page-access.js`,{headers:{origin:'null'}})).status).toBe(404);
    const previous=await openPage();
    expect(previous).toMatch(/^[0-9a-f]{64}$/);
    expect((await post('connect',{pageAccess:previous})).status).toBe(401);
    expect((await post('pair',{gatewayKey:'saved-gateway-key'})).status).toBe(200);
    await service.stop();service=null;
    expect(existsSync(pageAccessFile)).toBe(false);
    service=start();
    expect((await post('connect',{pageAccess:previous})).status).toBe(401);
    const access=await openPage();
    expect(access).not.toBe(previous);
    const connection=await post('connect',{pageAccess:access});
    expect(connection.status).toBe(200);
    expect((await connection.json()).token).toMatch(/^[0-9a-f]{64}$/);
    values.delete('shared-gateway');
    expect((await post('connect',{pageAccess:access})).status).toBe(401);
  } finally {await service?.stop();}
});

test('没有页面令牌时连接接口仍要求配对',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'quality-page-access-missing-'));
  const reservation=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});
  const port=reservation.port;await reservation.stop(true);
  const service=startService({port,application:{directory,host:new FakeHost(),store:{get:async()=>undefined,set:async()=>{},remove:async()=>{}}}});
  try {
    const response=await fetch(`http://127.0.0.1:${port}/api/connect`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    expect(response.status).toBe(401);
  }
  finally {await service.stop();}
});
