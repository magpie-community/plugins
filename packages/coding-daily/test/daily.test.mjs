import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,delimiter} from 'node:path'
import {fileURLToPath} from 'node:url'
import {event,session,story,readLines,readSession} from '../lib/events.mjs'
import {macCLI,windowFor,summarize,usageStats,publicGateway,privacy} from '../lib/collect.mjs'
import '../page/model.js'
import '../page/sample.js'
import '../page/city.js'
import '../page/press.js'

const Period=globalThis.CodingDailyPeriod
const {prepare,assess}=globalThis.DailyModel
const sample=()=>structuredClone(globalThis.DailySample)
const [start,end]=windowFor('2026-12-12')
const day=(payload,t=start)=>({timestamp:new Date(t).toISOString(),type:'event_msg',payload})
const temp=async t=>{
  const path=await mkdtemp(join(tmpdir(),'daily-fixture-'))
  t.after(()=>rm(path,{recursive:true}))
  return path
}

test('macOS resolves an executable from the host, absolute PATH or user Applications',async t=>{
  if(process.platform==='win32') return
  const home=await temp(t)
  const bin=join(home,'My Tools'), app=join(home,'Applications/magpie.app/Contents/MacOS')
  for(const dir of [bin,app]) {
    await mkdir(dir,{recursive:true})
    await writeFile(join(dir,'magpie'),'#!/bin/sh\n',{mode:0o700})
  }
  await writeFile(join(home,'magpie'),'not executable',{mode:0o600})
  const PATH=['','.','relative',home,bin].join(delimiter)
  const exe=join(app,'magpie')
  assert.equal(await macCLI({MAGPIE_EXE:exe,PATH},home),exe)
  for(const invalid of ['magpie',app,join(home,'missing'),join(home,'magpie')])
    assert.equal(await macCLI({MAGPIE_EXE:invalid,PATH},home),join(bin,'magpie'))
  assert.equal(await macCLI({},home),exe)
})
test('JSONL enforces a byte limit, skips one whole oversized row and resumes after LF',async t=>{
  const path=join(await temp(t),'large.jsonl')
  const row='"中'+'x'.repeat(2_000_000-5)+'"'
  const over=row+' '
  const ignored='"ignore'+'z'.repeat(3_000_000)+'"'
  // Split the first multibyte character across the 256 KiB read boundary.
  const padding='"ignore'+' '.repeat(256*1024-11)+'"'
  await writeFile(path,[padding,row,over,ignored,'42',over].join('\n'))
  const seen=[]
  const bad=await readLines(path,h=>!h.startsWith('"ignore'),x=>seen.push(x))
  assert.equal(bad,2)
  assert.deepEqual(seen,[row.slice(1,-1),42])
})
test('local dates, next midnight excluded, malformed dates refused',()=>{
  for(const d of ['2026-02-29','2026-13-11','../../x','2026-12-01T11']) assert.throws(()=>windowFor(d))
  const s=session({agent:'codex',id:'a'})
  for(const t of [start-1,start,end-1,end]) event(s,day({type:'task_started'},t),start,end)
  assert.equal(s.turns,2)
})
test('JSONL reader accepts live Codex event shape, rejects irrelevant large output and counts completed item once',async t=>{
  const path=join(await temp(t),'root.jsonl')
  const records=[
    {type:'session_meta',payload:{id:'root',cwd:'/Confidential',timestamp:'2025-01-01'}},
    day({type:'task_started'}),
    {type:'response_item',timestamp:new Date(start).toISOString(),payload:{type:'function_call',name:'exec_command'}},
    day({type:'item_completed',item:{type:'CommandExecution',command:'node --test',exit_code:0,status:'completed'}}),
    day({type:'item_completed',item:{type:'McpToolCall',pluginId:'secret-plugin',server:'company',tool:'tool'}}),
    {type:'response_item',timestamp:new Date(start).toISOString(),payload:{type:'function_call_output',output:'x'.repeat(2100000)}},
    day({type:'task_complete',last_agent_message:'已修复 Confidential 的登录问题。测试通过。'}),
    day({type:'task_complete',last_agent_message:'已修复 Confidential 的登录问题。测试通过。'})
  ]
  await writeFile(path,records.map(r=>JSON.stringify(r)).join('\n'))
  const s=await readSession({path,agent:'codex'},start,end)
  const w=summarize([s])
  assert.equal(s.bad,0)
  assert.equal(w.actions,2)
  assert.equal(w.projects.count,1)
  assert.equal(w.projects.fixes,1)
  assert.equal(w.projects.tests,1)
  assert.equal(w.plugins.length,1)
  assert.doesNotMatch(JSON.stringify(w.projects),/Confidential|登录/)
})
test('cross-day subagents use parent directory and do not invent new work or main agents',()=>{
  const root=session({agent:'codex',id:'a',cwd:'/root'})
  const sub=session({agent:'codex',id:'b',cwd:'/private'})
  event(sub,{type:'session_meta',payload:{source:{subagent:{thread_spawn:{parent_thread_id:'a'}}}}},start,end)
  for(const s of [root,sub]) event(s,day({type:'task_complete',last_agent_message:'已完成具体工作。'}),start,end)
  const w=summarize([root,sub])
  assert.deepEqual([w.main,w.sub,w.agents,w.projects.count,w.projects.reported],[1,1,1,1,1])
})
test('same project basename in separate working directories stays distinct, agents counted by client',()=>{
  const a=['/home/A/private','/home/B/private','/home/A/private'].map((cwd,i)=>session({id:i,agent:'codex',cwd}))
  for(const s of a) s.active=true
  const w=summarize(a)
  assert.equal(w.projects.count,2)
  assert.equal(w.agents,1)
  assert.equal(w.main,3)
})
test('Claude tool errors, skills and end-turn summaries',()=>{
  const s=session({agent:'claude'})
  const put=(type,content)=>event(s,{type,timestamp:new Date(start).toISOString(),message:{content,stop_reason:'end_turn'}},start,end)
  put('assistant',[{type:'tool_use',id:'a',name:'Skill',input:{skill:'review'}}])
  put('user',[{type:'tool_result',tool_use_id:'a',is_error:true}])
  put('assistant',[{type:'text',text:'已修复一个同步问题。'}])
  assert.equal(s.skills.size,1)
  assert.equal(s.fails,1)
  assert.equal(s.stories[0].status,'报告完成')
})
test('requests, uncertain statements and automation wrappers do not count as verified fixes',()=>{
  assert.equal(story('计划修复今天的问题。').status,'进行中')
  assert.equal(story('仍未修复登录故障。').status,'待跟进')
  assert.equal(story('<heartbeat foo>已完成所有工作。'),undefined)
  assert.equal(story('已修复这个错误，测试通过。').status,'报告完成')
})
test('exclude handoffs and non-model requests, separate cancellations and 200 stream failures, hide custom names',()=>{
  const stats=usageStats()
  const row={agent:'customer',provider:'secret-provider',t:new Date(start).toISOString(),status:200,in:10,out:4,cache_read:100,model:'secret-model',req:'group/private-group',route_id:1}
  for(const patch of [{handed_on:true},{source:'search'},{tries:2},{},{route_id:2,status:499,err_type:'agent_canceled'},{route_id:3,err:'connection lost mid-reply'}])
    stats.add({...row,...patch})
  const g=publicGateway(stats.finish())
  assert.deepEqual([g.calls,g.handoffs,g.failed,g.cancel,g.recovered,g.input,g.output,g.cache],[3,1,1,1,1,30,12,300])
  assert.equal(g.error,'流中断')
  assert.doesNotMatch(JSON.stringify(g),/private|secret|customer/)
})
test('mask requests vs replacements and missing day',async t=>{
  const folder=await temp(t)
  await mkdir(join(folder,'masking'))
  const d='2026-12-12'
  assert.equal(await privacy(folder,d,[]),null)
  await writeFile(join(folder,'masking','checked-'+d+'.json'),JSON.stringify({x:{looked:9,masked:1}}))
  await writeFile(join(folder,'masking',d+'.jsonl'),JSON.stringify({what:'chat',n:12,values:[{k:'EMAIL',n:12,b:'sensitive'}]}))
  const m=await privacy(folder,d,[])
  assert.deepEqual([m.looked,m.masked,m.n],[9,1,12])
  assert.doesNotMatch(JSON.stringify(m),/sensitive/)
})
test('levels 1 to 7, caches and hidden project text never contribute XP',()=>{
  const cases=[[1,1,20000],[2,2,1e5],[4,3,5e5],[8,5,1e6],[16,6,7e6],[40,9,17e6],[64,20,30e6]]
  for(const [i,[staff,count,tokens]] of cases.entries()){
    const x=sample()
    Object.assign(x.work,{agents:1,sub:staff-1})
    Object.assign(x.work.projects,{count,name:'private',stories:['secret']})
    Object.assign(x.gateway,{input:tokens,output:0,cache:1e15})
    const v=prepare(x)
    assert.equal(v.level,i+1)
    assert.ok(v.xp<=100)
    if(i===5) assert.deepEqual([v.xp,v.next,...v.scores],[83,11,36,25,22])
    assert.doesNotMatch(JSON.stringify(v),/secret|private/)
  }
})
test('partial records preserve earned levels and warnings across periods and styles',()=>{
  const x=sample()
  const baseline=assess(x)
  for(const warning of ['跳过 1 个文件','部分网关记录不完整','供应商插件调用记录不可用'])
    assert.deepEqual(assess({...x,warnings:[warning]}),baseline)
  x.warnings=['供应商插件调用记录不可用','跳过 0 个文件、2 条不完整或超长记录']
  Object.assign(x.work,{agents:1,sub:63})
  x.work.projects.count=27
  Object.assign(x.gateway,{input:109931811,output:0})
  for(const span of ['day','week','month']) {
    const v=prepare({...x,span})
    assert.deepEqual([v.level,v.title,v.xp,v.progress,v.next],[7,'世界 500 强',100,1,null])
    assert.deepEqual(v.warnings,x.warnings)
    for(const theme of Object.keys(Press.themes)) {
      const labels=[]
      const ctx=stubCanvas(s=>labels.push(s))
      Press.render({getContext:()=>ctx},v,theme)
      assert.ok(labels.includes('世界 500 强'))
      assert.doesNotMatch(labels.join(' '),/未评级|自由行动|跳过|供应商插件调用记录不可用/)
    }
  }
})
test('no fake rankings on missing data, recovery and previous-day headline require evidence',()=>{
  const {work,gateway}=sample()
  for(const x of [{},{work},{gateway},{work,gateway:{calls:0}},
    {work:{...work,sub:0,agents:0},gateway},{work:{...work,projects:{count:0}},gateway},
    {work,gateway:{...gateway,input:NaN}},{work,gateway:{...gateway,output:null}}])
    assert.equal(assess(x).level,0)
  const x=sample()
  assert.doesNotMatch(prepare(x).motto,/昨天/)
  x.yesterday={staff:1}
  assert.match(prepare(x).motto,/昨天 1 人/)
  assert.ok(prepare(x).tags.some(t=>t.name==='逆风翻盘'))
  x.gateway.recovered=1
  assert.equal(prepare(x).tags.find(t=>t.name==='逆风翻盘').tier,1)
})
test('four styles fit Magpie PNG limits, no nonfinite or off-canvas text for sparse and dense days',()=>{
  for(const theme of Object.keys(Press.themes)) for(const source of [sample(),{date:'2026-01-02'}, {...sample(),warnings:['测试']}]){
    const text=[]
    const ctx=stubCanvas((s,x,y)=>text.push([s,x,y]))
    const canvas={getContext:()=>ctx}
    Press.render(canvas,prepare(source),theme)
    assert.ok(canvas.width<=8192 && canvas.height<=8192 && canvas.width>=1200)
    for(const [s,x,y] of text){
      assert.ok(x>=0 && x<=920 && y>0 && y<canvas.height*920/canvas.width)
      assert.doesNotMatch(s,/NaN|undefined|null/)
    }
  }
})

