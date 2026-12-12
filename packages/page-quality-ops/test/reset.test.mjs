import {test,expect} from 'bun:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openApplication} from '../src/http/application.mjs';
import {apiHandler} from '../src/http/routes.mjs';
import {onceWithState} from '../src/runtime/queue.mjs';
import {FakeClock,FakeHost} from './support/fakes.mjs';

test('重置卡请求按请求键幂等，重启遗留的 pending 不会再次消费',async()=>{
  const values=new Map(),store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const clock=new FakeClock(),host=new FakeHost(),app=openApplication({directory:mkdtempSync(join(tmpdir(),'quality-reset-')),store,host,now:clock.now});
  let uses=0;
  host.useReset=async()=>{uses++;return {code:'reset'};};
  host.refreshQuotaForDisplay=async()=>({login:'ok',quota:{report:{windows:[]}}});
  try {
    const route=apiHandler(app,3468),session=app.sessions.issue().token;
    const key=(await app.host.listAccounts())[0].accountKey;
    await route(new Request('http://127.0.0.1:3468/api/overview',{headers:{'x-quality-session':session}}),new URL('http://127.0.0.1:3468/api/overview'));
    const path=`/api/accounts/${key}/reset`,body={requestId:'reset-once',confirmed:true};
    const call=()=>route(new Request(`http://127.0.0.1:3468${path}`,{method:'POST',headers:{'content-type':'application/json','x-quality-session':session},body:JSON.stringify(body)}),new URL(`http://127.0.0.1:3468${path}`));
    expect((await call()).status).toBe(200);expect(uses).toBe(1);
    expect((await call()).status).toBe(200);expect(uses).toBe(1);
    const pending={requestId:'reset-pending',confirmed:true};
    onceWithState(app.db,pending.requestId,{path:`/api/accounts/${key}/reset`,body:pending},clock.now(),()=>({code:'quota_reset_pending'}));
    const pendingPath=`/api/accounts/${key}/reset`;
    const response=await route(new Request(`http://127.0.0.1:3468${pendingPath}`,{method:'POST',headers:{'content-type':'application/json','x-quality-session':session},body:JSON.stringify(pending)}),new URL(`http://127.0.0.1:3468${pendingPath}`));
    expect(response.status).toBe(409);expect(uses).toBe(1);
  } finally {await app.close();}
});
