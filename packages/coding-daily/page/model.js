(() => {
  const ranks=[
    [0,'一人公司'],[18,'车库创业队'],[32,'明星创业公司'],[48,'独角兽'],
    [64,'互联网大厂'],[80,'中国 500 强'],[94,'世界 500 强']
  ]
  const rules=[
    {name:'团队',max:40,steps:[[1,6],[2,12],[4,18],[8,24],[16,30],[32,36],[64,40]]},
    {name:'项目',max:35,steps:[[1,5],[2,10],[3,15],[5,20],[8,25],[12,30],[20,35]]},
    {name:'算力',max:25,steps:[[1e5,4],[5e5,7],[1e6,10],[3e6,14],[8e6,18],[15e6,22],[30e6,25]]}
  ]
  const fmt=n=>n==null?'—':n.toLocaleString('en-US')
  const short=n=>n==null?'—':n>=1e9?+(n/1e9).toFixed(2)+'B':n>=1e6?+(n/1e6).toFixed(1)+'M':n>=1e3?+(n/1e3).toFixed(1)+'K':fmt(n)
  const pct=(a,b)=>b?Math.round(a/b*100)+'%':'—'
  function assess(x) {
    const w=x.work,g=x.gateway,p=w?.projects
    const staff=w?w.agents+w.sub:null
    const tokens=g?.calls>0 && Number.isFinite(g.input) && Number.isFinite(g.output)
      && g.input>=0 && g.output>=0?g.input+g.output:null
    const values=[staff,p?.count,tokens]
    const scores=rules.map((r,i)=>values[i]==null?null:r.steps.reduce((v,[at,points])=>values[i]>=at?points:v,0))
    const xp=scores.reduce((n,s)=>n+(s||0),0)
    // Coverage warnings describe the scan, not whether this period can be scored.
    const ready=values.every(Number.isFinite) && staff>0 && p.count>0
    const level=ready?ranks.filter(([min])=>xp>=min).length:0
    const title=level?ranks[level-1][1]:!w||!g?'等待情报':staff?'自由行动':'休整日'
    const floor=ranks[level-1]?.[0]??0,nextAt=ranks[level]?.[0]
    const progress=level===ranks.length?1:level?(xp-floor)/(nextAt-floor):0
    return {staff,tokens,scores,xp,level,title,progress,next:level&&nextAt!=null?nextAt-xp:null,nextTitle:level?ranks[level]?.[1]:null}
  }
  function prepare(x) {
    const a=assess(x),w=x.work,p=w?.projects,g=x.gateway,m=x.mask
    const head=a.staff||0,n=p?.count||0
    const old=x.yesterday?.staff
    const span=x.span||'day'
    const period=({day:'当天',week:'这周',month:'本月'})[span]
    const days=x.daily||[]
    const busiest=days.filter(d=>d.calls>0).sort((a,b)=>b.calls-a.calls)[0]
    const active=days.filter(d=>d.calls||d.staff).length
    const slogan=!a.level?'留一页，给还在发生的事。':old>0 && head>=old*2 && head>=4?'昨天 '+old+' 人，今天我带了 '+head+' 名 AI 员工。'
      :a.level===7?'今天，地球已经装不下我的团队。'
      :w.sub>=8?'一个人，拉起了一支 '+head+' 人的 AI 团队。'
      :n>=4?'今天我一人分饰多角，跑了 '+n+' 个项目。'
      :w.sub?'今天有 '+w.sub+' 位 AI 分身和我并肩开工。'
      :head>1?'我和 '+head+' 位 AI 搭档一起开工。'
      :p.focus>=60?'今天，把时间留给了深度开发。':'一人，一位 AI 搭档，今天开张。'
    const motto=span==='day'?slogan:slogan.replace('今天',period)
    const badges=achievements(x,active)
    const tags=badges.filter(b=>b.tier>0)
    const peak=g?.hours?.some(Boolean)?g.hours.indexOf(Math.max(...g.hours)):null
    const peakText=peak==null?'':(peak<10?'0':'')+peak+':00 起的一小时最忙，处理了本期 '+pct(g.hours[peak],g.calls)+' 的网关请求。'
    const story=p?.reported?'助手报告了 '+p.reported+' 项进展'+(p.fixes?'，包括 '+p.fixes+' 项修复':'')+(p.pending?'。另有 '+p.pending+' 条待跟进。':'。'):w?.edits?'团队留下了 '+w.edits+' 条文件编辑记录。':''
    const insight=n>=2 && w.minutes>0 && p.focus>0?period+'跑了 '+n+' 个项目。最忙的那个，覆盖了 '+pct(p.focus,w.minutes)+' 的活跃时段。':peakText
    const lines=[]
    if(w) {
      lines.push(['阵容',w.agents+' 主力  +  '+w.sub+' 子代理   /   '+w.main+' 主会话'])
      lines.push(['装备',[w.plugins?w.plugins+' 插件':'',w.skills?w.skills+' 技能':'',w.mcp?w.mcp+' MCP':'',w.actions?fmt(w.actions)+' 次操作':''].filter(Boolean).join('   ·   ')||'无可识别调用'])
    }
    if(g?.calls) {
      lines.push(['主力模型',(g.model||'未公开')+'   /   共 '+g.modelCount+' 种模型'])
      lines.push(['常用路由',g.route?g.route+'   ·   占分组请求 '+pct(g.routeCalls,g.routed):'未记录路由组'])
      lines.push(['网关',fmt(g.calls)+' 请求   ·   '+g.failed+' 失败   ·   '+g.cancel+' 取消'])
      if(g.failed) lines.push(['高频异常',(g.error||'未分类')+' '+fmt(g.errorCount)+' 次   /   重试恢复 '+g.recovered+' 次'])
      lines.push(['Token','入 '+short(g.input)+'   ·   出 '+short(g.output)+'   ·   缓存 '+short(g.cache)])
    }
    if(m) lines.push(['脱敏',(m.masked!=null?fmt(m.masked)+' 次命中':'')+(m.n!=null?'   /   '+fmt(m.n)+' 处替换':'')])
    const trend=busiest?active+' 天有活动。'+busiest.date.slice(5).replace('-',' 月 ')+' 日最忙，处理了 '+fmt(busiest.calls)+' 次请求。':''
    return {...a,span,from:x.from||x.date,period,days,slots:g?.slots,hours:g?.hours,trend,finance:finance(x),date:x.date,demo:x.demo,motto,badges,tags,story,insight,peakText,lines,values:[a.staff,n||null,a.tokens],
      warnings:x.warnings||[],caption:a.level?(a.next?'升级还差 '+a.next+' 分':'已达最高等级'):'数据不足，暂停评级'}
  }
  const money=n=>Number.isFinite(n)?'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'未计价'
  function finance(x) {
    const p=x.work?.projects
    const priced=x.pricedCalls
    const cost=Number.isFinite(x.cost) && priced>0?x.cost:null
    const average=cost==null?null:cost/priced
    const unit=average==null?'—':'$'+average.toFixed(average<.01?4:3)
    const ratio=p?.count && Number.isFinite(p.advanced)?pct(p.advanced,p.count):'—'
    const summary=cost==null?'本期没有可计价的请求。'
      :'Magpie 已计价 '+fmt(priced)+' 次'+(x.unpriced?'，另有 '+fmt(x.unpriced)+' 次未定价。':'。')
    const outcome=ratio==='—'?'未取得可判断进展的项目记录。'
      :p.count+' 个活跃项目中，'+p.advanced+' 个有会话报告了进展。'
    return {cost,priced,average,unit,ratio,summary,outcome}
  }
  function achievements(x,active) {
    const w=x.work,p=w?.projects,g=x.gateway,m=x.mask
    const catalog=[]
    function add(icon,name,n,steps,unit,why) {
      const tier=steps.filter(at=>n!=null && n>=at).length
      const target=steps[tier]
      const next=target==null?'已达金章':n==null?'暂无数据':'还差 '+fmt(target-n)+' '+unit
      catalog.push({icon,name,n,tier,unit,steps,next,why})
    }
    add('crown','分身指挥官',w?.sub,[1,8,32],'个子代理',fmt(w?.sub)+' 个 AI 分身出动')
    add('flag','多线操盘手',p?.count,[2,5,10],'个项目',fmt(p?.count)+' 个项目留下足迹')
    add('bolt','逆风翻盘',g?.recovered,[1,10,50],'次恢复',fmt(g?.recovered)+' 次请求重试成功')
    add('wrench','修复先锋',p?.fixes,[1,3,8],'项修复','助手报告修复 '+fmt(p?.fixes)+' 项')
    add('shield','隐私守门员',m?.masked,[10,100,1000],'次脱敏',fmt(m?.masked)+' 次请求触发脱敏')
    add('book','情报猎人',w?.searches,[3,15,50],'次检索',fmt(w?.searches)+' 次网页检索')
    add('gem','技能收藏家',w?.skills,[3,6,12],'种技能','使用了 '+fmt(w?.skills)+' 种技能')
    add('target','深潜专家',p?.focus,[30,90,240],'个活跃分钟','单项目活跃 '+fmt(p?.focus)+' 分钟')
    add('rocket','项目推进官',p?.advanced,[1,3,6],'个有进展的项目',fmt(p?.advanced)+' 个项目报告进展')
    add('chip','模型调度员',g?.modelCount,[2,5,10],'种模型','用到 '+fmt(g?.modelCount)+' 种模型')
    add('lab','质量把关人',p?.tests,[1,3,6],'条测试记录',fmt(p?.tests)+' 条进展有测试记录')
    add('map','工具联络官',w?.mcp,[2,4,8],'个 MCP 服务','调用 '+fmt(w?.mcp)+' 个 MCP 服务')
    if(x.span==='week'||x.span==='month') add('star','常驻合伙人',active,x.span==='week'?[3,5,7]:[5,12,20],'个活跃日',active+' 天有团队活动')
    return catalog
  }
  globalThis.DailyModel={assess,prepare,finance,rules,ranks,fmt,short,money}
})()