test('Monday week boundary, leap month, partial calendar month and cache covering adjacent weeks',()=>{
  const {range,ranges}=Period
  const monday=range('2026-12-07','week','2026-12-12')
  assert.deepEqual([monday.from,monday.to],['2026-12-07','2026-12-12'])
  assert.equal(range('2024-02-02','month','2026-12-12').to,'2024-02-29')
  assert.equal(range('2026-12-12','month','2026-12-12').from,'2026-12-01')
  assert.equal(range('2026-01-01','week','2026-12-12').from,'2025-12-29')
  const r=ranges('2026-12-12','2026-12-12')
  assert.ok(r.some(x=>x.from==='2026-11-30' && x.to==='2026-12-06'))
  assert.equal(new Set(r.map(x=>x.id)).size,r.length)
  assert.throws(()=>range('2026-12-13','day','2026-12-12'))
})
test('one employee across days, two active days, repeated tasks and projects counted once',()=>{
  const days=[0,1].map(i=>session({agent:'codex',id:'same',cwd:'/example'}))
  for(const [i,s] of days.entries()) {
    event(s,day({type:'task_complete',last_agent_message:'已完成演示文档。'},start+i*86400000),start,end+86400000)
  }
  const w=summarize(days)
  assert.deepEqual([w.agents,w.main,w.minutes,w.projects.count,w.projects.reported],[1,1,2,1,1])
})
test('cost per priced request and progress across unique projects are independent',()=>{
  const x=sample()
  x.pricedCalls=100;x.unpriced=2;x.cost=23.5
  const f=DailyModel.finance(x)
  assert.equal(f.unit,'$0.235')
  assert.equal(f.ratio,'67%')
  x.pricedCalls=0
  assert.equal(DailyModel.finance(x).average,null)
  x.work.projects.count=0
  assert.equal(DailyModel.finance(x).ratio,'—')
})
test('achievement thresholds and every unlocked badge appears on the poster',()=>{
  const x=sample(),v=prepare(x),labels=[]
  assert.ok(v.tags.length>3)
  assert.equal(v.tags.find(b=>b.icon==='crown').tier,2)
  assert.equal(v.tags.find(b=>b.icon==='crown').next,'还差 15 个子代理')
  const ctx=stubCanvas(s=>labels.push(s))
  Press.render({getContext:()=>ctx},v,'game')
  assert.equal(labels[0],'AI 公司经营日报')
  for(const badge of v.tags) assert.ok(labels.includes(badge.name))
  assert.equal(labels.at(-1),'由 Magpie 插件「Coding 日报」生成')
  assert.equal(labels.filter(s=>String(s).includes('2026')).length,1)
})
test('single centered footer for every theme and period',()=>{
  for(const theme of Object.keys(Press.themes)) for(const span of ['day','week','month']) {
    const marks=[]
    const ctx=stubCanvas((s,x,y)=>marks.push({s,x,y,align:ctx.textAlign}))
    const canvas={getContext:()=>ctx}
    const daily=[{date:'2026-12-12',hours:sample().gateway.hours}]
    Press.render(canvas,prepare({...sample(),span,daily}),theme)
    assert.deepEqual(marks.filter(m=>m.y>canvas.height/2-50),[
      {s:'由 Magpie 插件「Coding 日报」生成',x:canvas.width/4,y:canvas.height/2-29,align:'center'}
    ])
  }
})
test('upgrades progress within each level, month caption and week labels',()=>{
  const x=sample()
  x.demo=false;x.work.agents=1;x.work.sub=39;x.work.projects.count=9
  x.gateway.input=16000000;x.gateway.output=0
  Object.assign(x,{span:'week',from:'2026-12-07',daily:[{date:'2026-12-07',calls:3},{date:'2026-12-08',calls:100}]})
  const r=prepare(x)
  assert.deepEqual([r.level,r.title,r.progress,r.next,r.nextTitle],[6,'中国 500 强',3/14,11,'世界 500 强'])
  assert.match(r.trend,/12 月 08 日/)
  assert.doesNotMatch(r.motto+r.insight+r.caption,/今天|XP/)
  x.work.sub=90;x.work.projects.count=99;x.gateway.input=50000000
  assert.equal(prepare(x).progress,1)
  assert.equal(prepare(x).next,null)
})

