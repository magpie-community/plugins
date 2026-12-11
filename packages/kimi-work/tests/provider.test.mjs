import {test,expect} from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {_internal as I} from '../index.mjs';

const session={uid:'fixture-account',workToken:'synthetic-work-token',webToken:'synthetic-web-token',webRefresh:'synthetic-refresh-token',deviceId:'fixture-device-id'};
const account={source:'kimi-work-desktop',uid:session.uid,access:session.webToken,refresh:session.webRefresh,expires:0};
const json=x=>Response.json(x);
const modelPayload={data:[{id:'k3-agent',display_name:'K3',context_length:1000000,supports_image_in:true,
  supports_reasoning:true,reasoningEffortOptions:[{effort:'REASONING_EFFORT_HIGH'}]}]};

test('desktop import reads only the Work credential origin and supports a redirected agent configuration',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kimi-work-fixture-'));
  const file=path.join(dir,'config.json');
  const doc={credentials:{kimiCode:{apiKey:'synthetic-work',baseUrl:I.BASE},kimiWeb:{accessToken:'synthetic-web',refreshToken:'synthetic-refresh',userId:'fixture-user'}},
    model:{providers:{'daimon-kimi-code':{baseUrl:'http://127.0.0.1:1234/v1'}}}};
  try{
    fs.writeFileSync(file,JSON.stringify(doc));const raw=fs.readFileSync(file);
    fs.mkdirSync(path.join(dir,'runtime','kimi-code','home'),{recursive:true});
    const deviceFile=path.join(dir,'runtime','kimi-code','home','device_id');
    fs.writeFileSync(deviceFile,'fixture-device-id\n');
    expect(I.readDesktop(file)).toMatchObject({workToken:'synthetic-work',webRefresh:'synthetic-refresh',deviceId:'fixture-device-id'});
    expect(fs.readFileSync(file)).toEqual(raw);
    expect(fs.readFileSync(deviceFile,'utf8')).toBe('fixture-device-id\n');
    doc.credentials.kimiCode.baseUrl='https://api.kimi.com/coding/v1';fs.writeFileSync(file,JSON.stringify(doc));
    expect(()=>I.readDesktop(file)).toThrow();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('sign-in imports web credentials without copying the Work API key',async()=>{
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    expect(url).toBe(I.BASE+'/models');
    expect(init.headers['X-Msh-Device-Id']).toBe(session.deviceId);
    return json(modelPayload);
  }});
  const flow=await p.auth.methods[0].authorize(),auth=await flow.callback();
  expect(auth).toMatchObject({type:'success',source:'kimi-work-desktop',uid:session.uid});
  expect(JSON.stringify(auth)).not.toContain(session.workToken);
  expect(auth).toMatchObject({access:session.webToken,refresh:session.webRefresh});
});

test('inference always uses the Work gateway and live Work credential, preserving stream, tools and cancellation',async()=>{
  const calls=[];let live={...session};
  const sse='data: {"choices":[{"delta":{"tool_calls":[{"id":"fixture","function":{"name":"Read","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n';
  const p=I.createPlugin({readSession:()=>live,fetchImpl:async(url,init)=>{calls.push({url,init});return new Response(sse,{headers:{'Content-Type':'text/event-stream'}});}});
  const loader=await p.auth.loader(async()=>account),signal=new AbortController().signal;
  const body=JSON.stringify({model:'k3-agent',stream:true,messages:[{role:'user',content:'fixture'}],tools:[{type:'function',function:{name:'Read'}}]});
  const init={method:'POST',body,signal,headers:{Authorization:'Bearer synthetic-code-key','x-api-key':'synthetic-other-key',cookie:'synthetic-cookie'}};
  expect(await (await loader.fetch(I.BASE+'/chat/completions',init)).text()).toBe(sse);
  expect(calls[0].url).toBe(I.BASE+'/chat/completions');
  expect(calls[0].init.headers.get('authorization')).toBe('Bearer '+session.workToken);
  expect(calls[0].init.headers.get('x-api-key')).toBeNull();expect(calls[0].init.headers.get('cookie')).toBeNull();
  expect(calls[0].init.headers.get('user-agent')).toBe('kimi-code-cli/0.36.0');
  expect(calls[0].init.body).toBe(body);expect(calls[0].init.signal).toBe(signal);expect(calls[0].init.redirect).toBe('error');
  live={...live,workToken:'synthetic-rotated-work-token'};await loader.fetch(I.BASE+'/chat/completions',init);
  expect(calls[1].init.headers.get('authorization')).toBe('Bearer synthetic-rotated-work-token');
});

