import {createReadStream} from 'node:fs'

export const dateKey = d => [d.getFullYear(),d.getMonth()+1,d.getDate()].map(x=>String(x).padStart(2,'0')).join('-')
export const inc = (map, key, n=1) => { if(key) map.set(key,(map.get(key)||0)+n) }
export const rank = map => Array.from(map).sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))
export function clean(s,limit=82) {
  return String(s||'').replace(/<oai-mem-citation>[\s\S]*|```[\s\S]*?(?:```|$)/g,' ')
    .replace(/\[([^\]]{1,120})\]\([^)]+\)/g,'$1')
    .replace(/https?:\/\/[^\s）)]+|(?:~?\/(?:Users|private|tmp|home|var|Volumes)\/)[^\s，。；）)]+/gi,'[位置]')
    .replace(/\{\{[^}]+\}\}|\b[\w.+-]+@[\w.-]+\.\w+|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:\+?86[- ]?)?1[3-9]\d{9}\b|(?:sk-|ghp_|gho_|xox[bp]-)[\w-]+|(?:password|secret|token|密钥|密码|api[_ -]?key)\s*[:=：]\s*\S+|[A-Za-z0-9_=-]{28,}/gi,'[已隐藏]')
    .replace(/[*#`>|]+/g,'').replace(/^[\s✅•\-]+/u,'').replace(/\s+/g,' ').trim().slice(0,limit)
}
const prefixBytes=420, maxLineBytes=2_000_000
// Filter by record prefix before decoding. In particular never expand tool images or reasoning.
export async function readLines(path, accept, visit) {
  let bad=0
  // Split on LF in bytes. Different Bun versions handle multibyte chunk
  // boundaries differently when using readline on these very long JSONL rows.
  const input=createReadStream(path,{highWaterMark:256*1024})
  const parts=[]
  let size=0,skipping=false
  function consume(part,complete) {
    const total=size+part.length
    if(!total) return
    // Check the prefix once, even if it straddles two reads.
    if(size<prefixBytes && (complete || total>=prefixBytes)) {
      const head=size?Buffer.concat([...parts,part],Math.min(total,prefixBytes)):part.subarray(0,prefixBytes)
      if(!accept(head.toString())) {skipping=true;return}
    }
    if(total>maxLineBytes) {bad++;skipping=true;return}
    if(!complete) {parts.push(part);size=total;return}
    const line=size?Buffer.concat([...parts,part],total):part
    let x
    try {x=JSON.parse(line.toString())} catch {bad++;return}
    visit(x)
  }
  for await(const chunk of input) {
    let at=0
    while(at<chunk.length) {
      const idx=chunk.indexOf(10,at)
      if(!skipping) consume(chunk.subarray(at,idx<0?chunk.length:idx),idx>=0)
      if(skipping || idx>=0) {
        parts.length=size=0
      }
      if(idx<0) break
      skipping=false
      at=idx+1
    }
  }
  if(size) consume(Buffer.alloc(0),true)
  return bad
}

const actions=[
  ['修复',/修复|修好|修正|解决了|fix(?:ed)?\b/i],
  ['重构',/重构|拆分|refactor/i],
  ['交付',/实现|新增|完成|上线|部署|导出|安装|接入|已将|已把|已更新|已改|补齐|写入|发布|implemented/i],
  ['研究',/分析|调研|建议|结论|评估|对比|方案|核查|审查|review|检查|查到/i],
  ['排查',/排查|定位|错误|报错|复现|异常|失败|问题/],
  ['设计',/设计|视觉|排版|原型/]
]
export function story(message, evidence={}) {
  if(/^\s*(?:<heartbeat|<automation|<codex_internal_context|<system|<turn_aborted|\{\s*"|NO_REPLY|HEARTBEAT_OK)/i.test(message||'')) return
  const full=clean(message,600).replace(/^(好的|是的|对|收到|确实|你说得对|这个信息很关键)[，。 ]+/g,'')
  if(!full || /^(?:ok|好的|收到|完成|已完成|已处理|我在)[。.!！ ]*$/i.test(full)) return
  const sentences=full.split(/(?<=[。！？])\s*|\.\s+/).filter(t=>t.length>=6&&!/^(?:这个信息很关键|你说得对|可以的|我明白|确实如此)[。！]/.test(t))
  const sentence=sentences.find(t=>/已(?:修复|解决|完成|实现|部署|上线|更新|同步|验证|安装)|修复了|新增了|定位到|确认了/.test(t)) || sentences[0]
  if(!sentence) return
  const text=sentence.length>85 ? sentence.slice(0,84)+'…' : sentence
  const kind=actions.find(([,pattern])=>pattern.test(text))?.[0] || '记录'
  const uncertain=/未(?:能|完成|解决|通过|验证|修复)|尚未|待确认|仍(?:然|需|有|未)|阻塞|还没|无法|有待|没能|不确定|需要你|卡在|暂未|失败了|未成功|blocked|not yet/i.test(text)
  const claim=/已(?:经)?(?:经|将|把|在|为|按|完成|经|实现|修|补|改|接|上|验证|部署|更新|安装|写|发布|导|处理|生成|建)|修复了|解决了|完成了|实现了|通过了|测试通过|fixed\b|implemented\b/i.test(text)
  const checked=/通过|验证成功|实测成功|已验证|tests? passed/i.test(full)
  let status='记录'
  if(uncertain) status='待跟进'
  else if(claim && checked && evidence.test) status='有测试记录'
  else if(claim) status='报告完成'
  else if(/尝试|试过|试了/.test(text)) status='尝试'
  else if(/正在|计划|准备|将会|我会/.test(text)) status='进行中'
  return {text,kind,status}
}

export function session(meta) {
  return {id:meta.id,agent:meta.agent,cwd:meta.cwd,sub:meta.role==='subagent',parent:null,
    active:false,tools:new Map(),mcp:new Map(),plugins:new Set(),skills:new Set(),models:new Map(),
    stories:[],pending:new Map(),test:false,fails:0,turns:0,minutes:new Set(),roles:new Set()}
}
function tool(s,name,input,id,namespace='') {
  if(!name) return
  const cmd=typeof input==='string'?input:JSON.stringify(input||{})
  const key=clean(name,64)
  inc(s.tools,key)
  const mcp=key.match(/^mcp__([^_].*?)__/) || namespace.match(/^mcp__([^_].*?)(?:__|$)/)
  if(mcp) inc(s.mcp,clean(mcp[1],28))
  const plugin=(namespace+' '+key).match(/(?:mcp__codex_apps__|plugin[:_]{1,2})([\w-]+?)(?:__|\s|$)/)
  if(plugin) s.plugins.add(clean(plugin[1],30))
  if(name==='Skill') {
    try {s.skills.add(clean(JSON.parse(cmd).skill,30))} catch {}
  }
  if(/(?:cat|head|sed|read_file|Read)\b/.test(name+' '+cmd))
    for(const m of cmd.matchAll(/\/([\w.-]+)\/SKILL\.md/g)) s.skills.add(clean(m[1],35))
  if(id && /(?:^|[ ";&])(?:npm (?:run )?test|bun test|node --test|pytest|go test|cargo test|vitest|pnpm test|swift test)\b/.test(cmd)) s.pending.set(id,'test')
}
function addStory(s,message) {
  const item=story(message,{test:s.test})
  if(item && !s.sub) s.stories.push(item)
  s.test=false
}
function output(s,id,value,error) {
  const v=String(value||'').slice(0,600)
  if(error || /(?:exit(?:ed with)? code|exit_code["']?:)\s*[1-9]\d*/i.test(v)) s.fails++
  else if(s.pending.get(id)==='test' && /exit(?:ed with)? code\s*0|exit_code["']?:\s*0|[1-9]\d* passed/i.test(v)) s.test=true
  s.pending.delete(id)
}
export function event(s,x,start,end) {
  const p=x.payload||{}
  if(x.type==='session_meta') {
    s.id=p.id||s.id
    s.cwd=p.cwd||s.cwd
    const spawn=p.source?.subagent?.thread_spawn
    s.sub=!!(s.sub || spawn || p.parent_thread_id || p.source?.subagent)
    s.parent=spawn?.parent_thread_id||p.parent_thread_id
    if(p.agent_role||spawn?.agent_role) s.roles.add(clean(p.agent_role||spawn.agent_role,25))
    return
  }
  const t=Date.parse(x.timestamp)
  if(!(t>=start && t<end)) return
  if(s.agent==='claude') {
    if(!['user','assistant'].includes(x.type)) return
    s.active=true
    s.sub ||= !!x.isSidechain
    if(x.message?.model) inc(s.models,clean(x.message.model))
    const parts=x.message?.content
    if(Array.isArray(parts)) for(const b of parts) {
      if(b.type==='tool_use') tool(s,b.name,b.input,b.id)
      if(b.type==='tool_result') output(s,b.tool_use_id,b.content,b.is_error)
      if(b.type==='text' && x.type==='assistant' && x.message.stop_reason==='end_turn') addStory(s,b.text)
    }
  } else if(x.type==='event_msg' && p.type==='item_completed') {
    const b=p.item||{}
    const type=b.type
    if(!['CommandExecution','McpToolCall','FileChange','WebSearch','ImageView','CollabAgentToolCall'].includes(type)) return
    if(!s.items) s.items=session({agent:s.agent})
    const trace=s.items
    if(type==='McpToolCall') {
      inc(trace.mcp,clean(b.server,35))
      inc(trace.tools,clean(b.tool,45))
      if(b.pluginId) trace.plugins.add(clean(b.pluginId,40))
    } else if(type==='CommandExecution') {
      const key=b.id||'completed-command'
      tool(trace,'命令',b.command,key)
      if(b.exit_code===0 && trace.pending.has(key)) s.test=true
      trace.pending.delete(key)
    } else inc(trace.tools,({FileChange:'编辑文件',ImageView:'查看图片',WebSearch:'网页检索'})[type]||clean(b.tool)||'代理协作')
    if(b.status==='failed'||b.exit_code>0) trace.fails++
  } else if(x.type==='event_msg' && p.type==='task_started') {
    s.turns++;s.test=false;s.open=true
  } else if(x.type==='event_msg' && p.type==='task_complete') {
    addStory(s,p.last_agent_message||s.final);s.final='';s.open=false
  } else if(x.type==='event_msg' && p.type==='turn_aborted') {
    s.open=false;s.aborted=true
  } else if(x.type==='token_usage_record') {
    if(p.model) inc(s.models,clean(p.model,46))
  } else if(x.type==='response_item') {
    if(p.type==='message' && p.role==='assistant' && p.phase==='final_answer') {
      s.final=p.content?.map(b=>b.text).join(' ')
    } else if(s.items) return
    else if(['function_call','custom_tool_call'].includes(p.type)) {
      const js=p.input||''
      const nested=p.name==='exec' ? [...js.matchAll(/\btools\.([\w]+)\s*\(/g)] : []
      if(nested.length) for(const m of nested) tool(s,m[1],js,p.call_id)
      else tool(s,p.name,p.arguments||js,p.call_id,p.namespace)
    } else if(['function_call_output','custom_tool_call_output'].includes(p.type)) output(s,p.call_id,p.output)
    else return
  } else return
  s.active=true
  s.minutes.add(Math.floor(t/60000))
}
export async function readSessionsByDay(meta,start,end) {
  const sessions=new Map()
  let header
  let useItems=false
  const lo=new Date(start).toISOString().slice(0,10), hi=new Date(end-1).toISOString().slice(0,10)
  const bad=await readLines(meta.path,h=>{
    if(meta.agent==='claude') return /"type":\s*"(assistant|user)"/.test(h)
    if(h.includes('"session_meta"')) return true
    if(useItems && /"(?:function_call|custom_tool_call)(?:_output)?"/.test(h)) return false
    const day=h.slice(14,24)
    if(day[4]==='-' && (day<lo||day>hi)) return false
    if(h.includes('"item_completed"')) return /"(CommandExecution|McpToolCall|FileChange|WebSearch|ImageView|CollabAgentToolCall)"/.test(h)
    return /"(task_started|task_complete|turn_aborted|token_usage_record|custom_tool_call(?:_output)?|function_call(?:_output)?|message)"/.test(h) && !/"role":"(?:developer|user)"/.test(h)
  },x=>{
    if(x.type==='session_meta') {header=x;return}
    const t=Date.parse(x.timestamp)
    if(!(t>=start&&t<end)) return
    const k=dateKey(new Date(t))
    if(!sessions.has(k)) {
      const s=session(meta)
      if(header) event(s,header,start,end)
      sessions.set(k,s)
    }
    const s=sessions.get(k)
    event(s,x,start,end)
    if(s.items) useItems=true
  })
  for(const s of sessions.values()) finishSession(s)
  return {sessions,bad}
}
function finishSession(s) {
  if(s.items) for(const k of ['tools','plugins','mcp','skills','fails']) s[k]=s.items[k]
  if(s.final && !s.open) addStory(s,s.final)
  if(s.active && !s.sub && (s.open || s.aborted && !s.stories.length))
    s.stories.push({kind:'记录',status:s.open?'进行中':'尝试',text:s.open?'本日有尚未返回结论的会话':'本次会话中断，未记录完成结论'})
}
export async function readSession(meta,start,end) {
  const {sessions,bad}=await readSessionsByDay(meta,start,end)
  const s=sessions.values().next().value||session(meta)
  s.bad=bad
  return s
}

export function projects(sessions) {
  const active=sessions.filter(s=>s.active),ids=new Map(active.map(s=>[s.id,s]))
  const byPath=new Map()
  for(const s of active) {
    let root=s
    const visited=new Set()
    while(root.parent && ids.has(root.parent) && !visited.has(root.id)) {
      visited.add(root.id)
      root=ids.get(root.parent)
    }
    const key=root.cwd||s.cwd||''
    if(!byPath.has(key)) byPath.set(key,{stories:new Map(),minutes:new Set(),unknown:!key})
    const p=byPath.get(key)
    for(const m of s.minutes) p.minutes.add(m)
    for(const item of s.stories) {
      const prior=p.stories.get(item.text)
      if(prior?.status==='有测试记录' && item.status==='报告完成') continue
      p.stories.set(item.text,item)
    }
  }
  const types=new Map()
  let reported=0,tests=0,fixes=0,pending=0,focus=0,count=0,advanced=0
  for(const p of byPath.values()) {
    if(!p.unknown) {count++;focus=Math.max(focus,p.minutes.size)}
    let hasProgress=false
    for(const item of p.stories.values()) {
      inc(types,item.kind)
      if(['有测试记录','报告完成'].includes(item.status)) {
        reported++;hasProgress=true
        if(item.kind==='修复') fixes++
        if(item.status==='有测试记录') tests++
      }
      if(item.status==='待跟进') pending++
    }
    if(hasProgress && !p.unknown) advanced++
  }
  return {count,advanced,focus,reported,tests,fixes,pending,types:Object.fromEntries(types)}
}
