import {access,constants,readdir,readFile,stat,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,resolve,basename,sep,delimiter,isAbsolute} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {clean,inc,rank,readLines,readSessionsByDay,session,projects,dateKey} from './events.mjs'

import '../page/period.js'
const {ranges,shift,list}=globalThis.CodingDailyPeriod
const run=promisify(execFile)
const home=homedir()
export const config=join(process.env.XDG_CONFIG_HOME||join(home,'.config'),'magpie')
export async function macCLI(env=process.env,userHome=home) {
  const app='Applications/magpie.app/Contents/MacOS/magpie'
  const dirs=(env.PATH||'').split(delimiter).filter(isAbsolute)
  const candidates=[env.MAGPIE_EXE,...dirs.map(dir=>join(dir,'magpie')),
    join(userHome,'.local/bin/magpie'),join(userHome,app),join('/',app)]
  for(const path of new Set(candidates)) {
    if(!path || !isAbsolute(path)) continue
    try {
      await access(path,constants.X_OK)
      if((await stat(path)).isFile()) return path
    } catch { /* Missing or inaccessible executable. */ }
  }
  throw Error('找不到 Magpie 命令行程序')
}
async function sessions(cli,...args) {
  const {stdout}=await run(cli,['sessions',...args],{encoding:'utf8',timeout:20000,maxBuffer:32*1024*1024})
  return stdout
}
export function windowFor(date) {
  const a=new Date(date+'T00:00:00'), b=new Date(a)
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||dateKey(a)!==date) throw Error('日期不可用')
  b.setDate(b.getDate()+1)
  return [+a,+b]
}
async function entries(path) {
  try {return await readdir(path,{withFileTypes:true})} catch(e) {if(e.code==='ENOENT') return [];throw e}
}
async function codexFiles(root,start,end,depth=0) {
  const files=[]
  for(const f of await entries(root)) {
    const path=join(root,f.name)
    if(f.isDirectory() && depth<3 && /^\d+$/.test(f.name)) files.push(...await codexFiles(path,start,end,depth+1))
    if(!f.isFile()||!/^rollout-.*\.jsonl$/.test(f.name)) continue
    const date=f.name.slice(8,18)
    if(date>dateKey(new Date(end-1)) && date>new Date(end-1).toISOString().slice(0,10)) continue
    const st=await stat(path).catch(()=>null)
    if(st && st.mtimeMs>=start) files.push(path)
  }
  return files
}
async function collectSessions(start,end,warnings) {
  // Consent and the index must come from the same installation.
  const cli=process.platform==='darwin'?await macCLI():'magpie'
  const read=await sessions(cli,'read')
  const allowed=new Set([...read.matchAll(/^\s*on\s+.*\(([\w-]+)\)\s*$/gm)].map(m=>m[1]))
  if(!allowed.size) {warnings.push('会话读取未开启或权限未知');return null}
  const list=await sessions(cli,'--json','--limit','10000').then(JSON.parse)
  const files=new Map(), active=new Map()
  function add(day,s) {
    if(!active.has(day)) active.set(day,new Map())
    active.get(day).set(s.agent+':'+s.id,s)
  }
  for(const meta of list) {
    if(!allowed.has(meta.agent)||Date.parse(meta.last)<start||Date.parse(meta.start)>=end) continue
    const path=resolve((meta.path||'').replace(/^~\//,home+'/'))
    if(['codex','claude'].includes(meta.agent) && path.endsWith('.jsonl') && path.startsWith(home+sep)) {
      files.set(path,{...meta,path})
    } else if(Date.parse(meta.last)<end) {
      const s=session(meta);s.active=true;add(dateKey(new Date(meta.last)),s)
    }
  }
  if(allowed.has('codex')) {
    for(const dir of ['sessions','archived_sessions']) {
      for(const path of await codexFiles(join(home,'.codex',dir),start,end)) {
        if(!files.has(path)) files.set(path,{agent:'codex',id:basename(path,'.jsonl'),path})
      }
    }
  }
  let bad=0,skipped=0
  for(const meta of files.values()) {
    try {
      const path=await realpath(meta.path)
      if(!path.startsWith(home+sep) || !path.endsWith('.jsonl') || !(await stat(path)).isFile()) throw Error()
      const out=await readSessionsByDay({...meta,path},start,end)
      for(const [day,s] of out.sessions) if(s.active) add(day,s)
      bad+=out.bad
    } catch {skipped++}
  }
  if(bad||skipped) warnings.push('跳过 '+skipped+' 个文件、'+bad+' 条不完整或超长记录')
  return active
}

export function usageStats() {
  const models=new Map(),providers=new Map(),groups=new Map(),errors=new Map(),agents=new Map()
  const seen=new Set(), times=[], hours=Array(24).fill(0), slots=Array(144).fill(0)
  let calls=0,cancel=0,recovered=0,retry=0,handoffs=0,failed=0,input=0,output=0,cache=0
  return {
    add(i) {
      if(i.source) return
      if(i.handed_on) {handoffs++;return}
      if(i.route_id && seen.has(i.route_id)) return
      if(i.route_id) seen.add(i.route_id)
      calls++
      const stamp=new Date(i.t)
      hours[stamp.getHours()]++
      slots[stamp.getHours()*6+Math.floor(stamp.getMinutes()/10)]++
      input+=Number(i.in)||0;output+=Number(i.out)||0;cache+=(Number(i.cache_read)||0)+(Number(i.cache_write)||0)
      inc(models,clean(i.served||i.model,52));inc(providers,clean(i.provider,42))
      inc(agents,clean(i.agent,32))
      if(i.req?.startsWith('group/')) inc(groups,clean(i.req.slice(6),42))
      const canceled=i.err_type==='agent_canceled'
      const fail=i.err || i.status>=400 || i.status===0
      if(i.tries>1) {retry++;if(!fail&&!canceled) recovered++}
      if(canceled) cancel++
      else if(fail) {
        failed++
        inc(errors,/connection lost|closed the stream|断开/i.test(i.err)?'流中断'
          :/timeout|timed out|stopped waiting/i.test(i.err)?'超时'
          :i.err_type==='invalid_request_error'?'无效请求'
          :i.status>=400?'HTTP '+Number(i.status):'其他异常')
      } else if(i.ms>0) times.push(i.ms)
    },
    finish() {
      times.sort((a,b)=>a-b)
      return {calls,failed,cancel,retry,recovered,handoffs,input,output,cache,hours,slots,
        median:times.length?times[Math.floor(times.length/2)]:null,
        models:rank(models),providers:rank(providers),groups:rank(groups),errors:rank(errors),agents:rank(agents)}
    }
  }
}
async function usage(root,periods,warnings) {
  const stats=new Map(),byDay=new Map()
  for(const r of periods) {
    const rollup=usageStats()
    stats.set(r.id,rollup)
    for(const day of list(r.from,r.to)) {
      if(!byDay.has(day)) byDay.set(day,[])
      byDay.get(day).push(rollup)
    }
  }
  const days=[...byDay.keys()].sort(),low=shift(days[0],-1),high=shift(days.at(-1),1)
  const bad=await readLines(join(root,'usage.jsonl'),h=>{
    const k=h.match(/"t":\s*"(\d{4}-\d\d-\d\d)/)?.[1]
    return !k || k>=low && k<=high
  },i=>{
    const targets=byDay.get(dateKey(new Date(i.t)))
    if(targets) for(const aggregate of targets) aggregate.add(i)
  })
  if(bad) warnings.push('部分网关记录不完整')
  return new Map([...stats].map(([id,v])=>[id,publicGateway(v.finish())]))
}
export async function privacy(root,date,warnings) {
  const folder=join(root,'masking')
  let counts=null,details=null
  try {
    const agents=Object.values(JSON.parse(await readFile(join(folder,'checked-'+date+'.json'),'utf8')))
    counts={looked:0,masked:0}
    for(const a of agents) {counts.looked+=a.looked||0;counts.masked+=a.masked||0}
  } catch {}
  const types=new Map()
  let n=0,rows=0
  try {
    const bad=await readLines(join(folder,date+'.jsonl'),()=>true,i=>{
      if(i.what!=='chat') return
      rows++;n+=i.n||0
      for(const v of i.values||[]) inc(types,/^[A-Z_]{2,20}$/.test(v.k)?v.k:'OTHER',v.n||0)
    })
    if(counts && counts.masked!==rows) {
      const now=JSON.parse(await readFile(join(folder,'checked-'+date+'.json'),'utf8').catch(()=>'{}'))
      const agents=Object.values(now)
      if(agents.length && agents.reduce((n,a)=>n+(a.masked||0),0)===rows) counts={masked:rows,looked:agents.reduce((n,a)=>n+(a.looked||0),0)}
    }
    if(bad||counts&&counts.masked!==rows) {
      if(!bad && Math.abs(counts.masked-rows)===1) counts={masked:rows}
      else warnings.push('脱敏汇总与明细采样不一致')
    }
    if(!counts) counts={masked:rows}
    details={rows,n,types:rank(types)}
  } catch {}
  return counts||details?{...counts,...details}:null
}
export function summarize(all) {
  if(!all) return null
  const tools=new Map(),mcp=new Map(),plugins=new Set(),skills=new Set(),agents=new Set(),minutes=new Set()
  const main=new Set(),sub=new Set()
  let fails=0
  for(const s of all) {
    ;(s.sub?sub:main).add(s.agent+':'+s.id)
    if(!s.sub) agents.add(s.agent)
    fails+=s.fails
    for(const m of s.minutes) minutes.add(m)
    for(const [k,n] of s.tools) inc(tools,k,n)
    for(const [k,n] of s.mcp) inc(mcp,k,n)
    for(const k of s.plugins) plugins.add(k)
    for(const k of s.skills) skills.add(k)
  }
  return {projects:projects(all),main:main.size,sub:sub.size,fails,minutes:minutes.size,agents:agents.size,
    actions:[...tools.values()].reduce((a,b)=>a+b,0),edits:tools.get('编辑文件')||0,searches:tools.get('网页检索')||0,
    mcp:mcp.size,plugins:[...plugins],skills:skills.size}
}
// Daily, weekly and monthly summaries are built together. Session IDs, paths and
// message text exist only inside this scan. The persisted bundle is aggregate-only.
export async function collectBundle(date,root=config) {
  const periods=ranges(date)
  const dates=periods.filter(r=>r.span==='day').map(r=>r.to)
  const [start]=windowFor(shift(dates[0],-1)),[,end]=windowFor(dates.at(-1))
  const warnings=[]
  const safe=(p,msg)=>p.catch(()=>{warnings.push(msg);return null})
  const masks=new Map()
  const [all,stats,plugins]=await Promise.all([
    safe(collectSessions(start,end,warnings),'会话索引不可用'),
    safe(usage(root,periods,warnings),'本机网关明细不可用'),
    safe(readFile(join(root,'plugin-calls.json'),'utf8').then(JSON.parse),'供应商插件调用记录不可用'),
    (async()=>{
      for(const day of dates) {
        const notes=[]
        const item=await privacy(root,day,notes).catch(()=>null)
        masks.set(day,{item,notes})
      }
    })()
  ])
  const rows=day=>[...(all?.get(day)?.values()||[])]
  const reports=[]
  for(const {span,from,to,id} of periods) {
    const days=list(from,to)
    const work=all && summarize(days.flatMap(rows))
    const gateway=stats?.get(id)||null
    const notices=new Set(warnings)
    let yesterday=null
    if(work) {
      if(span==='day' && !warnings.some(t=>t.includes('跳过'))) {
        const before=rows(shift(from,-1))
        if(before.length) {
          const prev=summarize(before)
          yesterday={staff:prev.agents+prev.sub,projects:prev.projects.count}
        }
      }
      for(const [key,t] of Object.entries(plugins||{})) {
        const when=dateKey(new Date(t))
        if(when>=from && when<=to) work.plugins.push(clean(key.split('\0')[0],36))
      }
      work.plugins=new Set(work.plugins).size
    }
    const masking=days.map(d=>masks.get(d))
    for(const m of masking) for(const note of m.notes) notices.add(note)
    const sum=k=>{
      const values=masking.map(m=>m.item?.[k]).filter(Number.isFinite)
      return values.length?values.reduce((a,b)=>a+b,0):null
    }
    const mask=masking.some(m=>m.item)?{masked:sum('masked'),n:sum('n'),looked:sum('looked')}:null
    if(mask && days.some(d=>!masks.get(d).item && stats?.get('day/'+d+'/'+d)?.calls)) notices.add('部分日期缺少脱敏记录')
    reports.push({id,span,from,date:to,work,yesterday,gateway,mask,warnings:[...notices]})
  }
  return {generated:Date.now(),reports}
}

// Only fixed vocabulary and counts may cross from the host into the page.
export function publicGateway(g) {
  if(!g) return null
  const {models,groups,providers,agents,errors}=g
  const routes=['smart-split','auto','default','smart','fast','cheap','group-2','group-1']
  const model=models[0]?.[0]||''
  return {calls:g.calls,failed:g.failed,cancel:g.cancel,retry:g.retry,recovered:g.recovered,handoffs:g.handoffs,
    input:g.input,output:g.output,cache:g.cache,hours:g.hours,slots:g.slots,median:g.median,modelCount:models.length,
    model:/^(gpt-[0-9.]+(?:-(?:astra|sol|luna|mini|pro|codex))?|claude-(?:sonnet|opus|haiku)-[0-9.-]+|deepseek-v[0-9]+-(?:flash|pro))$/i.test(model)?model:null,
    providers:providers.length,clients:agents.length,groups:groups.length,
    route:groups.length?(routes.includes(groups[0][0])?groups[0][0]:'自定义组'):null,
    routeCalls:groups[0]?.[1],routed:groups.reduce((n,g)=>n+g[1],0),
    error:errors[0]?.[0],errorCount:errors[0]?.[1]}
}