test('refuses foreign URLs and changed desktop accounts before sending credentials',async()=>{
  let calls=0,live={...session};const p=I.createPlugin({readSession:()=>live,fetchImpl:async()=>{calls++;return json({});}});
  const loader=await p.auth.loader(async()=>account);
  await expect(loader.fetch('https://example.invalid/chat/completions',{method:'POST'})).rejects.toThrow();
  live={...session,uid:'different-fixture-account'};
  await expect(loader.fetch(I.BASE+'/chat/completions',{method:'POST'})).rejects.toMatchObject({signIn:'expired'});
  expect(calls).toBe(0);
});

test('models come from Work; usage reports only the shared membership allowance',async()=>{
  const calls=[];const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    calls.push({url,init});return url.endsWith('/models')?json(modelPayload):json({subscriptionBalance:{amountUsedRatio:0.42,expireTime:'2030-01-01T00:00:00Z'},ratelimitCode5h:{ratio:1},ratelimitCode7d:{ratio:1}});
  }});
  const models=await p.provider.models({models:{}},{auth:account});
  expect(Object.keys(models)).toEqual(['k3-agent']);expect(models['k3-agent'].limit.context).toBe(262144);
  expect(models['k3-agent'].capabilities.input.image).toBe(true);
  const usage=await p.auth.usage(async()=>account);expect(usage.windows).toHaveLength(1);expect(usage.windows[0].used).toBe(42);
  expect(usage.windows[0]).not.toHaveProperty('resetsAt');
  expect(usage.windows[0].name).toBe('本月');
  expect(calls.find(x=>x.url.endsWith('GetSubscriptionStats')).init.headers.Authorization).toBe('Bearer '+session.webToken);
  expect(calls.every(x=>!x.url.includes('api.kimi.com'))).toBe(true);
});

test('an upstream usage refusal does not incorrectly invalidate the desktop sign-in',async()=>{
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async()=>new Response('{}',{status:403})});
  const u=await p.auth.usage(async()=>account);
  expect(u.signIn).toBe('kept');expect(u.windows).toEqual([]);expect(u.error).toContain('403');
});

// www.kimi.com's literal answer to a web token it no longer takes (10-25,
// curl, signed out and with a stale token alike).
const sessionExpired={"code":"unauthenticated","details":[{"type":"common.error.v1.ErrorDetail","value":"CGQSLgoFZW4tVVMSJVNlc3Npb24gZXhwaXJlZC4gUGxlYXNlIGxvZyBpbiBhZ2Fpbi4","debug":{"reason":"REASON_INVALID_AUTH_TOKEN","localizedMessage":{"locale":"en-US","message":"Session expired. Please log in again."}}}]};

test('a stale web sign-in is said on the card and keeps the Work sign-in',async()=>{
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async()=>Response.json(sessionExpired,{status:401})});
  const u=await p.auth.usage(async()=>({source:account.source,uid:account.uid}));
  expect(u.windows).toEqual([]);expect(u.signIn).toBe('kept');
  expect(u.error).toContain('Kimi 网页登录已过期');
  // magpie's signInGone would mark the account signed out on these words
  expect(u.error).not.toMatch(/sign-in has (expired|lapsed)|sign in again/i);
  expect(u.error).not.toContain(session.webToken);
});

test('a balance with nothing used, its zero left out, reads 0%; no balance is said',async()=>{
  let reply={subscriptionBalance:{expireTime:'2030-01-01T00:00:00Z'}};
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async()=>Response.json(reply)});
  expect((await p.auth.usage(async()=>account)).windows).toEqual([{name:'本月',used:0}]);
  reply={subscription_balance:{amount_used_ratio:0.5}};
  expect((await p.auth.usage(async()=>account)).windows).toEqual([{name:'本月',used:50}]);
  reply={overdrawn:false};
  const u=await p.auth.usage(async()=>account);
  expect(u.windows).toEqual([]);expect(u.error).toContain('subscriptionBalance');
});