function stubCanvas(fillText){
  return {save(){},restore(){},beginPath(){},clip(){},rect(){},roundRect(){},fill(){},moveTo(){},lineTo(){},closePath(){},arc(){},translate(){},scale(){},fillRect(){},setTransform(){},fillText,measureText(){return {width:113}},createLinearGradient(){return {addColorStop(){}}}}
}
test('hour, week and month heatmaps preserve interval totals and leave future cells empty',()=>{
  const a=usageStats()
  for(const stamp of ['09:00:00','09:09:59','09:10:00','23:59:59']) a.add({t:'2026-12-12T'+stamp,status:200})
  const {slots,hours}=a.finish()
  const h=Press.hourly(slots)
  assert.deepEqual([h[0][9],h[1][9],h[5][23]],[2,1,1])
  const week=Press.heatmap([{date:'2026-12-12',hours}],'week')
  const month=Press.heatmap([{date:'2026-12-12',hours}],'month')
  assert.equal(week[5][9],3)
  assert.equal(week[6][9],null)
  assert.equal(month[5][11],1)
  assert.equal(month[2][11],3)
  assert.equal(month[0][12],null)
  for(const grid of [h,week,month]) assert.equal(grid.flat().reduce((a,b)=>a+b,0),4)
})
test('cross-month report counts the entire week but only dates in each calendar month',()=>{
  const ref='2026-12-13'
  const week=Period.range('2026-11-30','week',ref)
  const month=Period.range('2026-11-30','month',ref)
  const actions=[
    ...['a','b','c','d'].map((agent,i)=>['2026-11-20',session({id:'m'+i,agent})]),
    ...['a','b'].map((agent,i)=>['2026-11-30',session({id:'n'+i,agent})]),
    ['2026-12-02',session({id:'p',agent:'c'})],
    ...Array.from({length:8},(_,i)=>[i<3?'2026-12-05':'2026-12-06',session({agent:'a',id:'s'+i,role:'subagent'})])
  ]
  const count=range=>{
    const w=summarize(actions.filter(([day])=>day>=range.from&&day<=range.to).map(pair=>pair[1]))
    return w.agents+w.sub
  }
  assert.deepEqual([count(week),count(month)],[11,4])
})

