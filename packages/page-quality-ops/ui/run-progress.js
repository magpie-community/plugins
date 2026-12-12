import {api} from './api.js';

export function runProgress(root){
  const label=root.querySelector('[data-progress-label]');
  const value=root.querySelector('[data-progress-value]');
  const track=root.querySelector('[role=progressbar]');
  let cursor=null,pending=null,keepUntil=0;
  function paint(state,caption,percent,detail=''){
    root.dataset.state=state;label.textContent=caption;value.textContent=`${percent}%`;
    root.title=detail||caption;track.setAttribute('aria-valuenow',percent);
    track.setAttribute('aria-valuetext',detail||caption);
    track.style.setProperty('--run-width',`${percent}%`);
  }
  async function update(){
    const info=await api.get('run-progress'+(cursor===null?'':`?after=${cursor}`));
    cursor=info.start;
    if(!info.total){if(Date.now()>=keepUntil)paint('idle','待检测',0);return;}
    const done=info.finished===info.total;
    const partial=info.stage?.items>0?info.stage.completed/info.stage.items:0;
    const percent=Math.floor(100*(info.finished+partial)/info.total);
    const summary=[`${info.finished}/${info.total}`,info.skip?`跳过 ${info.skip}`:'',info.resting?`静置 ${info.resting}`:'',info.stopped?`中止 ${info.stopped}`:''].filter(Boolean).join(' · ');
    let caption=done?'已结束':info.running?'检测中':'排队中';
    if(info.running===1){
      const stage=info.stage;
      const title={probe:'门票探针',candy:'糖果题',html:'HTML 检测'}[stage?.item];
      caption=title?`${title} · ${Math.max(0,Math.floor((Date.now()-stage.reserved_at)/1000))} 秒`:'检测准备中';
    }
    paint(done?'complete':'running',`${caption} ${summary}`,percent,`${caption} ${summary} · 排队 ${info.queued} · 执行 ${info.running}`);
    if(done){cursor=info.latest;keepUntil=Date.now()+6000;}
  }
  function poll(){
    if(!pending)pending=update().finally(()=>pending=null);
    return pending;
  }
  setInterval(()=>{if(api.connected && !document.hidden && !root.closest('[hidden]'))void poll().catch(()=>{label.textContent='进度待读取';});},850);
  return {poll};
}