test('the real redacted catalog and additional advertised reasoning levels are preserved',()=>{
  const payload=JSON.parse(fs.readFileSync(new URL('./fixtures/work-models.redacted.json',import.meta.url),'utf8'));
  const rows=I.modelRows(payload);
  for(const m of payload.data) {
    expect(Object.keys(rows[m.id].variants)).toEqual(m.reasoningEffortOptions.map(x=>x.effort.replace('REASONING_EFFORT_','').toLowerCase()));
  }
  const additional={...payload.data[0],reasoningEffortOptions:[
    {effort:'REASONING_EFFORT_STANDARD'},{effort:'REASONING_EFFORT_ULTRA'},
  ]};
  expect(I.modelRows({data:[additional]})[additional.id].variants).toEqual({
    standard:{reasoningEffort:'standard'},ultra:{reasoningEffort:'ultra'},
  });
});

test('Request inputs preserve body, safe headers and cancellation while replacing desktop credentials',async()=>{
  const calls=[];
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    calls.push({url,init,body:await new Response(init.body).text()});return json({choices:[]});
  }});
  const loader=await p.auth.loader(async()=>account),abort=new AbortController();
  const body=JSON.stringify({model:'k3-agent',messages:[{role:'user',content:'synthetic Request'}],stream:true});
  const request=new Request(I.BASE+'/chat/completions',{method:'POST',body,signal:abort.signal,
    headers:{Authorization:'Bearer synthetic-wrong-key',Cookie:'synthetic-cookie','X-Request-Tag':'synthetic-tag'}});
  await loader.fetch(request);
  expect(calls[0].url).toBe(I.BASE+'/chat/completions');
  expect(calls[0].body).toBe(body);
  expect(calls[0].init.headers.get('authorization')).toBe('Bearer '+session.workToken);
  expect(calls[0].init.headers.get('cookie')).toBeNull();
  expect(calls[0].init.headers.get('x-request-tag')).toBe('synthetic-tag');
  abort.abort();expect(calls[0].init.signal.aborted).toBe(true);
  await expect(loader.fetch(new Request('https://example.invalid/chat/completions',{method:'POST',body:'{}'}))).rejects.toThrow();
  await expect(loader.fetch(new Request(I.BASE+'/chat/completions',{method:'GET'}))).rejects.toThrow();
  expect(calls).toHaveLength(1);
});

test('one model with effort levels in an unseen shape does not cost the account its catalog',()=>{
  const payload=JSON.parse(fs.readFileSync(new URL('./fixtures/work-models.redacted.json',import.meta.url),'utf8'));
  const odd=[
    {...payload.data[0],id:'synthetic-no-effort',reasoningEffortOptions:[{displayName:'Max'},null,{effort:'REASONING_EFFORT_MAX'}]},
    {...payload.data[0],id:'synthetic-object-efforts',reasoningEffortOptions:{low:true}},
    null,'k3-agent',
  ];
  const rows=I.modelRows({data:[...payload.data,...odd]});
  expect(Object.keys(rows)).toEqual(['k3-agent','k2d8-preview','synthetic-no-effort','synthetic-object-efforts']);
  expect(rows['synthetic-no-effort'].variants).toEqual({max:{reasoningEffort:'max'}});
  expect(rows['synthetic-object-efforts'].variants).toEqual({});
  expect(Object.keys(rows['k2d8-preview'].variants)).toEqual(['low','high','max']);
});

test('before the account list is read, both models Work has listed are offered',async()=>{
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async()=>{throw Error('no network in tests');}});
  const cfg={};await p.config(cfg);
  expect(Object.keys(cfg.provider['kimi-work'].models)).toEqual(['k3-agent','k2d8-preview']);
  const payload=JSON.parse(fs.readFileSync(new URL('./fixtures/work-models.redacted.json',import.meta.url),'utf8'));
  expect(Object.keys(cfg.provider['kimi-work'].models)).toEqual(payload.data.map(m=>m.id));
});

