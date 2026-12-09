let stampFormatter;

export function setDisplayTimeZone(zone=''){
  stampFormatter=new Intl.DateTimeFormat('sv-SE',{timeZone:zone||undefined,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
}

setDisplayTimeZone();

export function localStamp(time) {
  const {year,month,day,hour,minute,second}=Object.fromEntries(stampFormatter.formatToParts(time).map(({type,value})=>[type,value]));
  return {date:`${year}-${month}-${day}`,time:`${hour}:${minute}:${second}`};
}

export function localDayBounds(date){
  const day=86400000;
  const utc=Date.parse(`${date}T00:00:00Z`);
  const startOf=(target,reference)=>{
    let before=reference-2*day,after=reference+2*day;
    while(after-before>1){
      const middle=Math.floor((before+after)/2);
      if(localStamp(middle).date<target)before=middle;
      else after=middle;
    }
    return after;
  };
  const tomorrow=utc+day;
  return [startOf(date,utc),startOf(new Date(tomorrow).toISOString().slice(0,10),tomorrow)];
}
export const names={probe:'探针',candy:'糖果',html:'HTML',pass:'满血',fail:'降智',unknown:'无法判断',skip:'跳过',limit:'限流',
  quota_month_full:'30 天额度用尽',
  correct:'通过',incorrect:'答错',known_baseline_missing:'缺少门票基线',probe_unavailable:'无法判定',
  ticket_header_not_exposed:'Magpie 未透传门票响应头',baseline_missing:'缺少门票基线',new_ticket:'上游返回新门票',same_ticket:'门票未变化',
  probe_no_first_ticket:'首次请求未收到门票',invalid_ticket_header:'门票响应头无效',probe_http_429:'探针请求返回 429',
  probe_reply_header_unconfigured:'首发缺票：检测时 Codex 供应商未配置 x-codex-turn-state 透传',
  probe_missing_after_passthrough:'已配置门票响应头，首发仍未收到门票',
  probe_setup_required:'门票透传待配置，请打开插件设置',
  quota5h_full:'5 小时额度用尽',quota_week_full:'周额度用尽',known_429:'429 冷却中',login_required:'需要重新登录',
  upstream_429:'上游 429 限流',host_confirmed_429:'宿主已确认 429',unattributed_429:'429 来源未确认',
  host_state_unknown:'宿主登录或冷却状态未核实',quota_unknown:'额度未知',model_not_selected:'请选择测试模型和推理强度',
  model_unavailable:'模型不可用',effort_unavailable:'不支持该强度',resting:'复测静置中',not_sent:'未执行',html_unavailable:'渲染器不可用',
  html_failed:'渲染失败',html_stream_failed:'模型生成失败',html_output_too_large:'HTML 输出超过大小限制',request_timeout:'模型请求超时',image_saved:'已保存截图',transport_error:'请求未完成',incomplete_response:'响应不完整',no_final:'缺少最终答案',
  budget_violation:'请求次数超出上限',host_unreachable:'宿主不可达',readback_mismatch:'宿主状态与预期不符',
  queued:'等待写回调度',prepared:'准备写回调度',sent:'等待宿主确认',uncertain:'调度待核对',conflict:'调度未改动',refused:'调度写回失败',cancelled:'操作已取消',interrupted:'操作已中断',
  restore_blocked:'满血 · 恢复前的可用性检查未通过'};
export function evidenceText(samples) {
  return (samples ?? []).map(sample=>{
    if(sample.code==='quota_unknown' && sample.unavailableWindows?.length){
      const windows={five:'5 小时',week:'周',month:'30 天'};
      return `${names[sample.item]} 跳过 · ${sample.unavailableWindows.map(key=>windows[key]).join('、')}额度无有效读数`;
    }
    if(sample.item==='probe' && !['gate_closed','not_sent'].includes(sample.outcome)){
      if(sample.outcome==='pass')return '探针 满血';
      if(sample.outcome==='limit')return `探针 限流 · ${names[sample.code]??sample.code}`;
      if(sample.outcome==='fail')return '探针 降智';
      const reason=names[sample.code];
      return reason?`探针 无法判定 · ${reason}`:'探针 无法判定';
    }
    return `${names[sample.item] ?? sample.item} ${sample.answer ? `${sample.answer}${sample.outcome==='fail' ? ' ≠ 21':''}` : names[sample.code] ?? names[sample.outcome] ?? sample.code ?? sample.outcome}`;
  }).join(' · ');
}
export function notify(message) {
  const node=document.querySelector('[data-feedback]'); node.textContent=message;node.hidden=!message;
}
export function qualitySchedule(data) {
  if(!data.settings.enabled)return '质量检测已暂停';
  const groups=new Map((data.groups??[]).map(group=>[group.id,group]));
  const enabled=data.accounts.some(account=>{
    const plan=groups.get(account.groupId)??data.settings;
    return (plan===data.settings ? plan.ungroupedEnabled : plan.enabled) && (plan.probe || plan.candy);
  });
  if(data.accounts.length && !enabled)return '自动质量检测已关闭';
  if (!data.online) return '等候网关连接';
  if (!data.accounts.length) return '等候供应商 ChatGPT 账号';
  const next=data.nextQualityAt?localStamp(data.nextQualityAt).time:'待排期';
  if(data.settings.dynamicWindow){
    const {targets,active,retained,reserve,waiting}=data.windowStatus;
    return `下次质量检测 ${next} · 动态检测 ${targets} 个 · 当前运行 ${active} · 闲置保留 ${retained} · 预备 ${reserve} · 等待 ${waiting}`;
  }
  if (!data.nextQualityAt) return '当前没有可定时检测的账号';
  return `下次质量检测 ${next}`;
}
export function invoke(fn) { return (...args)=>Promise.resolve().then(()=>fn(...args)).catch(error=>notify(error.message)); }
