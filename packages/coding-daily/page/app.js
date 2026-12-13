(() => {
  const $=id=>document.getElementById(id),bridge=globalThis.magpie
  const Period=globalThis.CodingDailyPeriod
  const {key,range,shift,list}=Period
  const today=()=>key(new Date())
  function fit() {
    const area=$('preview'),picture=$('paper')
    if(picture.hidden) return
    const available=Math.max(80,area.clientHeight-28)
    const width=Math.max(80,area.clientWidth-28)
    const full=Math.min(940,width)
    picture.style.width=Math.floor(area.classList.contains('large')?Math.max(full,Math.min(920,width*1.35)):Math.min(full,available*picture.width/picture.height))+'px'
  }
  const zoom=()=>{$('preview').classList.toggle('large');fit()}
  $('paper').onclick=zoom
  $('paper').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();zoom()}}
  new ResizeObserver(fit).observe($('preview'))
  addEventListener('resize',fit)
  const msg=t=>$('state').textContent=t
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const reports=new Map(),costs=new Map()
  const {rules,ranks,short,money,fmt}=DailyModel
  let data,theme='game',span='day',anchor=today(),seq=0,running=null,lastWrite=0
  function paragraph(parent,txt) {
    const p=document.createElement('p');p.textContent=txt;parent.appendChild(p)
  }
  paragraph($('rules'),ranks.map(([score,name],i)=>(i+1)+' 级 '+name+' ≥ '+score+' 分').join('  /  '))
  for(const r of rules) paragraph($('rules'),r.name+'门槛 → 分值 · '+r.steps.map(([n,v])=>short(n)+'→'+v).join('  '))
  const reportDay=d=>reports.get('day/'+d+'/'+d)
  function switches(id,prop,selected) {
    for(const button of $(id).children) button.setAttribute('aria-pressed',button.dataset[prop]===selected)
  }
  function render() {
    if(!data) return
    const v=DailyModel.prepare(data)
    const {width,height}=Press.render($('paper'),v,theme)
    $('blank').hidden=true
    $('paper').hidden=false
    fit()
    $('paper').setAttribute('aria-label',[v.title,v.caption,v.motto,v.insight,v.story,v.finance.summary,...v.tags.map(t=>t.name+'，'+t.why)].join('。').replace(/。+/g,'。'))
    $('rank').textContent=v.level?v.level+' 级 · '+v.title:v.title
    $('pixels').textContent=width+' × '+height+' px · PNG'
    $('totals').replaceChildren()
    const f=v.finance
    for(const [label,val] of [['估算成本',money(f.cost)],['单次均价',f.unit],['项目推进率',f.ratio]]){
      const row=document.createElement('div')
      row.textContent=label
      const number=document.createElement('strong')
      number.textContent=val;row.appendChild(number);$('totals').appendChild(row)
    }
    $('accounting').textContent=data.costPending?'读取计价数据…':f.summary+f.outcome
    $('badgeCount').textContent='勋章收藏 · '+v.tags.length+' / '+v.badges.length
    $('badgeList').replaceChildren()
    paragraph($('badgeList'),'按铜、银、金三档解锁。每期独立计算。')
    for(const b of v.badges){
      const row=document.createElement('div')
      row.className='badge tier'+b.tier
      const heading=document.createElement('strong')
      heading.textContent=b.name+' · '+['未解锁','铜章','银章','金章'][b.tier]
      row.appendChild(heading)
      if(b.tier) paragraph(row,b.why)
      paragraph(row,b.steps.join(' / ')+' '+b.unit+' · '+b.next)
      $('badgeList').appendChild(row)
    }
    $('copy').disabled=!bridge?.image?.copy||data.costPending
    $('save').disabled=!bridge?.image?.save||data.costPending
  }
  function show(report) {
    data=report
    $('coverage').replaceChildren()
    const {work:w,gateway:g}=data
    const view=DailyModel.prepare(data)
    const notes=[...data.warnings]
    $('more').replaceChildren()
    for(const note of [view.story,view.insight,view.trend,...view.lines.map(([label,val])=>label+' · '+val)]) if(note) paragraph($('more'),note)
    if(data.yesterday) notes.push('前一天有 '+data.yesterday.staff+' 名 AI 员工，涉及 '+data.yesterday.projects+' 个项目。')
    if(w) notes.push('会话覆盖 '+w.minutes+' 个活动分钟。识别到 '+w.fails+' 次工具执行失败。')
    if(g) notes.push(g.providers+' 个供应商，'+(g.handoffs||0)+' 次中间转交。'+(g.median?'成功请求耗时中位数 '+(g.median/1000).toFixed(1)+' 秒。':''))
    for(const note of notes) paragraph($('coverage'),note)
    $('demo').textContent=data.demo?'返回报告':'浏览样刊'
    $('breakdown').hidden=!data.daily?.length
    $('rows').replaceChildren()
    if(data.daily?.length) {
      paragraph($('rows'),'点日期查看当天 · 员工 / 项目 / 请求')
      for(const d of data.daily) {
        const button=document.createElement('button')
        for(const val of [d.date.slice(5),fmt(d.staff)+' 人',fmt(d.projects)+' 项',fmt(d.calls)+' 次']) {
          const cell=document.createElement('span');cell.textContent=val;button.appendChild(cell)
        }
        button.onclick=()=>go(d.date,'day')
        $('rows').appendChild(button)
      }
    }
    render()
    msg(data.demo?'演示数据 · 仅作展示':new Date(data.generated).toLocaleTimeString('zh-CN')+' 更新'+(data.warnings.length?' · 部分数据缺失':' · 公开版'))
  }
  function readBundle() {
    return new Promise(resolve=>{
      const node=document.createElement('script')
      node.src='edition.js?v='+Date.now()
      node.onload=node.onerror=()=>{
        node.remove()
        const got=globalThis.DailyEdition
        globalThis.DailyEdition=null
        resolve(got?.schema===5 && got.reports?got:null)
      }
      document.head.appendChild(node)
    })
  }
  function accept(bundle) {
    for(const r of bundle.reports) {
      reports.set(r.id,{...r,generated:bundle.generated})
      costs.delete(r.id)
    }
  }
  async function scan(day) {
    if(Date.now()-lastWrite<1100) await sleep(1100-Date.now()+lastWrite)
    const options=await bridge.options.get()
    const refresh=Date.now()
    lastWrite=refresh
    await bridge.options.set({...options,date:day,refresh})
    const until=Date.now()+90000
    while(Date.now()<until) {
      await sleep(Date.now()-refresh<5000?275:700)
      const bundle=await readBundle()
      if(bundle?.refresh===refresh) {accept(bundle);return}
    }
    throw Error('未收到本机汇总，请刷新重试。')
  }
  async function ensure(day,id,force,turn) {
    while(running) {
      await running.catch(()=>{})
      if(seq!==turn) return
    }
    if(!force && reports.has(id)) return
    running=scan(day)
    try {await running} finally {running=null}
  }
  async function loadCost(r,turn) {
    const {id,from,to,span}=r
    const args={date:to,tz:Intl.DateTimeFormat().resolvedOptions().timeZone}
    if(span!=='day') args.from=from
    const result=await bridge.read('usage:day',args).catch(()=>null)
    if(seq!==turn) return
    const valid=result?.date===to && (span==='day'||result.from===from)
    const unpriced=valid?Number(result.unpriced)||0:0
    const info=valid?{cost:result.cost,unpriced,pricedCalls:Math.max(0,result.calls-unpriced)}:{cost:null}
    if(valid) costs.set(id,info)
    if(data?.id===id) {
      Object.assign(data,info,{costPending:false})
      render()
      if(!valid) msg('未取得当期成本')
    }
  }
  function title(r) {
    const [y,m,d]=r.from.split('-')
    if(r.span==='day') return +m+' 月 '+ +d+' 日 · 周'+'日一二三四五六'[Period.parse(r.from).getDay()]
    return r.span==='month'?y+' 年 '+ +m+' 月':r.from.slice(5).replace('-','/')+' – '+r.to.slice(5).replace('-','/')
  }
  function controls(r) {
    $('menu').hidden=true;$('period').setAttribute('aria-expanded','false')
    $('date').max=today();$('date').value=anchor
    $('period').textContent=title(r)
    $('period').title=r.from+' 至 '+r.to
    $('next').disabled=r.to>=today()
    $('today').textContent=({day:'今天',week:'本周',month:'本月'})[span]
    switches('spans','span',span)
  }
  async function go(day,newSpan=span,force=false) {
    const turn=++seq
    $('preview').classList.remove('large')
    $('preview').scrollTop=0
    anchor=day;span=newSpan
    const r=range(day,span,today())
    controls(r)
    try {
      if(force||!reports.has(r.id)) {
        data=null
        $('save').disabled=$('copy').disabled=true
        $('paper').hidden=true;$('blank').hidden=false
        $('blank').textContent='正在整理本月数据，完成后可直接切换日、周、月…'
        $('more').replaceChildren();$('coverage').replaceChildren();$('totals').replaceChildren();$('badgeList').replaceChildren();$('badgeCount').textContent='勋章收藏';$('accounting').textContent=$('pixels').textContent=''
        $('breakdown').hidden=true;$('rank').textContent='生成经营报告'
        msg('正在读取本机记录…')
        await ensure(day,r.id,force,turn)
      }
      if(turn!==seq) return
      const report=reports.get(r.id)
      if(!report) throw Error('该周期暂未生成，请刷新重试。')
      const daily=span==='day'?[]:list(r.from,r.to).map(date=>{
        const row=reportDay(date),w=row?.work,g=row?.gateway
        return {date,staff:w?w.agents+w.sub:null,projects:w?.projects.count,calls:g?.calls,hours:g?.hours,tokens:g?g.input+g.output:null}
      })
      show({...report,...costs.get(r.id),costPending:!costs.has(r.id),daily})
      if(!costs.has(r.id)) {
        $('save').disabled=$('copy').disabled=true
        await loadCost(r,turn)
      }
    } catch(e) {
      if(turn!==seq) return
      $('blank').hidden=false;$('blank').textContent=String(e.message||e)
      msg('读取未完成')
    }
  }
  $('prev').onclick=()=>go(shift(range(anchor,span).from,-1))
  $('next').onclick=()=>go(shift(range(anchor,span).to,1))
  $('today').onclick=()=>go(today())
  $('refresh').onclick=()=>go(anchor,span,true)
  $('date').onchange=e=>{if(e.target.validity.valid&&e.target.value)go(e.target.value)}
  $('spans').onclick=e=>{
    if(!e.target.dataset.span) return
    const r=range(anchor,span)
    go(r.to===today()?today():anchor,e.target.dataset.span)
  }
  $('period').onclick=()=>{
    $('menu').hidden=!$('menu').hidden
    $('period').setAttribute('aria-expanded',!$('menu').hidden)
    if($('menu').hidden)return
    $('choices').replaceChildren()
    let d=today()
    for(let i=0;i<(span==='day'?45:18);i++){
      const r=range(d,span)
      const b=document.createElement('button')
      b.textContent=title(r)
      b.setAttribute('aria-current',r.id===range(anchor,span).id)
      b.onclick=()=>go(r.to)
      $('choices').appendChild(b)
      d=shift(r.from,-1)
    }
  }
  function dismiss() {$('menu').hidden=true;$('period').setAttribute('aria-expanded','false')}
  document.addEventListener('click',e=>{if(!e.target.closest('.picker')) dismiss()})
  document.addEventListener('keydown',e=>{if(e.key==='Escape') dismiss()})
  $('themes').onclick=e=>{
    const b=e.target.closest('[data-theme]')
    if(!b) return
    theme=b.dataset.theme;switches('themes','theme',theme);render()
  }
  function demo() {seq++;show({...DailySample,id:'demo',span:'day'})}
  $('demo').onclick=()=>data?.demo?go(anchor):demo()
  async function send(action) {
    const target=$(action)
    target.disabled=true
    const file='coding-'+data.span+'-'+data.date+'-'+theme+(data.demo?'-demo':'')+'-public.png'
    try {
      const blob=await new Promise((ok,no)=>$('paper').toBlob(b=>b?ok(b):no(Error('图片生成失败')),'image/png'))
      if(action==='save') {
        const result=await bridge.image.save(blob,file)
        msg(result?.path?'已保存到 '+result.path:'保存窗口已关闭')
      } else {await bridge.image.copy(blob);msg('长图已复制')}
    } catch(e) {msg('导出失败 · '+String(e.message||e))}
    finally {target.disabled=!data}
  }
  for(const k of ['copy','save']) $(k).onclick=()=>send(k)
  if(!bridge) {
    controls(range(anchor,span));demo()
    for(const el of document.querySelectorAll('header button,#demo')) el.disabled=true
    return
  }
  bridge.ready.then(async()=>{
    const saved=await readBundle()
    if(seq) return
    if(saved && Date.now()-saved.generated<900000) accept(saved)
    await go(today())
  }).catch(()=>msg('Magpie 页面连接失败'))
})()