const workConfig=JSON.parse(fs.readFileSync(new URL('./fixtures/work-config.shape.json',import.meta.url),'utf8'));
const snake=x=>Array.isArray(x)?x.map(snake):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k.replace(/[A-Z]/g,c=>'_'+c.toLowerCase()),snake(v)])):x;

test('the desktop menu\'s models are listed: a tier model /models leaves out shows under its own id',async()=>{
  const calls=[];const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    calls.push({url,init});return url===I.CONFIG?json(workConfig):json(modelPayload);}});
  const models=await p.provider.models({models:{}},{auth:account});
  expect(Object.keys(models)).toEqual(['k3-agent','k3d1-pro','k2d8-preview','k3d1-pro-fast']);
  expect(models['k3d1-pro']).toMatchObject({id:'k3d1-pro',name:'Kimi K3.1 Pro',api:{id:'k3d1-pro',url:I.BASE},limit:{context:262144}});
  expect(models['k3d1-pro'].capabilities).toMatchObject({reasoning:true,attachment:true});
  // supportEfforts' "off" is the desktop's REASONING_EFFORT_NONE.
  expect(Object.keys(models['k3d1-pro'].variants)).toEqual(['none','high','max']);
  expect(models['k2d8-preview'].name).toBe('K2.8 Preview');
  // An id both list keeps /models' row under the menu's name.
  expect(models['k3-agent']).toMatchObject({name:'K3',variants:{high:{reasoningEffort:'high'}}});
  const c=calls.find(x=>x.url===I.CONFIG);
  expect(c.init).toMatchObject({method:'POST',body:'{}'});
  expect(c.init.headers).toMatchObject({Authorization:'Bearer '+session.webToken,'Connect-Protocol-Version':'1','Content-Type':'application/json'});
  expect(calls.find(x=>x.url===I.BASE+'/models').init.headers.Authorization).toBe('Bearer '+session.workToken);
});

test('the menu is read in the proto\'s own field names too',()=>{
  expect(Object.keys(I.workConfigRows(snake(workConfig)))).toEqual(['k3-agent','k3d1-pro','k2d8-preview','k3d1-pro-fast']);
  expect(I.workConfigRows(snake(workConfig))['k3d1-pro'].name).toBe('Kimi K3.1 Pro');
});

test('either list failing leaves the other; both failing throws so the last good list stays',async()=>{
  const run=f=>I.createPlugin({readSession:()=>session,fetchImpl:f}).provider.models({models:{}},{auth:account});
  expect(Object.keys(await run(async url=>url===I.CONFIG?new Response('{}',{status:500}):json(modelPayload)))).toEqual(['k3-agent']);
  expect(Object.keys(await run(async url=>url===I.CONFIG?json(workConfig):new Response('{}',{status:502})))).toEqual(['k3-agent','k3d1-pro','k2d8-preview','k3d1-pro-fast']);
  await expect(run(async()=>new Response('{}',{status:502}))).rejects.toThrow();
  await expect(run(async url=>url===I.CONFIG?json({models:[]}):new Response('{}',{status:502}))).rejects.toThrow();
});

