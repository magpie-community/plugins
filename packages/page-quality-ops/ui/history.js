import { api } from './api.js';
import { playRefresh } from './refresh-v2.js';
import { create, qualityBadge, routeBadge, setupHistoryCalendar } from './appearance.js';
import { invoke,localStamp,localDayBounds,names,evidenceText } from './view.js';

const origins={manual:'手动单测',batch:'分组及批量',scheduled:'自动检测',event:'事件触发'};
const methodLabels={probe:'探针',candy:'糖果题',html:'HTML'};

function timeCell(timestamp){
  const stamp=localStamp(timestamp),time=create('time','qo-log-stamp',`${stamp.date} ${stamp.time}`);
  time.dateTime=new Date(timestamp).toISOString();
  const cell=create('td','qo-log-time');cell.append(time);return cell;
}

async function releaseDeleteIcon(icon){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const from=getComputedStyle(icon).transform;
  const animation=icon.animate([{transform:from},{transform:'scale(1.045)',offset:.68},{transform:'scale(1)'}],{duration:210,easing:'ease-out'});
  await animation.finished.catch(()=>{});
}

export function historyPanel(view,prefix,remove,gallery) {
  const detail=prefix==='detail',panel=document.querySelector(detail?'[data-account-detail]':'#qo-history');
  const el=key=>panel.querySelector(`[data-${prefix}-${key}]`);
  const rows=panel.querySelector(detail?'[data-detail-rows]':'[data-history]');
  const pickAll=panel.querySelector('[data-history-select-all]'),drop=panel.querySelector('[data-delete-selected]');
  const selected=new Set(),filters=new Map(),group=panel.querySelector('[data-outcome-filters]');
  const scope=panel.querySelector('[data-history-account]'),date=panel.querySelector('[data-history-date]'),captures=panel.querySelector('[data-detail-captures]');
  const source=panel.querySelector('[data-history-source]');
  const pendingRows=panel.querySelector('[data-history-pending]'),pendingSummary=panel.querySelector('[data-history-pending-summary]');
  let page=1,sequence=0,visibleIds=[],accountOptions='',lastRead=0;
  const reset=()=>{selected.clear();page=1;return render();};
  for(const type of detail?['pass','fail','limit','skip','unknown']:['pass','fail','limit','skip','unknown','html']) {
    const control=create('label','qo-filter cursor-interaction');control.dataset.tone=['pass','fail','limit'].includes(type) ? type:'neutral';
    const checkbox=create('input');checkbox.type='checkbox';checkbox.checked=true;checkbox.onchange=invoke(reset);
    control.append(checkbox,document.createTextNode(names[type]));group.insertBefore(control,captures?.parentElement??null);filters.set(type,checkbox);
  }
  if(scope) scope.onchange=invoke(reset);
  if(source)source.onchange=invoke(reset);
  const search=panel.querySelector('[data-history-search]');
  if(search)search.oninput=invoke(reset);
  if(date){setupHistoryCalendar(date);date.onchange=invoke(reset);}
  if(captures) captures.onchange=invoke(reset);
  const refresh=panel.querySelector('[data-history-refresh]');
  if(refresh)refresh.onclick=invoke(async()=>{
    playRefresh(refresh);
    refresh.disabled=true;
    try {await render();} finally {refresh.disabled=false;}
  });
  const setPage=next=>{page=Math.max(1,Number(next)||1);return render();};
  el('prev').onclick=invoke(()=>setPage(page-1));el('next').onclick=invoke(()=>setPage(page+1));el('jump').onchange=invoke(()=>setPage(el('jump').valueAsNumber));el('size').onchange=invoke(()=>setPage(1));
  function sync(){const count=selected.size;pickAll.checked=!!visibleIds.length && visibleIds.every(id=>selected.has(id));pickAll.indeterminate=!pickAll.checked&&visibleIds.some(id=>selected.has(id));drop.disabled=!count;
    panel.querySelector('[data-history-selection]').textContent=count?`已选 ${count} 条`:'';
    for(const box of rows.querySelectorAll('input[data-record]')) box.checked=selected.has(box.dataset.record);
  }
  pickAll.onchange=()=>{for(const id of visibleIds) if(pickAll.checked) selected.add(id);else selected.delete(id);sync();};
  drop.onclick=invoke(async()=>{const ids=[...selected];await remove('history',ids,detail ? view.detail:null,`已删除 ${ids.length} 条测试记录。`);selected.clear();await render();});
  function renderPending(result){
    const jobs=result.pending??[];
    const waiting=result.waitingRechecks??[];
    const counts=[[result.pendingTotal??0,jobs,'未完成'],[result.waitingRecheckTotal??0,waiting,'待复测']];
    const text=counts.filter(([total])=>total>0).map(([total,items,name])=>`${name} ${total} 项${items.length<total?`（显示前 ${items.length} 项）`:''}`).join(' · ');
    if(pendingSummary.textContent!==text)pendingSummary.textContent=text;
    pendingSummary.hidden=!text;
    pendingRows.replaceChildren(...[...jobs,...waiting.map(recheck=>({...recheck,state:'recheck',limitRecheck:true}))].map(job=>{
      const row=create('tr');row.dataset.pendingState=job.wait??job.state;
      const time=timeCell(job.run_at),label=create('td','qo-log-name',job.label);
      const timeLabel=job.state==='recheck' ? job.resting?'静置结束时间':job.restUntil?'静置已结束':'限流保护开始时间' : job.wait?'最早可开始':null;
      const evidence=create('td','qo-log-evidence');
      const status=create('span','qo-job-status',job.state==='recheck'?'待复测':job.state==='running'?'正在检测':job.wait==='rest'?'等待静置结束':job.wait==='scheduled'?'等待计划时间':'排队中');
      const method=job.item?names[job.item]:job.methods.map(item=>names[item]).filter(Boolean).join(' + ');
      evidence.append(status,create('small','qo-last-quality',[method,job.limitRecheck?'限流后复测':origins[job.source]].filter(Boolean).join(' · ')));
      if(timeLabel)evidence.append(create('small','qo-last-quality',timeLabel));
      if(job.state==='recheck')evidence.append(create('small','qo-last-quality',job.resting?'静置结束后重新检查':'等待检测条件满足'));
      row.append(create('td','qo-log-check'),time,label,evidence,create('td','qo-log-state'),create('td','qo-log-route'),create('td','qo-log-delete'));
      return row;
    }));
  }
  async function render(){
    if(detail&&!view.detail || !view.data)return;
    lastRead=Date.now();
    const request=++sequence, key=detail?view.detail:scope?.value;
    if(scope){
      const options=view.data.accounts.map(row=>[row.label,row.accountKey]),signature=JSON.stringify(options);
      if(signature!==accountOptions){
        accountOptions=signature;
        scope.replaceChildren(new Option('全部账号',''),...options.map(([label,id])=>new Option(label,id)));
        scope.value=options.some(([,id])=>id===key)?key:'';
      }
    }
    const params=new URLSearchParams({page:String(page),pageSize:el('size').value,categories:[...filters].filter(([,box])=>box.checked).map(([type])=>type).join(','),includeHtml:String(!!captures?.checked)});
    const accountKey=detail?key:scope?.value;
    if(accountKey) params.set('accountKey',accountKey);
    if(pendingRows)params.set('pending','true');
    if(source?.value)params.set('source',source.value);
    if(search?.value.trim())params.set('search',search.value.trim());
    if(date?.value){const [start,end]=localDayBounds(date.value);params.set('fromMs',start);params.set('toMs',end);}
    const result=await api.get(`history?${params}`);
    const images=detail && captures?.checked ? (await api.get(`pictures?accountKey=${key}`)).items:[];
    if(request!==sequence || rows.querySelector('.qo-record-delete:is(:active,[data-releasing])'))return;
    const index=new Map(images.map(row=>[row.run_id,row]));
    visibleIds=result.items.filter(row=>!row.standalone_picture).map(row=>row.run_id);
    const rendered=result.items.map(record=>{
      const tr=create('tr'),pick=create('td','qo-log-check'),box=create('input');box.type='checkbox';box.dataset.record=record.run_id;box.setAttribute('aria-label',`选择 ${record.label} 的记录`);
      box.onchange=()=>{if(box.checked)selected.add(record.run_id);else selected.delete(record.run_id);sync();};if(!record.standalone_picture)pick.append(box);
      const time=timeCell(record.finished_at);
      const method=detail?record.mode.split('+').map(item=>methodLabels[item]??item).join('+'):record.label;
      const label=create('td','qo-log-name',method),evidence=create('td','qo-log-evidence',evidenceText(record.evidence));
      const origin=origins[record.source];
      if(origin)evidence.append(create('small','qo-last-quality',origin));
      const picture=record.standalone_picture ? {picture_id:record.standalone_picture,captured_at:record.finished_at}:index.get(record.run_id);if(picture){const account=view.data.accounts.find(row=>row.accountKey===key)??{accountKey:key,label:record.label};evidence.append(gallery.thumb(account,picture.picture_id,picture.captured_at));}
      const quality=create('td','qo-log-state'),routing=create('td','qo-log-route');if(record.after_quality)quality.append(qualityBadge(record.after_quality,record.before_quality));
      if(record.after_on!==null) routing.append(routeBadge(!!record.after_on));
      if(!['none','confirmed'].includes(record.action_status))routing.append(create('small','qo-muted',names[record.action_status]??record.action_status));
      const actions=create('td','qo-log-delete'),button=create('button','qo-record-delete cursor-interaction');button.setAttribute('aria-label','删除这条测试记录');
      const icon=create('span','qo-record-delete-icon'),disc=create('span','qo-record-delete-disc');icon.setAttribute('aria-hidden','true');icon.append(disc,create('span','qo-record-delete-mark'));button.append(icon);
      button.onclick=invoke(async()=>{
        if(button.disabled)return;
        button.disabled=true;
        try{
          button.dataset.releasing='';
          try{await releaseDeleteIcon(disc);}finally{delete button.dataset.releasing;}
          await remove('history',[record.run_id],detail?key:null,'已删除 1 条测试记录。');selected.delete(record.run_id);await render();
        }finally{button.disabled=false;}
      });
      if(!record.standalone_picture)actions.append(button);
      tr.append(pick,time,label,evidence,quality,routing,actions);return tr;
    });
    rows.replaceChildren(...rendered);page=result.page;
    if(pendingRows)renderPending(result);
    const pages=Math.ceil(result.total/result.pageSize);el('pages').textContent=`/ ${pages} 页`;el('jump').value=pages?page:0;el('jump').max=pages;el('jump').disabled=pages<2;
    el('range').textContent=result.total?`显示第 ${result.first} 至 ${result.last} 条，共 ${result.total} 条`:'共 0 条';el('prev').disabled=page<=1;el('next').disabled=page>=pages;
    panel.querySelector(detail?'[data-detail-empty]':'[data-history-empty]').hidden=!!(result.total || result.pendingTotal || result.waitingRecheckTotal);
    panel.querySelector(detail?'[data-detail-count]':'[data-record-count]').textContent=`${result.total} 条记录`;
    if(detail){const account=view.data.accounts.find(row=>row.accountKey===key);panel.querySelector('[data-detail-title]').textContent=account?.label??'账号记录';}
    sync();
  }
  if(pendingRows)setInterval(()=>{
    if(view.page==='history' && !document.hidden && api.connected && Date.now()-lastRead>=1800)void render().catch(()=>{});
  },2000);
  return {render,reset};
}
