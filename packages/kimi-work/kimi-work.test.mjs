import {test, expect} from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {_internal as I} from './index.mjs';
import {fieldsOf} from './opencode2.mjs';

const session = {uid: 'synthetic-account', workToken: 'synthetic-work-token', webToken: 'synthetic-web-token', webRefresh:'synthetic-refresh-token'};
const auth = {source: 'kimi-work-desktop', uid: session.uid,access:session.webToken,refresh:session.webRefresh,expires:0};
const models = {data: [{id: 'k3-agent', display_name: 'K3', context_length: 1000000,
  supports_image_in: true, supports_reasoning: true, reasoningEffortOptions: [{effort: 'REASONING_EFFORT_LOW'}, {effort: 'REASONING_EFFORT_MAX'}]}]};

test('sign-in imports web renewal credentials and dynamic models/usage retain Work accounting', async () => {
  const calls = [];
  const p = I.createPlugin({readSession: () => session, fetchImpl: async (url, init) => {
    calls.push({url, init});
    return Response.json(url.endsWith('/models') ? models : {subscriptionBalance: {amountUsedRatio: 0.42}, ratelimitCode5h: {ratio: 1}});
  }});
  const result = await (await p.auth.methods[0].authorize()).callback();
  expect(result).toMatchObject({type: 'success', source: auth.source, uid: auth.uid});
  expect(JSON.stringify(result)).not.toContain(session.workToken);
  expect(result).toMatchObject({access:session.webToken,refresh:session.webRefresh});
  const catalog = await p.provider.models({models: {}}, {auth});
  expect(catalog['k3-agent'].limit.context).toBe(262144);
  expect(Object.keys(catalog['k3-agent'].variants)).toEqual(['low', 'max']);
  expect((await p.auth.usage(async () => auth)).windows).toEqual([{name: '本月', used: 42}]);
  expect(calls.at(-1).init.headers.Authorization).toBe('Bearer ' + session.webToken);
});

test('requests preserve prompts, tools, streaming and cancellation while rotating only Work credentials', async () => {
  let live = {...session}; const calls = [];
  const p = I.createPlugin({readSession: () => live, fetchImpl: async (url, init) => {
    calls.push({url, init}); return new Response('data: [DONE]\n\n', {headers: {'Content-Type': 'text/event-stream'}});
  }});
  const loader = await p.auth.loader(async () => auth);
  const body = JSON.stringify({model: 'k3-agent', messages: [{role: 'system', content: 'synthetic shared instruction'}],
    tools: [{type: 'function', function: {name: 'Read', parameters: {type: 'object'}}}], stream: true});
  const signal = new AbortController().signal;
  const request = new Request(I.BASE + '/chat/completions', {method: 'POST', body, signal,
    headers: {Authorization: 'Bearer synthetic-code-token', Cookie: 'synthetic-cookie'}});
  expect(await (await loader.fetch(request)).text()).toBe('data: [DONE]\n\n');
  expect(await new Response(calls[0].init.body).text()).toBe(body);
  expect(calls[0].init.headers.get('authorization')).toBe('Bearer ' + session.workToken);
  expect(calls[0].init.headers.get('cookie')).toBeNull();
  expect(calls[0].init.signal.aborted).toBe(false);
  live.workToken = 'synthetic-rotated';
  await loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body, signal});
  expect(calls[1].init.headers.get('authorization')).toBe('Bearer synthetic-rotated');
  live.uid = 'different-account';
  await expect(loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body})).rejects.toMatchObject({signIn: 'expired'});
  expect(calls).toHaveLength(2);
});

test('a rejected desktop token requires reconnecting the provider', async () => {
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => new Response('{}', {status: 401})});
  const loader = await p.auth.loader(async () => auth);
  await expect(loader.fetch(I.BASE + '/chat/completions', {method: 'POST'}))
    .rejects.toMatchObject({signIn: 'expired', code: 'kimi_work_login_expired'});
});