// DescribeKimiWorkConfig's literal replies, captured 2026-10-24 from
// www.kimi.com without a sign-in: the desktop's menu (x-msh-platform: mac;
// "windows" answers the same) and the web's (x-msh-platform: web, or none).
// Only the desktop's has K3.1 Pro, k3d1-agent (泠夜Soul's 99 plan, Discord).
const fixture=name=>JSON.parse(fs.readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8'));
const deskMenu=fixture('work-config.mac.json'),webMenu=fixture('work-config.web.json');
test('the menu is asked as the desktop asks it, so K3.1 Pro (k3d1-agent) is listed',async()=>{
  for(const [platform,said] of [['darwin','mac'],['win32','windows']]) {
    const seen=[];
    // Answers as www.kimi.com does: the desktop's menu only for its platforms.
    const p=I.createPlugin({platform,readSession:()=>session,fetchImpl:async(url,init)=>{
      if(url!==I.CONFIG)return json(modelPayload);
      const h=init.headers['x-msh-platform'];seen.push(init.headers);
      return json(h==='mac'||h==='windows'?deskMenu:webMenu);}});
    const models=await p.provider.models({models:{}},{auth:account});
    expect(Object.keys(models)).toEqual(['k3d1-agent','k2d8-preview','k3-agent']);
    expect(models['k3d1-agent']).toMatchObject({id:'k3d1-agent',name:'K3.1 Pro',api:{id:'k3d1-agent',url:I.BASE},
      limit:{context:262144,output:32768},capabilities:{reasoning:true,attachment:true}});
    expect(Object.keys(models['k3d1-agent'].variants)).toEqual(['low','high','max']);
    expect(seen[0]).toMatchObject({'x-msh-platform':said,'x-msh-version':'3.2.20',Authorization:'Bearer '+session.webToken});
  }
});

test('the platform is the desktop\'s on macOS and Windows, and agent-gw gets none of the web headers',()=>{
  expect(I.webHeaders('darwin')['x-msh-platform']).toBe('mac');
  expect(I.webHeaders('win32')['x-msh-platform']).toBe('windows');
  expect(I.webHeaders('linux')['x-msh-platform']).toBe('web');
  expect(I.workHeaders('d')).not.toHaveProperty('x-msh-version');
  expect(I.workHeaders('d')['X-Msh-Platform']).toBe('kimi-code-cli');
  // The web menu, as a reply without the platform is, has no K3.1 Pro.
  expect(Object.keys(I.workConfigRows(webMenu))).toEqual(['k3-agent','k3-agent-swarm','k2d8-preview']);
});

// www.kimi.com's literal answer to a web sign-in it no longer takes (seen
// 2026-10-24 with a token it can't verify): 401, Connect "unauthenticated".
const staleToken={code:'unauthenticated',message:'invalid user token: token signature is invalid: signature is invalid',
  details:[{type:'common.error.v1.ErrorDetail',value:'CGQSLgoFZW4tVVMSJVNlc3Npb24gZXhwaXJlZC4gUGxlYXNlIGxvZyBpbiBhZ2Fpbi4',debug:{reason:'REASON_INVALID_AUTH_TOKEN'}}]};
test('a menu the web sign-in can\'t get is asked again without it, so K3.1 Pro is still listed, and the failure is logged',async()=>{
  const seen=[],logged=[];const warn=console.warn;console.warn=(...x)=>logged.push(x.join(' '));
  try {
    for(const reply of [()=>Response.json(staleToken,{status:401}),()=>new Response('',{status:503}),()=>json({models:[]})]) {
      seen.length=0;logged.length=0;
      // Answers as www.kimi.com does: the sign-in refused, the menu given
      // to the desktop without one.
      const p=I.createPlugin({platform:'darwin',readSession:()=>session,fetchImpl:async(url,init)=>{
        if(url!==I.CONFIG)return json(modelPayload);
        seen.push(init.headers);
        return init.headers.Authorization?reply():json(deskMenu);}});
      const models=await p.provider.models({models:{}},{auth:account});
      expect(Object.keys(models)).toEqual(['k3d1-agent','k2d8-preview','k3-agent']);
      expect(models['k3d1-agent'].name).toBe('K3.1 Pro');
      expect(seen.map(h=>h.Authorization)).toEqual(['Bearer '+session.webToken,undefined]);
      expect(seen[1]).toMatchObject({'x-msh-platform':'mac','x-msh-version':'3.2.20'});
      expect(logged.join('\n')).toContain('DescribeKimiWorkConfig');
      expect(logged.join('\n')).not.toContain(session.webToken);
    }
    // A sign-in it takes is asked once, and nothing is logged.
    seen.length=0;logged.length=0;
    await I.createPlugin({platform:'darwin',readSession:()=>session,fetchImpl:async(url,init)=>{
      if(url!==I.CONFIG)return json(modelPayload);seen.push(init.headers);return json(deskMenu);}}).provider.models({models:{}},{auth:account});
    expect(seen.length).toBe(1);expect(logged).toEqual([]);
  } finally {console.warn=warn;}
});

const speedMenu={models:[
  {requestParams:{modelId:'k3d1-agent'},speedOptions:[{speedValue:'standard',available:true},{speedValue:'fast',available:true,minMembershipLevel:'LEVEL_INTERMEDIATE'}]},
  {requestParams:{modelId:'k3-agent'}},
  {requestParams:{modelId:'k2d8-preview'},speedOptions:[{speedValue:'standard',available:true},{speedValue:'fast',available:false}]},
  {requestParams:{modelId:'k9-agent'},speedOptions:[{speedValue:'fast',minMembershipLevel:'LEVEL_INTERMEDIATE'}]},
  {requestParams:{modelId:'k8-agent'},speedOptions:[{speedValue:'fast',available:true}]},
  {requestParams:{modelId:'k8-agent-fast'}},
  {requestParams:{modelId:'k7-agent-fast'},speedOptions:[{speedValue:'fast',available:true}]},
]};

test('only a fast speed the menu says is available is offered, as a tier and a row of its own',async()=>{
  const rows=I.workConfigRows(speedMenu);
  expect(rows['k3d1-agent'].serviceTiers).toEqual(['priority']);
  expect(rows['k3d1-agent'].fast).toBeUndefined();
  expect(rows['k3d1-agent-fast']).toMatchObject({id:'k3d1-agent-fast',name:'k3d1-agent Fast',api:{id:'k3d1-agent-fast'},fastOf:'k3d1-agent'});
  expect(rows['k3d1-agent-fast'].serviceTiers).toBeUndefined();
  // None said, as the menu without a sign-in; said no; no fast at all.
  for(const id of ['k9-agent','k2d8-preview','k3-agent']) {
    expect(rows[id].serviceTiers).toBeUndefined();
    expect(rows[id+'-fast']).toBeUndefined();
  }
  // A model Kimi itself calls <id>-fast keeps its row.
  expect(rows['k8-agent-fast'].fastOf).toBeUndefined();
  expect(Object.fromEntries(I.fastIds(rows))).toEqual({'k3d1-agent':'k3d1-agent','k3d1-agent-fast':'k3d1-agent','k8-agent':'k8-agent',
    'k7-agent-fast':'k7-agent-fast','k7-agent-fast-fast':'k7-agent-fast'});
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async url=>String(url).includes('DescribeKimiWorkConfig')?json(speedMenu)
    :json({data:[{id:'k3d1-agent',display_name:'K3.1',context_length:262144}]})});
  const models=await p.provider.models({},{auth:account});
  expect(models['k3d1-agent'].serviceTiers).toEqual(['priority']);
});

