import { expect, test } from 'bun:test'
import { createHook } from './prefix-cache.hooks.mjs'

const ctx = { protocol: 'responses', origin: 'local', caller: { name: 'one' }, agent: 'pi' }
const history = [
  {role:'user', content:[{type:'input_text', text:'上下文'.repeat(400)}]},
  {role:'assistant', content:'OK'}
]
const request = (key, input = history) => ({model:'pro/codex/test', input, prompt_cache_key:key})

test('siblings share a route without changing the input or tool definitions', () => {
  const hook = createHook()
  expect(hook(request('main'), ctx)).toBeUndefined()
  const side = Object.freeze({...request('side', [...history, {role:'user', content:'question'}]), tools:[{name:'new'}]})
  expect(hook(side, ctx)).toEqual({...side, prompt_cache_key:'main'})
  expect(hook(request('second'), ctx).prompt_cache_key).toBe('main')
  expect(hook({...request('side', []), previous_response_id:'resp'}, ctx).prompt_cache_key).toBe('main')
  expect(hook(request('main'), ctx)).toBeUndefined()
})

test('no routing from instructions, unfinished turns, unrelated callers, models or histories', () => {
  const hook = createHook()
  hook(request('main'), ctx)
  for (const change of [{caller:{name:'other'}}, {origin:'remote'}, {agent:'codex'}, {protocol:'messages'}]) {
    expect(hook(request('side'), {...ctx,...change})).toBeUndefined()
  }
  for (const change of [{model:'other'}, {prompt_cache_key:undefined}, {previous_response_id:'new'}, {input:'plain text'}]) {
    expect(hook({...request('side'), ...change}, ctx)).toBeUndefined()
  }
  for (const input of [[history[0]], [{role:'developer',content:'x'.repeat(999)}], [{role:'user',content:'hi'},history[1]]]) {
    expect(hook(request('a',input),ctx)).toBeUndefined()
    expect(hook(request('b',input),ctx)).toBeUndefined()
  }
  expect(hook(request('different',[{role:'user',content:'new'.repeat(999)},history[1]]),ctx)).toBeUndefined()
})

test('shared Codex project instructions cannot bind two unrelated tasks', () => {
  const hook = createHook()
  const project = {role:'user',content:[{type:'input_text',text:'# Project instructions for /project\n' + 'x'.repeat(4000)}]}
  for (const name of ['one','two']) {
    const input = [project,{role:'user',content:name.repeat(900)}]
    expect(hook(request(name,input),ctx)).toBeUndefined()
    expect(hook(request(name+'-fork',[...input,history[1]]),ctx).prompt_cache_key).toBe(name)
  }
})

test('longer exact prefixes take priority over a shared short prefix', () => {
  const hook = createHook()
  const long = [...history,{role:'assistant',content:'x'.repeat(17000)}]
  hook(request('short'),ctx)
  hook(request('long',[]),ctx)
  hook(request('long',long),ctx)
  expect(hook(request('fork',long),ctx).prompt_cache_key).toBe('long')
  expect(hook(request('another'),ctx).prompt_cache_key).toBe('short')
})

test('stable lookup avoids reading the tail and expires after idle time', () => {
  let now = 100
  const hook = createHook(undefined, () => now)
  const tail = { get role(){throw Error('read tail')} }
  hook(request('main',[...history,{role:'assistant',content:'x'.repeat(16384)},tail]),ctx)
  expect(hook(request('side'),ctx).prompt_cache_key).toBe('main')
  expect(hook(request('side',[tail]),ctx).prompt_cache_key).toBe('main')
  now += 16 * 60_000
  expect(hook(request('side'),ctx)).toBeUndefined()
  expect(hook(request('new'),ctx).prompt_cache_key).toBe('side')
})

test('first fork chooses once, later full and incremental requests retain the route without hashing', () => {
  let calls = 0
  const hook = createHook(text => { calls++; return Bun.SHA256.hash(text,'hex') })
  const initial = [{role:'user',content:'a'.repeat(3000)}]
  hook(request('main',initial),ctx)
  expect(hook(request('fork',[...initial,history[1]]),ctx).prompt_cache_key).toBe('main')
  const before = calls
  for (const extra of [{}, {previous_response_id:'resp'}, {tools:[{name:'new'}]}]) {
    const body = {...request('fork'), ...extra, get input(){return history}}
    expect(hook(body,ctx).prompt_cache_key).toBe('main')
  }
  expect(calls).toBe(before)
})

test('a short start can publish later without adopting another session’s route', () => {
  const hook = createHook()
  hook(request('short',[{role:'user',content:'hi'}]),ctx)
  hook(request('main'),ctx)
  expect(hook(request('short'),ctx)).toBeUndefined()
  const next = [{role:'user',content:'different'.repeat(100)},history[1]]
  hook(request('early',[]),ctx)
  hook(request('early',next),ctx)
  expect(hook(request('fork',next),ctx).prompt_cache_key).toBe('early')
})

test('custom tool calls preserve call_id while tolerating transport metadata and reordered caller keys', () => {
  const hook = createHook()
  const from = {...ctx,caller:{agent:'pi',name:'test'}}
  const to = {...ctx,caller:{name:'test',agent:'pi'}}
  const messages = (id, call_id) => [history[0],{type:'custom_tool_call', id, status:id, call_id, name:'custom', input:'a'}]
  hook(request('parent',messages('one','same')),from)
  expect(hook(request('fork',messages('two','same')),to).prompt_cache_key).toBe('parent')
  expect(hook(request('other',messages('two','different')),to)).toBeUndefined()
})