for (const {name, status, body, type} of [
  {name: 'concurrency 429 retains rate-limit wording without adding quota wording', status: 429,
    body: JSON.stringify({error: {type: 'rate_limit_error', code: 'concurrency_limit', message: 'Too many requests'}}), type: 'application/json'},
  {name: 'quota 429 retains the upstream allowance and reset details', status: 429,
    body: JSON.stringify({error: {type: 'quota_exceeded', message: 'Plan quota exhausted', resetsAt: '2030-01-01T00:00:00Z'}}), type: 'application/json'},
  {name: '5xx retains even a non-JSON upstream failure', status: 502, body: 'Bad gateway: upstream unavailable', type: 'text/plain'},
]) test(name, async () => {
  const upstream = new Response(body, {status, statusText: 'Upstream failure', headers: {'Retry-After': '30', 'Content-Type': type}});
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => upstream});
  const loader = await p.auth.loader(async () => auth);
  const response = await loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body: '{}'});
  expect(response).toBe(upstream);
  expect(response.status).toBe(status);
  expect(response.headers.get('retry-after')).toBe('30');
  expect(response.headers.get('content-type')).toBe(type);
  expect(await response.text()).toBe(body);
});

test('network failures keep diagnostic causes and ordinary fetch messages', async () => {
  for (const error of [Error('fetch failed', {cause: {code: 'ENOTFOUND'}}), Error('proxy connection refused')]) {
    const p = I.createPlugin({readSession: () => session, fetchImpl: async () => {throw error;}});
    const loader = await p.auth.loader(async () => auth);
    await expect(loader.fetch(I.BASE + '/chat/completions', {method: 'POST'})).rejects.toMatchObject({
      code: 'kimi_work_connection_failed', cause: error,
      message: 'Kimi Work 连接失败：' + (error.cause?.code || error.message),
    });
  }
});

test('cancellation keeps the original abort error', async () => {
  const controller = new AbortController(), error = new DOMException('Cancelled', 'AbortError');
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => {controller.abort(); throw error;}});
  const loader = await p.auth.loader(async () => auth);
  await expect(loader.fetch(I.BASE + '/chat/completions', {method: 'POST', signal: controller.signal})).rejects.toBe(error);
});

test('desktop import is read-only and never substitutes a Code endpoint', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-provider-fixture-'));
  const file = path.join(dir, 'config.json');
  const doc = {credentials: {kimiCode: {apiKey: session.workToken, baseUrl: I.BASE},
    kimiWeb: {accessToken: session.webToken, userId: 'synthetic-user'}}};
  try {
    fs.writeFileSync(file, JSON.stringify(doc)); const before = fs.readFileSync(file);
    expect(I.readDesktop(file).workToken).toBe(session.workToken);
    expect(fs.readFileSync(file)).toEqual(before);
    doc.credentials.kimiCode.baseUrl = 'https://api.kimi.com/coding/v1'; fs.writeFileSync(file, JSON.stringify(doc));
    expect(() => I.readDesktop(file)).toThrow();
  } finally {fs.rmSync(dir, {recursive: true, force: true});}
});

test('the Work token goes only to the official Work chat endpoint', async () => {
  let called = 0;
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => {called++; return new Response('{}');}});
  const loader = await p.auth.loader(async () => auth);
  for (const url of ['https://example.invalid/coding/v1/chat/completions', I.BASE + '/models',
    I.BASE + '/chat/completions?x=1', 'https://user:pw@agent-gw.kimi.com/coding/v1/chat/completions']) {
    await expect(loader.fetch(url, {method: 'POST', body: '{}'})).rejects.toThrow('仅接受官方');
  }
  await expect(loader.fetch(I.BASE + '/chat/completions', {method: 'GET'})).rejects.toThrow('仅接受官方');
  expect(called).toBe(0);
});

// #465 (kongbai01203): Kimi answered a spent account with a 403, which magpie
// took for a key fault and kept routing to. The words are the reporter's own
// (usage.jsonl and `magpie provider test kimi-work`); the issue doesn't show
// the JSON around them, so both an OpenAI-style and a Connect-style body are
// tried.
for (const body of [
  JSON.stringify({error: {message: "You've reached your usage limit for this billing cycle.", type: 'permission_denied_error'}}),
  JSON.stringify({code: 'resource_exhausted', message: 'insufficient balance'}),
  JSON.stringify({error: {code: 'resource_exhausted', message: 'insufficient balance'}}),
]) test('a spent allowance\'s 403 goes out as a 429 with Kimi\'s words: ' + body, async () => {
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => new Response(body,
    {status: 403, headers: {'Content-Type': 'application/json', 'Retry-After': '3600'}})});
  const loader = await p.auth.loader(async () => auth);
  const response = await loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body: '{}'});
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('3600');
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(await response.text()).toBe(body);
});