test('the menu is asked with the sign-in magpie renews, not the desktop\'s own',async()=>{
  const seen=[];
  const p=I.createPlugin({readSession:()=>({...session,webToken:'expired-desktop-token'}),fetchImpl:async(url,init)=>{
    if(String(url).includes('DescribeKimiWorkConfig')){seen.push(init.headers.Authorization);return json(speedMenu);}
    return json(modelPayload);}});
  await p.provider.models({},{auth:account});
  expect(seen).toEqual(['Bearer '+account.access]);
});

test('the header goes only with a model the account has fast on; any other request is unchanged',async()=>{
  const calls=[];let menus=0;
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    if(String(url).includes('DescribeKimiWorkConfig')){menus++;return json(speedMenu);}
    calls.push(init);return json({});}});
  const loader=await p.auth.loader(async()=>account);
  const send=async body=>{await loader.fetch(I.BASE+'/chat/completions',{method:'POST',body});const c=calls.at(-1);return {body:c.body,speed:c.headers.get('X-Kimi-Model-Speed')};};
  // No model list read yet, as after a restart: the menu is read for it, once.
  for(const tier of ['priority','fast'])
    expect(await send(JSON.stringify({model:'k3d1-agent',service_tier:tier}))).toEqual({body:'{"model":"k3d1-agent"}',speed:'fast'});
  expect(await send('{"model":"k3d1-agent-fast"}')).toEqual({body:'{"model":"k3d1-agent"}',speed:'fast'});
  expect(menus).toBe(1);
  // A model of Kimi's own that ends in -fast keeps its name.
  expect(await send('{"model":"k7-agent-fast","service_tier":"priority"}')).toEqual({body:'{"model":"k7-agent-fast"}',speed:'fast'});
  for(const body of ['{"model":"k3d1-agent","service_tier":"default"}','{"model":"k3d1-agent"}','{"note":"service_tier"}',
    '{"model":"k3-agent","service_tier":"priority"}','{"model":"k9-agent","service_tier":"priority"}','{"model":"k2d8-preview-fast"}',
    '{"model":"k8-agent-fast"}','{"model":"k7-agent-fast"}','{"model":"someone-elses-fast"}'])
    expect(await send(body)).toEqual({body,speed:null});
});

