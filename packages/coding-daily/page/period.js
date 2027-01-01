(() => {
  const key=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  const parse=day=>new Date(day+'T12:00:00')
  const shift=(day,n)=>{const d=parse(day);d.setDate(d.getDate()+n);return key(d)}
  const list=(from,to)=>{
    const days=[]
    for(let day=from;day<=to && days.length<50;day=shift(day,1)) days.push(day)
    return days
  }
  function range(day,span,today=key(new Date())) {
    const d=parse(day)
    if(!/^\d{4}-\d\d-\d\d$/.test(day)||key(d)!==day||day>today) throw Error('日期不可用')
    let from=day,to=day
    if(span==='week') {
      from=shift(day,-((d.getDay()+6)%7));to=shift(from,6)
    } else if(span==='month') {
      from=day.slice(0,8)+'01'
      to=key(new Date(d.getFullYear(),d.getMonth()+1,0,12))
    } else if(span!=='day') throw Error('周期不可用')
    if(to>today) to=today
    return {span,from,to,id:span+'/'+from+'/'+to}
  }
  function ranges(day,today=key(new Date())) {
    const month=range(day,'month',today)
    const lo=range(month.from,'week',today).from, hi=range(month.to,'week',today).to
    const result=new Map()
    for(const date of list(lo,hi)) for(const span of ['day','week']) {
      const item=range(date,span,today)
      result.set(item.id,item)
    }
    result.set(month.id,month)
    return [...result.values()]
  }
  globalThis.CodingDailyPeriod={key,parse,shift,list,range,ranges}
})()