test('a 403 that is not about the allowance stays a 403', async () => {
  const body = JSON.stringify({error: {message: 'Access denied for this model', type: 'permission_denied_error'}});
  const p = I.createPlugin({readSession: () => session, fetchImpl: async () => new Response(body, {status: 403})});
  const loader = await p.auth.loader(async () => auth);
  const response = await loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body: '{}'});
  expect(response.status).toBe(403);
  expect(await response.text()).toBe(body);
});

// A second account is added from #440's key store without switching the
// desktop to it: with one other user there is nothing to ask, and its chat
// goes out with its own Work key. The store is read on the sign-in, and
// when OpenCode 2.x loads the plugin for its form.
test('a second account is added from the key store and chats with its own Work key', async () => {
  const store = {...session, keys: {otheruid123456: 'synthetic-other-work-token'}};
  const calls = [];
  let reads = 0;
  const p = I.createPlugin({readSession: () => {reads++; return store;}, fetchImpl: async (url, init) => {
    calls.push({url, init});
    return Response.json(models);
  }});
  expect(reads).toBe(0);
  const method = p.auth.methods[1];
  expect(method.label).toBe('添加本机另一个 Kimi Work 账号');
  expect(method.prompts).toHaveLength(1);
  expect(await method.ask({})).toBeNull();
  expect(reads).toBe(1);
  const result = await (await method.authorize()).callback();
  expect(result).toMatchObject({type: 'success', source: 'kimi-work-desktop', uid: 'otheruid123456', access: '', refresh: '', expires: 0});
  expect(result.accountId).toBe('Kimi Work · otheru');
  expect(JSON.stringify(result)).not.toContain('synthetic-other-work-token');
  expect(calls[0].init.headers.Authorization).toBe('Bearer synthetic-other-work-token');
  const loader = await p.auth.loader(async () => ({source: 'kimi-work-desktop', uid: 'otheruid123456'}));
  await loader.fetch(I.BASE + '/chat/completions', {method: 'POST', body: '{}'});
  expect(calls.at(-1).init.headers.get('authorization')).toBe('Bearer synthetic-other-work-token');
});

test('several other users are asked for; the host passes the selected account to authorize', async () => {
  const store = {...session, keys: {u1: 'k1', u2: 'k2'}};
  const p = I.createPlugin({readSession: () => store, fetchImpl: async () => Response.json(models)});
  const method = p.auth.methods[1];
  const hostAuthorize = inputs => method.authorize(method.prompts?.length ? inputs ?? {} : undefined);
  const q = await method.ask({});
  expect(q).toMatchObject({type: 'select', key: 'account'});
  expect(q.options.map(o => o.value)).toEqual(['u1', 'u2']);
  expect(await method.ask({account: 'u1'})).toBeNull();
  expect((await (await hostAuthorize()).callback()).type).toBe('failed');
  expect((await (await hostAuthorize({account: 'nope'})).callback()).type).toBe('failed');
  const r = await (await hostAuthorize({account: 'u2'})).callback();
  expect(r).toMatchObject({type: 'success', uid: 'u2'});
});

// OpenCode 1.x's CLI: a prompt whose condition is false is skipped, and a
// select is answered from the options it is given (providers.ts).
const openCodeV1Answers = (method, choose) => {
  const inputs = {};
  for (const prompt of method.prompts ?? []) {
    if (prompt.condition && !prompt.condition(inputs)) continue;
    inputs[prompt.key] = choose(prompt.options);
  }
  return inputs;
};

test('OpenCode 1.x asks for an account only when there are several other users', async () => {
  const one = I.createPlugin({readSession: () => ({...session, keys: {u1: 'k1'}}), fetchImpl: async () => Response.json(models)});
  const m1 = one.auth.methods[1];
  const inputs1 = openCodeV1Answers(m1, () => { throw Error('asked with one other user'); });
  expect((await (await m1.authorize(inputs1)).callback()).type).toBe('success');
  const two = I.createPlugin({readSession: () => ({...session, keys: {u1: 'k1', u2: 'k2'}}), fetchImpl: async () => Response.json(models)});
  const m2 = two.auth.methods[1];
  const inputs2 = openCodeV1Answers(m2, options => options.find(o => o.value === 'u2').value);
  expect(await (await m2.authorize(inputs2)).callback()).toMatchObject({type: 'success', uid: 'u2'});
});