test('a menu that can\'t be read leaves fast off and the request as it is',async()=>{
  const calls=[];
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    if(String(url).includes('DescribeKimiWorkConfig'))return new Response('{}',{status:500});
    calls.push(init);return json({});}});
  const loader=await p.auth.loader(async()=>account);
  const body='{"model":"k3d1-agent","service_tier":"priority"}';
  await loader.fetch(I.BASE+'/chat/completions',{method:'POST',body});
  expect(calls[0].body).toBe(body);
  expect(calls[0].headers.get('X-Kimi-Model-Speed')).toBeNull();
});

// #698: /coding/v1/models' row as zfsdream96 captured it on an Allegro
// account (2026-12-08), and the signed-in menu's requestParams of the same
// shape. Only an XL option said available is offered, as its own row.
const xlOptions=(available)=>[{contextLength:'CONTEXT_LENGTH_L',displayName:'Standard',available:true},
  {contextLength:'CONTEXT_LENGTH_XL',displayName:'Extra Long',description:'Up to 1M tokens; consumes more credits',
    label:'Available for Allegro/Max members and above',...(available===undefined?{}:{available}),minMembershipLevel:'LEVEL_ADVANCED'}];
const xlModels={data:[
  {id:'k3d1-agent',display_name:'K3.1',context_length:1000000,defaultContextLength:'CONTEXT_LENGTH_L',contextLengthOptions:xlOptions(true)},
  {id:'k3-agent',display_name:'K3',context_length:1000000,defaultContextLength:'CONTEXT_LENGTH_L',contextLengthOptions:xlOptions(false)},
  {id:'k2d8-preview',display_name:'K2.8',context_length:1000000,contextLengthOptions:xlOptions()},
  {id:'k1-small',display_name:'K1',context_length:262144,contextLengthOptions:xlOptions(true)},
  {id:'k5-agent',display_name:'K5',context_length:1000000,contextLengthOptions:xlOptions(true)},
  {id:'k5-agent-xl',display_name:'K5 own XL',context_length:2000000},
]};
const xlMenu={models:[
  {requestParams:{modelId:'k3d1-agent',contextLength:1000000,contextLengthOptions:xlOptions(true),defaultContextLength:'CONTEXT_LENGTH_L'},
    display:{displayName:'K3.1 Pro'},daimonModelConfig:{maxContextSize:1000000},
    speedOptions:[{speedValue:'standard',available:true},{speedValue:'fast',available:true}]},
  {requestParams:{modelId:'k6-agent',contextLengthOptions:xlOptions(true)},daimonModelConfig:{maxContextSize:500000}},
  {requestParams:{modelId:'k3-agent',contextLength:1000000,contextLengthOptions:xlOptions()},daimonModelConfig:{maxContextSize:1000000}},
]};