test('page manifest, network boundary and runtime output exclusions',async()=>{
  const {readFile}=await import('node:fs/promises')
  const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8')
  const pkg=JSON.parse(await read('package.json'))
  const html=await read(pkg.magpie.page.file)
  assert.deepEqual(pkg.magpie.permissions,['usage:day'])
  assert.ok(html.includes('src="_magpie/bridge.js"'))
  const files=Array.from(html.matchAll(/<script[^>]*src="([^"]+)"/g),m=>m[1]).filter(f=>!f.startsWith('_magpie/'))
  const code=(await Promise.all(files.map(f=>read('page/'+f)))).join('\n')
  assert.deepEqual([...code.matchAll(/bridge\.read\(['"]([^'"]+)/g)].map(m=>m[1]),pkg.magpie.permissions)
  assert.doesNotMatch(code,/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b/)
  assert.doesNotMatch(html,/<script(?![^>]*src=)|https?:\/\//i)
  for(const file of files) assert.ok(pkg.files.includes('page/'+file))
  assert.ok(!pkg.files.some(f=>f==='page'||f.includes('edition')||f.includes('*')))
})

test('host resolves a local install and the exact market spec without registering traffic hooks',async()=>{
  const old=process.env.MAGPIE_CODING_DAILY_TEST
  process.env.MAGPIE_CODING_DAILY_TEST='1'
  try {
    const host=await import('../daily.hooks.mjs')
    const name='@magpie-community/page-coding-daily'
    for(const spec of [name,name+'@latest','npm:'+name+'@1.4.0',fileURLToPath(new URL('..',import.meta.url))])
      assert.ok(host.matchesInstall(spec))
    for(const spec of ['other-package',name+'-fake','@unrelated/page-coding-daily'])
      assert.ok(!host.matchesInstall(spec))
    assert.equal(host.onRequest,undefined)
    assert.equal(host.onResponse,undefined)
    assert.equal(host.onSignIn({}),undefined)
  } finally {
    if(old==null) delete process.env.MAGPIE_CODING_DAILY_TEST
    else process.env.MAGPIE_CODING_DAILY_TEST=old
  }
})