test('OpenCode 2.x offers the other users as options and needs no answer with one', async () => {
  const one = I.createPlugin({readSession: () => ({...session, keys: {u1: 'k1'}}), fetchImpl: async () => Response.json(models)});
  const form1 = fieldsOf(one.auth.methods[1].prompts);
  expect(form1).toHaveLength(1);
  expect(form1[0]).toMatchObject({key: 'account', type: 'string'});
  expect(form1[0].required).toBeUndefined();
  expect(form1[0].options.map(o => o.value)).toEqual(['u1']);
  expect(await (await one.auth.methods[1].authorize({})).callback()).toMatchObject({type: 'success', uid: 'u1'});
  const two = I.createPlugin({readSession: () => ({...session, keys: {u1: 'k1', u2: 'k2'}}), fetchImpl: async () => Response.json(models)});
  const form2 = fieldsOf(two.auth.methods[1].prompts);
  expect(form2[0].options.map(o => o.value)).toEqual(['u1', 'u2']);
  expect(form2[0].required).toBeUndefined();
  expect(await (await two.auth.methods[1].authorize({account: 'u2'})).callback()).toMatchObject({type: 'success', uid: 'u2'});
});

test('the desktop\'s current user is the first method\'s, and no other users says so', async () => {
  const only = I.createPlugin({readSession: () => session, fetchImpl: async () => Response.json(models)});
  expect(await only.auth.methods[1].ask({})).toBeNull();
  expect((await only.auth.methods[1].authorize()).type).toBe('failed');
  // The desktop switched to the chosen account between the question and the
  // callback: it is the first method's now.
  let n = 0;
  const p = I.createPlugin({readSession: () => ++n === 1 ? {...session, keys: {u1: 'k1'}} : {...session, uid: 'u1', keys: {u1: 'k1'}},
    fetchImpl: async () => Response.json(models)});
  const r = await p.auth.methods[1].authorize({account: 'u1'});
  expect((await r.callback()).type).toBe('failed');
});

test('a stored key Kimi refuses asks for a desktop switch, and nothing is saved', async () => {
  const store = {...session, keys: {dead1: 'synthetic-dead-key'}};
  const p = I.createPlugin({readSession: () => store, fetchImpl: async () => new Response('{}', {status: 401})});
  const r = await (await p.auth.methods[1].authorize()).callback();
  expect(r.type).toBe('failed');
  expect(r.error).toContain('密钥已失效');
});

test('Kimi Work exposes current, cached-account and independent-profile login methods only',async()=>{
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'kimi-work-methods-'));
  const p=I.createPlugin({readSession:()=>session,fetchImpl:async()=>Response.json(models),profileRoot});
  try {
    expect(p.auth.methods.map(m=>m.label)).toEqual([
      '使用本机 Kimi Work 登录',
      '添加本机另一个 Kimi Work 账号',
      '在独立 Kimi 窗口添加账号',
    ]);
    expect(p.auth.methods.some(m=>m.label.includes('粘贴 Work 密钥'))).toBe(false);
    expect(p.auth.methods.some(m=>m.type==='api')).toBe(false);
  } finally {fs.rmSync(profileRoot,{recursive:true,force:true});}
});


function writeProfile(userDataDir,{userId='profile-user',workKey='profile-work-key',webToken='profile-web-token',webRefresh='profile-web-refresh'}={}) {
  const daimon=path.join(userDataDir,'daimon-share','daimon');
  fs.mkdirSync(daimon,{recursive:true});
  const credentials={kimiWeb:{accessToken:webToken,userId}};
  if(workKey)credentials.kimiCode={apiKey:workKey,baseUrl:I.BASE};
  if(webRefresh)credentials.kimiWeb.refreshToken=webRefresh;
  fs.writeFileSync(path.join(daimon,'config.json'),JSON.stringify({credentials}));
}

const independentLoginLabel='在独立 Kimi 窗口添加账号';