test('an XL context the list says is available is offered as a row of its own at the window the list names',()=>{
  const rows=I.modelRows(xlModels);
  expect(rows['k3d1-agent'].limit.context).toBe(262144);
  expect(rows['k3d1-agent-xl']).toMatchObject({id:'k3d1-agent-xl',name:'K3.1 XL',api:{id:'k3d1-agent-xl',url:I.BASE},
    limit:{context:1000000,output:32768},xlOf:'k3d1-agent',xlContext:1000000});
  // Said no, said nothing (as without a sign-in), or no longer than Standard.
  for(const id of ['k3-agent','k2d8-preview','k1-small'])expect(rows[id+'-xl']).toBeUndefined();
  // A model Kimi itself calls <id>-xl keeps its own row.
  expect(rows['k5-agent-xl']).toMatchObject({name:'K5 own XL',limit:{context:262144}});
  expect(rows['k5-agent-xl'].xlOf).toBeUndefined();
  expect(Object.fromEntries(I.xlIds(rows))).toEqual({'k3d1-agent-xl':{id:'k3d1-agent',context:1000000}});
  // The menu: requestParams' window, else the daimon's; the Fast switch kept,
  // and no -fast-xl.
  const menu=I.workConfigRows(xlMenu);
  expect(menu['k3d1-agent-xl']).toMatchObject({name:'K3.1 Pro XL',limit:{context:1000000},serviceTiers:['priority'],xlOf:'k3d1-agent'});
  expect(menu['k6-agent-xl']).toMatchObject({limit:{context:500000},xlContext:500000});
  expect(menu['k3-agent-xl']).toBeUndefined();
  expect(menu['k3d1-agent-fast-xl']).toBeUndefined();
  expect(Object.fromEntries(I.fastIds(menu))).toEqual({'k3d1-agent':'k3d1-agent','k3d1-agent-fast':'k3d1-agent'});
  // The signed-out menu fixtures leave available out: no XL anywhere.
  for(const m of [deskMenu,webMenu,workConfig])expect(Object.keys(I.workConfigRows(m)).filter(id=>id.endsWith('-xl'))).toEqual([]);
});

test('the XL row goes to Kimi as its model with the window in the header; every other request has no header',async()=>{
  const calls=[];let lists=0;
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    if(String(url).includes('DescribeKimiWorkConfig')){lists++;return json(xlMenu);}
    if(String(url).endsWith('/models'))return json(xlModels);
    calls.push(init);return json({});}});
  const loader=await p.auth.loader(async()=>account);
  const send=async body=>{await loader.fetch(I.BASE+'/chat/completions',{method:'POST',body});const c=calls.at(-1);
    return {body:c.body,context:c.headers.get('X-Kimi-Context-Length'),speed:c.headers.get('X-Kimi-Model-Speed')};};
  // Before any list is read, as after a restart: both are read for it, once.
  expect(await send('{"model":"k3d1-agent-xl","stream":true}')).toEqual({body:'{"model":"k3d1-agent","stream":true}',context:'1000000',speed:null});
  expect(await send('{"model":"k6-agent-xl"}')).toEqual({body:'{"model":"k6-agent"}',context:'500000',speed:null});
  expect(lists).toBe(1);
  // XL and Fast together.
  expect(await send('{"model":"k3d1-agent-xl","service_tier":"priority"}')).toEqual({body:'{"model":"k3d1-agent"}',context:'1000000',speed:'fast'});
  for(const body of ['{"model":"k3d1-agent"}','{"model":"k3-agent-xl"}','{"model":"k5-agent-xl"}','{"model":"someone-elses-xl"}','{"note":"-xl"}','not json -xl"'])
    expect(await send(body)).toEqual({body,context:null,speed:null});
});

test('lists that can\'t be read leave XL off and the request as it is',async()=>{
  const calls=[];
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async(url,init)=>{
    if(String(url).includes('DescribeKimiWorkConfig')||String(url).endsWith('/models'))return new Response('{}',{status:500});
    calls.push(init);return json({});}});
  const loader=await p.auth.loader(async()=>account);
  await loader.fetch(I.BASE+'/chat/completions',{method:'POST',body:'{"model":"k3d1-agent-xl"}'});
  expect(calls[0].body).toBe('{"model":"k3d1-agent-xl"}');
  expect(calls[0].headers.get('X-Kimi-Context-Length')).toBeNull();
});

test('the account\'s model list has the XL rows from both lists, under the menu\'s name',async()=>{
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async url=>String(url).includes('DescribeKimiWorkConfig')?json(xlMenu):json(xlModels)});
  const models=await p.provider.models({},{auth:account});
  expect(models['k3d1-agent-xl']).toMatchObject({name:'K3.1 Pro XL',limit:{context:1000000},serviceTiers:['priority']});
  expect(models['k6-agent-xl'].limit.context).toBe(500000);
  expect(models['k3d1-agent'].limit.context).toBe(262144);
  expect(Object.keys(models).filter(id=>id.endsWith('-xl')).sort()).toEqual(['k3d1-agent-xl','k5-agent-xl','k6-agent-xl']);
});
