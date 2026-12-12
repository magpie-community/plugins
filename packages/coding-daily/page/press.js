(() => {
  const themes={
    game:{bg:'#fff9e8',ink:'#18224c',hint:'#434f76',accent:'#ff643d',gold:'#ffda42',light:'#fff',bar:'#5ae0b0'},
    paper:{bg:'#fcf4df',ink:'#232725',hint:'#6a5c48',accent:'#c43e24',gold:'#ffda7c',light:'#fffaf0',bar:'#ad4027'},
    minimal:{bg:'#f8fbf7',ink:'#103d36',hint:'#41655b',accent:'#148065',gold:'#ffd176',light:'#ffffff',bar:'#17987a'},
    shell:{bg:'#14172d',ink:'#ecf6ff',hint:'#b8c5e2',accent:'#ff89b8',gold:'#ffdd64',light:'#222849',bar:'#69efcf'}
  }
  const icons={
    book:['111101111','100111001','111010111','100010001','111010111','100010001','111111111','000010000'],
    gem:['001111100','010101010','100101001','111111111','010101010','001010100','000111000','000010000'],
    target:['001111100','010000010','100111001','101010101','101010101','100111001','010000010','001111100'],
    rocket:['000001111','000011001','000111001','011111110','111111100','001111000','010011000','100010000'],
    chip:['001010100','011111110','110000011','010111010','110111011','010000010','111111111','001010100'],
    lab:['001111100','000101000','000101000','001000100','010111010','011101110','111111111','011111110'],
    map:['111000111','111000111','111000111','010000010','011111110','000010000','000111000','000111000'],
    crown:['100010001','110111011','111111111','011111110','011111110','000000000','011111110'],
    bolt:['000011100','000111000','001110000','011111110','000011100','000111000','000110000','001000000'],
    flag:['011111100','011111110','011111110','011111100','010000000','010000000','010000000','111100000'],
    star:['000010000','000111000','111111111','011111110','001111100','001101100','011000110'],
    wrench:['000001001','000001011','000001111','000011110','000110000','001100000','011000000','110000000'],
    shield:['000010000','011111110','011111110','011101110','011010110','001111100','000111000','000010000']
  }
  const W=920,L=44,R=W-L,D=R-L
  const sans='"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif'
  const mono='Menlo,Consolas,'+sans
  const colors={
    game:['#e3e9f5','#c0d9fa','#80b7fb','#4688ed','#2451bd','#142369'],
    shell:['#26324a','#264958','#287477','#30a28f','#48d9ae','#abffd6'],
    paper:['#e8dfcd','#ebc5a9','#e99b77','#db7053','#bb4a31','#842c20'],
    minimal:['#e0ece5','#c2e3d2','#82cfb2','#44aa88','#11785c','#094334']
  }
  // Week = weekday × hour. Month = four-hour block × date.
  function heatmap(days,span) {
    const rows=span==='week'?7:6
    const cols=span==='week'?24:new Date(Number(days[0].date.slice(0,4)),Number(days[0].date.slice(5,7)),0).getDate()
    const cells=Array.from({length:rows},()=>Array(cols).fill(null))
    for(const d of days) {
      if(d.hours?.length!==24) continue
      if(span==='week') cells[(new Date(d.date+'T12:00:00').getDay()+6)%7]=d.hours.slice()
      else for(let r=0;r<6;r++) cells[r][Number(d.date.slice(-2))-1]=d.hours.slice(4*r,4*r+4).reduce((a,b)=>a+b,0)
    }
    return cells
  }
  function hourly(slots) {
    return Array.from({length:6},(_,m)=>Array.from({length:24},(_,h)=>slots?.[6*h+m]??null))
  }
  function render(canvas,v,style) {
    const week=v.span==='week',period=v.span!=='day'&&v.days.length>0
    const rowsOfBadges=v.tags.length>7?2:v.tags.length?1:0
    const H=rowsOfBadges===2?1164:rowsOfBadges?1076:854
    canvas.width=W*2;canvas.height=H*2
    const c=canvas.getContext('2d')
    c.setTransform(2,0,0,2,0,0)
    const t=themes[style],paper=style==='paper',shell=style==='shell',game=style==='game',minimal=style==='minimal'
    const face=paper?'"Songti SC","STSong",serif':shell?mono:sans
    const bg=game?'#fffdf7':paper?'#f9f5eb':shell?'#101627':'#fcfefc'
    const palette=colors[style],accent=shell?palette[4]:palette[4]
    const title='AI 公司'+({day:'经营日报',week:'经营周报',month:'经营月报'})[v.span]
    const date=(v.demo?'演示样刊   ':'')+(v.from===v.date?v.date.replaceAll('-','.'):v.from.replaceAll('-','.')+' – '+v.date.slice(5).replace('-','.'))
    function rect(x,y,w,h,fill,r=0) {
      c.fillStyle=fill
      if(!r) c.fillRect(x,y,w,h)
      else {c.beginPath();c.roundRect(x,y,w,h,r);c.fill()}
    }
    function text(s,x,y,size,weight=500,color=t.ink,font=sans,align='left',width=D) {
      c.font=weight+' '+size+'px '+font
      c.fillStyle=color;c.textAlign=align;c.textBaseline='middle'
      c.fillText(String(s),x,y,width)
    }
    function pixel(name,x,y,px,color) {
      const shape=icons[name]
      shape.forEach((row,j)=>[...row].forEach((ch,i)=>{
        if(ch==='1') rect(x+(i-4.5)*px,y+(j-shape.length/2)*px,px,px,color)
      }))
    }
    function gradient(x,y,dx,dy,stops) {
      const g=c.createLinearGradient(x,y,x+dx,y+dy)
      stops.forEach((s,i)=>g.addColorStop(i/(stops.length-1),s))
      return g
    }
    function medal({icon,tier},x,y) {
      const [rim,edge,shine,center,mark,ribbon]=[
        [],['#9a4727','#dd8c56','#ffe1bc','#f2ad78','#733620','#b95e3c'],
        ['#42608b','#8ea7c9','#ffffff','#d3e5fa','#2b4674','#557baa'],
        ['#ab6410','#fcb21a','#fff5b6','#ffdb52','#71340c','#db6822']
      ][tier]
      function path(points,color){
        c.beginPath()
        for(const [i,p] of points.entries()) {
          if(i) c.lineTo(...p)
          else c.moveTo(...p)
        }
        c.closePath();c.fillStyle=color;c.fill()
      }
      function disk(radius,color) {
        if(tier===1){c.beginPath();c.arc(x,y,radius,0,Math.PI*2);c.fillStyle=color;c.fill();return}
        const n=tier===3?24:6
        path(Array.from({length:n},(_,i)=>{
          const a=2*Math.PI*i/n-Math.PI/2,r=radius*(tier===3&&i%2?.87:1)
          return [x+Math.cos(a)*r,y+Math.sin(a)*r]
        }),color)
      }
      for(const side of [-1,1]) path([[x+side*9,y+22],[x+side*29,y+22],[x+side*32,y+52],[x+side*21,y+46],[x+side*11,y+55]],ribbon)
      disk(46,rim)
      disk(43,gradient(x-20,y-36,40,70,[shine,edge,shine,edge]))
      disk(33,rim);disk(31,gradient(x-15,y-28,35,62,[shine,center,edge]))
      pixel(icon,x,y,4,mark)
      if(tier===3) {
        for(const [a,b] of [[37,-25],[-37,-29]]) {
          rect(x+a-1,y+b-6,2,12,edge);rect(x+a-5,y+b-1,10,2,edge)
        }
      }
    }
    rect(0,0,W,H,bg)
    if(game) rect(0,0,W,80,t.ink)
    if(shell) for(let i=0;i<3;i++)rect(L+17*i,35,10,10,['#ff8297','#ffce67',accent][i],5)
    if(game) pixel('crown',L+19,40,4,t.gold)
    text(title,L+(shell?63:game?55:0),41,paper?38:32,800,game?'white':t.ink,face,'left',490)
    text(date,R,41,21,550,game?'#dfe7ff':t.hint,mono,'right',315)

    // The scene occupies one side of the masthead. Type and progress keep
    // their own clear space, even with a long title or a six-digit count.
    const artX=470,artY=105,artW=410,artH=207
    if(!minimal) {
      c.save()
      c.beginPath();c.roundRect(artX,artY,artW,artH,paper?3:18);c.clip()
      c.translate(artX,artY);c.scale(artW/800,artH/404)
      drawCity(c,0,v.level,style)
      c.restore()
    } else {
      text(v.level?'0'+v.level:'—',R,205,196,850,'#c7e7d8',sans,'right')
      text('LEVEL',R-243,246,25,650,accent,mono,'right')
    }
    rect(L,107,86,36,shell?'#173d3e':palette[0],8)
    text(v.level?v.level+' 级':'未评级',L+43,126,21,750,accent,sans,'center')
    if(v.level) text('规模分 '+v.xp+' / 100',L+102,126,21,550,t.hint)
    text(v.title,L,196,62,900,t.ink,face,'left',398)
    if(v.level) {
      rect(L,252,382,11,palette[0],5)
      if(v.progress) rect(L,252,382*v.progress,11,accent,5)
    }
    text(v.nextTitle?'距「'+v.nextTitle+'」还差 '+v.next+' 分':v.caption,L,293,22,550,t.hint)
    text(v.motto,L,359,31,800,t.ink,face)
    const f=v.finance
    const metrics=[['AI 员工',DailyModel.fmt(v.staff)],['活跃项目',DailyModel.fmt(v.values[1])],['Token',DailyModel.short(v.tokens)],['估算成本',f.cost==null?'—':DailyModel.money(f.cost)]]
    rect(L,401,D,111,shell?'#1b2339':paper?'#eee8da':game?'#edf2fb':'#e9f3ed',paper?2:15)
    metrics.forEach(([k,val],i)=>{
      const x=L+(i+.5)*D/4
      text(val,x,441,36,800,t.ink,shell?mono:sans,'center',185)
      text(k,x,483,20,550,t.hint,sans,'center')
    })
    const hours=v.hours||[]
    const lead=period?v.days.filter(d=>d.calls>0).sort((a,b)=>b.calls-a.calls)[0]:null
    const peak=hours.indexOf(Math.max(...hours))
    const note=lead?Number(lead.date.slice(5,7))+' 月 '+Number(lead.date.slice(-2))+' 日最忙':peak>=0&&hours[peak]?String(peak).padStart(2,'0')+':00 – '+String(peak+1).padStart(2,'0')+':00 最忙':'暂无网关请求'
    text('团队足迹',L,560,26,800,t.ink,face)
    if(!period) text('每格 10 分钟',173,561,18,500,t.hint)
    text(note,R,560,21,550,t.hint,sans,'right')
    const rows=period?heatmap(v.days,v.span):hourly(v.slots)
    const max=Math.max(1,...rows.flat().filter(Number.isFinite))
    const dx=(D-48)/rows[0].length,dy=149/rows.length
    rows.forEach((row,j)=>{
      const y=593+j*dy
      const caption=week?'一二三四五六日'[j]:period?String(j*4).padStart(2,'0')+'时':String(j*10).padStart(2,'0')+'分'
      text(caption,L,y+(dy-4)/2,week?17:16,500,t.hint)
      row.forEach((n,i)=>{
        const x=L+48+i*dx, shade=n?1+Math.round(4*Math.sqrt(n/max)):0
        if(n!=null) rect(x,y,dx-4,dy-4,palette[shade],4)
        else {c.globalAlpha=.38;rect(x,y,dx-4,dy-4,palette[0],4);c.globalAlpha=1}
        const byHour=week||!period
        if(j===0&&(byHour?i%3===0:i===0||(i+1)%5===0))
          text(byHour?String(i).padStart(2,'0')+':00':(i+1)+'',x+(dx-4)/2,761,17,500,t.hint,mono,'center')
      })
    })
    if(v.tags.length) {
      const top=816
      text('成就墙',L,top,26,800,t.ink,face)
      text('已解锁 '+v.tags.length+' / '+v.badges.length,R,top,20,550,t.hint,sans,'right')
      const perRow=Math.ceil(v.tags.length/rowsOfBadges)
      const scale=rowsOfBadges===1?.87:.72
      v.tags.forEach((badge,i)=>{
        const row=Math.floor(i/perRow),count=Math.min(perRow,v.tags.length-row*perRow)
        const x=L+(i%perRow+.5)*D/count
        const y=top+(rowsOfBadges===1?82:68)+row*133
        c.save();c.translate(x,y);c.scale(scale,scale);medal(badge,0,0);c.restore()
        text(badge.name,x,y+(rowsOfBadges===1?78:65),count>=7?19:21,700,t.ink,sans,'center',D/count-6)
      })
    }
    text('由 Magpie 插件「Coding 日报」生成',L,H-29,16,500,t.hint)
    // Avoid WebKit's mixed emoji / Latin alignment in canvas text.
    const signature='©️DemoChen'
    c.font='600 18px Arial,sans-serif'
    const signatureWidth=Math.max(123,c.measureText(signature).width)
    text(signature,R-signatureWidth,H-29,18,600,t.hint,'Arial,sans-serif','left',signatureWidth)
    return {width:canvas.width,height:canvas.height}
  }
  globalThis.Press={render,themes,heatmap,hourly}
})()