test('independent QR sign-in launches a private profile and binds its own Work credentials',async()=>{
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'kimi work ; isolated profiles-'));
  let launchArgs,profileDir,kills=0;
  const calls=[];
  try{
    const p=I.createPlugin({profileRoot,profileLoginTimeoutMs:100,profileLoginPollMs:1,
      launchKimi:args=>{launchArgs=args;profileDir=args[0].slice('--user-data-dir='.length);writeProfile(profileDir);
        return {kill:()=>{kills++;}};},
      fetchImpl:async(url,init)=>{calls.push({url,init});return Response.json(models);}});
    const method=p.auth.methods.find(m=>m.label===independentLoginLabel);
    expect(method).toBeDefined();
    if(!method)return;
    expect(method.type).toBe('oauth');
    const flow=await method.authorize(undefined,{signal:new AbortController().signal});
    expect(flow).toMatchObject({url:'',method:'auto',opened:true});
    expect(launchArgs).toEqual([`--user-data-dir=${profileDir}`]);
    expect(path.dirname(profileDir)).toBe(profileRoot);
    // a POSIX mode is no window's: NTFS reports 0o666 for a folder the plugin
    // made 0o700 (plugins#2404, the class of #1584)
    if (process.platform !== "win32") expect(fs.statSync(profileDir).mode&0o777).toBe(0o700);
    const result=await flow.callback(undefined,{signal:new AbortController().signal});
    expect(result).toMatchObject({type:'success',source:'kimi-work-profile',profileDir,
      access:'profile-web-token',refresh:'profile-web-refresh'});
    expect(result.uid).toBe(I.readProfileSession(profileDir).uid);
    expect(calls[0].url).toBe(I.BASE+'/models');
    expect(calls[0].init.headers.Authorization).toBe('Bearer profile-work-key');
    expect(kills).toBe(0);
  }finally{fs.rmSync(profileRoot,{recursive:true,force:true});}
});

test('failed Kimi launch returns an error and removes the unstarted private profile',async()=>{
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'kimi work launch failure-'));
  try{
    const p=I.createPlugin({profileRoot,launchKimi:()=>{throw Error('synthetic spawn failure');}});
    const method=p.auth.methods.find(m=>m.label===independentLoginLabel);
    expect(method).toBeDefined();
    if(!method)return;
    const result=await method.authorize(undefined,{signal:new AbortController().signal});
    expect(result.type).toBe('failed');
    expect(result.error).toContain('synthetic spawn failure');
    expect(fs.readdirSync(profileRoot)).toEqual([]);
  }finally{fs.rmSync(profileRoot,{recursive:true,force:true});}
});

test('a profile without a provisioned Work key times out without keeping an account',async()=>{
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'kimi work not provisioned-'));
  let profileDir,kills=0;
  try{
    const p=I.createPlugin({profileRoot,profileLoginTimeoutMs:15,profileLoginPollMs:1,
      launchKimi:args=>{profileDir=args[0].slice('--user-data-dir='.length);writeProfile(profileDir,{workKey:''});return {kill:()=>{kills++;}};}});
    const method=p.auth.methods.find(m=>m.label===independentLoginLabel);
    expect(method).toBeDefined();
    if(!method)return;
    const flow=await method.authorize(undefined,{signal:new AbortController().signal});
    const result=await flow.callback(undefined,{signal:new AbortController().signal});
    expect(result.type).toBe('failed');
    expect(result.error).toContain('超时');
    expect(kills).toBe(1);
    expect(fs.existsSync(profileDir)).toBe(false);
  }finally{fs.rmSync(profileRoot,{recursive:true,force:true});}
});

test('cancelling the isolated login stops its Kimi child and removes its profile',async()=>{
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'kimi work cancelled-'));
  let profileDir,kills=0;
  try{
    const p=I.createPlugin({profileRoot,profileLoginTimeoutMs:1000,profileLoginPollMs:5,
      launchKimi:args=>{profileDir=args[0].slice('--user-data-dir='.length);return {kill:()=>{kills++;}};}});
    const method=p.auth.methods.find(m=>m.label===independentLoginLabel);
    expect(method).toBeDefined();
    if(!method)return;
    const flow=await method.authorize(undefined,{signal:new AbortController().signal});
    const controller=new AbortController();
    const pending=flow.callback(undefined,{signal:controller.signal});
    setTimeout(()=>controller.abort(),10);
    const result=await pending;
    expect(result.type).toBe('failed');
    expect(result.error).toContain('取消');
    expect(kills).toBe(1);
    expect(fs.existsSync(profileDir)).toBe(false);
  }finally{fs.rmSync(profileRoot,{recursive:true,force:true});}
});
