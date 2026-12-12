const $ = id => document.getElementById(id);
const short = value => value ? value.slice(0,8) : '未知';
const scopeNames = {user:'用户文字',history:'历史',instructions:'指令',tool_results:'工具结果',tool_arguments:'工具参数',tool_schema:'工具说明'};
const count = value => value ?? '—';
const label = status => status==='已替换，回复处理完成'?'已替换 · 回复完成':status;
const statusOf = r => r.statusLabel || r.status;
const agentsOf = r => r.agentIds?.length ? r.agentIds : [r.agent || 'unknown'];
let report=null,busy=false,pageVisible=true,base,readKey,expanded=null,expiryTimer,selectedCategory='',unavailable=false;
const category=r=>r.status==='处理失败'?'attention':['已替换，回复处理完成','授权放行','未命中'].includes(r.status)?'completed':r.statusCode==='awaiting_completion'?'waiting':'attention';
const categories=[['','全部请求'],['completed','已完成'],['waiting','待完成确认'],['attention','需关注']];
const categoryHelp={'':'当前日期、智能体和任务筛选下保留的请求。',completed:'已取得完成确认，包括已脱敏、授权放行和未命中。',waiting:'尚未取得完整完成确认，不代表请求仍在运行。',attention:'确认缺失、调用未完成或处理失败；请打开明细查看原因。'};
function el(tag,text,cls) {const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function agentRows() {const selected=$('agent').value;return (report?.rows || []).filter(r=>!selected || agentsOf(r).includes(selected));}
function updateTasks() {
  const selected=$('task').value,tasks=new Map(),rows=agentRows();
  for(const r of rows){const id=r.task || r.thread || '';if(id)tasks.set(id,(tasks.get(id)||0)+1);}
  $('task').replaceChildren(new Option('全部任务',''));
  for(const [id,n] of tasks){const title=rows.find(r=>(r.task || r.thread)===id)?.taskTitle,option=new Option(`${title || '会话 '+short(id)} · ${short(id)} · ${n} 条`,id);option.title=id;$('task').add(option);}
  if(tasks.has(selected))$('task').value=selected;
}
function updateAgents() {
  const selected=$('agent').value,previousLabel=$('agent').selectedOptions[0]?.textContent;
  const present=new Set((report?.rows||[]).flatMap(agentsOf));
  const choices=new Map((report?.agentOptions || []).filter(a=>present.has(a.id)).map(a=>[a.id,a.label]));
  for(const r of report?.rows || [])for(const id of agentsOf(r))if(!choices.has(id))choices.set(id,r.agentLabel || (id==='unknown'?'来源未记录':id));
  // Keep an explicitly selected agent when its requests leave the recent window.
  if(selected&&!choices.has(selected))choices.set(selected,previousLabel || selected);
  $('agent').replaceChildren(new Option('全部智能体',''));
  for(const [id,name] of choices)$('agent').add(new Option(name,id));
  if(choices.has(selected))$('agent').value=selected;
  updateTasks();
}
function updateNotice() {
  if(!report || $('notice').classList.contains('error'))return;
  const tasks=new Set(agentRows().map(r=>r.task || r.thread).filter(Boolean));
  const mode=expanded?'查看明细时暂停刷新':$('auto').checked?'每10秒刷新':'自动刷新已暂停';
  $('notice').textContent=`更新于 ${new Date(report.readAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})} · ${tasks.size} 个任务 · ${mode}`;
}
function showHealth() {
  const box=$('receipt-health'), health=report?.health, rows=report?.rows || [];
  const latest=rows.find(r=>r.statusCode==='completed');
  const missing=rows.filter(r=>r.statusCode?.endsWith('_missing')).length;
  const failures=rows.filter(r=>r.status==='处理失败').length;
  const clock=value=>new Date(value).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
  const parts=[];
  if(unavailable) parts.push(report?'回执服务暂不可用，以下是上次读取的结果':'回执服务暂不可用，请重新打开页面');
  else {
    if(health?.writeFailed) parts.push('回执保存异常，列表可能不完整');
    else if(!health?.available) parts.push('暂未取得保存状态');
    if(failures) parts.push(`${failures} 条处理失败`);
    if(missing) parts.push(`${missing} 条确认缺失，请查看「需关注」`);
    if(health?.recoveredFiles) parts.push(`已隔离 ${health.recoveredFiles} 份损坏记录，原件已保留`);
    parts.push(latest?`最近核验通过的请求发起于 ${clock(latest.at)}`:'暂无核验通过的请求');
  }
  box.dataset.level=unavailable||health?.writeFailed||failures?'error':missing||!health?.available||report?.diagnostics?.observed?'warning':latest?'ok':'quiet';
  box.replaceChildren(el('b',unavailable?'连接中断':'所选日期 · 全部任务'),...parts.map(text=>el('span',text)));
  box.hidden=false;
}
function showDiagnostics() {
  const box=$('diagnostics'), {counts={},recoveries={},observed=0,events=[]}=report?.diagnostics || {};
  const labels={onRequest_timeout:'发送前检查超时',onEvent_timeout:'流式回复超时',onResponse_timeout:'回复处理超时',
    onAccount_timeout:'账户检查超时',onProvider_timeout:'转发检查超时',callback_error:'处理异常',
    version_mismatch:'插件版本不匹配',grant_changed:'授权已变更',identity_changed:'会话来源变化',
    expired:'检查结果过期',signature_invalid:'签名异常',check_failed:'本地检查失败'};
  const items=Object.entries(labels).filter(([key])=>counts[key]).map(([key,label])=>`${label} ${counts[key]} 次`);
  if(!items.length && observed)items.push(`处理异常 ${observed} 次`);
  const recovered=(recoveries.expiry_remasked||0)+(recoveries.legacy_remasked||0);
  if(recovered)items.push(`已重新脱敏 ${recovered} 次`);
  box.hidden=unavailable||!items.length;
  if(box.hidden){box.replaceChildren();return;}
  const last=events.at(-1)?.at;
  if(last)items.push(`最近异常 ${new Date(last).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}`);
  if(observed)items.push('跨任务统计，无法对应单条请求');
  box.replaceChildren(...items.map(text=>el('span',text)));
}
async function api(route,params={}) {
  const url=new URL(route,base);for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
  const response=await fetch(url,{headers:{'X-Receipt-Key':readKey},cache:'no-store',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('read_failed');return response.json();
}
function closeDetail() {
  clearTimeout(expiryTimer);document.querySelector('.detail-row')?.remove();
  const button=document.querySelector('button[aria-expanded="true"]');if(button){button.textContent='查看';button.setAttribute('aria-expanded','false');}expanded=null;updateNotice();
}
async function showDetail(r,tr,button) {
  if(expanded===r.id){closeDetail();return;}closeDetail();expanded=r.id;updateNotice();
  button.textContent='收起';button.setAttribute('aria-expanded','true');
  const row=el('tr',undefined,'detail-row'),cell=el('td'),content=el('div',undefined,'detail-pairs'),meta=el('div',undefined,'detail-meta');cell.colSpan=7;row.id='detail-'+r.id;button.setAttribute('aria-controls',row.id);
  cell.append(el('div','替换内容','detail-title'),content);content.append(el('p','正在读取本机明细…','detail-message'));
  for(const [k,v] of [['智能体',r.agentLabel || '来源未记录'],['处理结果',label(statusOf(r))],['同步检查',r.requestChecked?'已确认':'缺少确认'],['回复处理',r.replyProcessingOK===true?'成功':r.replyProcessingOK===false?'未成功':'缺少确认'],['完成确认',r.completionSource==='stream'?'流式回复已正常结束':r.hostCompletionObserved===true?'宿主已完成':r.hostCompletionObserved===false?'调用未完成':'尚未取得']])meta.append(el('span',k+'：'+v));
  for(const [key,s] of Object.entries(r.scopes || {}))meta.append(el('span',`${scopeNames[key] || key} ${s.replacements} 处 / 检查 ${s.checkedTexts} 段`));
  const reasonNames={session_all_active:'全部名称授权有效',session_names_active:'指定名单授权有效',task_not_active:'授权已失效',task_request_too_large:'请求超出授权检查容量',grant_state_unavailable:'授权记录暂不可用',request_identity_unavailable:'无法核验授权身份',review_all_active:'已核验为本会话的后台审批，全部名称放行',review_names_active:'已核验为本会话的后台审批，按名单放行',review_identity_unverified:'未核实后台审批所属会话或目录，默认脱敏',independent_approval_review:'独立工具审批请求，按默认规则脱敏',authorization_invalid:'授权校验未通过',session_revoked:'此会话已恢复脱敏',task_identity_mismatch:'会话或工作目录不匹配',session_active:'会话授权有效',session_task_active:'会话授权有效',turn_grant_active:'本轮授权有效',no_matching_grant:'没有匹配授权'};
  meta.append(el('span','保护方式：'+({original:'按授权放行',public_lookup:'公开查询范围放行',masked:'默认脱敏'}[r.authorization]||'未记录')),el('span','授权范围：'+({all:'全部名称',names:'指定名单',none:'无'}[r.authorizationCoverage]||'未记录')),el('span','放行处数：'+(r.authorization==='original'&&r.authorizationCoverage==='all'?'全部名称授权，不逐项统计':count(r.allowedOccurrences))),el('span','授权核对：'+(reasonNames[r.authorizationReason]||'详见当前授权范围')));
  meta.append(el('span','采用自动简称：'+count(r.taskAliases)),el('span','简称冲突：'+count(r.aliasConflicts)));
  if(r.aliasLimitReached||r.aliasConflicts)cell.append(el('p','部分自动简称未采用：'+(r.aliasLimitReached?'超过本次识别数量上限。':'存在指向不同主体的冲突。')+'请核对材料，必要时补充自定义规则。','detail-message'));
  if(r.rulesRevision)meta.append(el('span','规则版本：'+r.rulesRevision.slice(0,12)));
  cell.append(meta);if(r.statusReason)cell.append(el('p',r.statusReason,'detail-message'));
  cell.append(el('div',`任务 ${r.taskTitle ? r.taskTitle+' · ' : ''}${r.task || r.thread || '未知'} · 请求 ${r.id} · 插件 ${r.version || '未知'}`,'identity mono'));row.append(cell);tr.after(row);
  try {
    const d=await api('details',{id:r.id});if(expanded!==r.id || !row.isConnected)return;
    content.replaceChildren();
    if(!d.available){content.append(el('p','未保留明细或已过期。新请求的原名称与代号可查看 30 分钟，重启后清空。','detail-message'));return;}
    if(!d.pairs.length){content.append(el('p','本次没有名称替换。','detail-message'));return;}
    const table=el('table',undefined,'pairs'),head=el('thead'),hr=el('tr');hr.append(el('th','替换前'),el('th','替换后的代号'));head.append(hr);table.append(head);const body=el('tbody');
    const sourceLabels={configured:'自定义规则',explicit_field:'明确名称字段',automatic:'内置全称识别',declared_alias:'材料中的简称关系',turn_directive:'本轮名称指令'};
    const boundaryLabels={sentence_prefix:'已排除句子前缀',numbering:'已排除前置序号',leading_digits:'已分离数字或连字符',chinese_length_limit:'正文按末尾 20 个汉字截取',whole_field:'按完整字段保护',request_anchor:'依据本次请求中的完整名称确定边界',linked_subject:'仅保护本句中与公司明确关联的名称',uncertain:'边界待复核'};
    for(const pair of d.pairs){
      const line=el('tr'),name=el('td',pair.original),sources=(pair.sources||[]).map(s=>sourceLabels[s]).filter(Boolean),boundaries=(pair.boundaries||[]).map(s=>boundaryLabels[s]).filter(Boolean);
      const notes=[sources.length?'来源：'+sources.join('、'):'',...boundaries].filter(Boolean);
      if(notes.length)name.append(el('small',notes.join(' · '),'recognition-note'));
      line.append(name,el('td',pair.token,'mono'));body.append(line);
    }table.append(body);content.append(table,el('p','识别来源用于定位规则依据，不代表已经人工核实；缺少可靠边界的名称仍保守脱敏。','detail-message'));
    expiryTimer=setTimeout(()=>{if(expanded===r.id)content.replaceChildren(el('p','明细已过期，回执数量仍可核对。','detail-message'));},Math.max(0,d.expiresAt-Date.now()));
  } catch {if(expanded===r.id)content.replaceChildren(el('p','明细服务暂时不可用，请稍后刷新重试。','detail-message'));}
}
function render() {
  closeDetail();const selected=$('task').value;
  const matching=agentRows().filter(r=>!selected || (r.task || r.thread || '')===selected),rows=matching.filter(r=>!selectedCategory||category(r)===selectedCategory);
  $('totals').replaceChildren();
  for(const [id,name] of categories){const n=id?matching.filter(r=>category(r)===id).length:matching.length,button=el('button');button.type='button';button.className='summary-filter';button.title=categoryHelp[id];button.setAttribute('aria-label',`${n} ${name}。${categoryHelp[id]}`);button.setAttribute('aria-pressed',String(id===selectedCategory));button.append(el('b',n),document.createTextNode(' '+name));button.addEventListener('click',()=>{selectedCategory=id;render();});$('totals').append(button);}
  showHealth();
  showDiagnostics();
  $('receipt-table').querySelectorAll('tbody').forEach(body=>body.remove());
  const body=el('tbody');
  for(const r of rows){
    const tr=el('tr'),d=new Date(r.at),time=el('td',Number.isNaN(d.getTime())?'未知':d.toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}));time.title=r.at || '';tr.append(time);
    tr.append(el('td',r.agentLabel || '来源未记录','agent-source'));
    const ids=el('td'),task=el('span',r.taskTitle||'会话 '+short(r.task||r.thread),'task-name');task.title=r.taskTitle||r.task||r.thread||'未知';const review=r.requestSource==='guardian_review'||r.authorizationReason==='independent_approval_review';
    if(review){
      const heading=el('div',undefined,'receipt-task-heading');
      let label='后台审批';
      if(r.preparedStatus==='failed')label+=' · 处理失败';
      else if(r.authorization==='original')label+=r.authorizationCoverage==='all'?' · 已放行':' · 按名单放行';
      else if(r.replacements>0)label+=' · 已脱敏';
      else if(r.replacements===0)label+=' · 未命中';
      const badge=el('span',label,'review-request-badge');
      heading.append(task,badge);ids.append(heading);
    }else ids.append(task);
    ids.append(el('span',short(r.task||r.thread)+' / '+short(r.id),'mono muted'));ids.title=(r.task||r.thread||'未知')+' / '+r.id;tr.append(ids);
    tr.append(el('td',count(r.replacedNames)+' / '+count(r.replacements),'number'),el('td',count(r.restoredNames),'number'),el('td',r.processingMs==null?'—':r.processingMs+' ms','number'));
    const cell=el('td'),button=el('button','查看','view');button.type='button';button.setAttribute('aria-label','查看请求 '+short(r.id));button.setAttribute('aria-expanded','false');button.addEventListener('click',()=>showDetail(r,tr,button));cell.append(button);tr.append(cell);body.append(tr);
  }
  $('receipt-table').append(body);
  $('empty').hidden=rows.length!==0;
}
async function refresh() {
  if(busy)return;const requestedDay=$('date').value;busy=true;$('refresh').disabled=true;$('notice').className='';$('notice').textContent='读取中…';
  try {
    const next=await api('receipts',{date:requestedDay});if(requestedDay!==$('date').value)return;report=next;unavailable=false;updateAgents();
    render();updateNotice();
  } catch {unavailable=true;showHealth();$('notice').className='error';$('notice').textContent=report?`上次读取 ${report.date}，请刷新重试`:'读取失败，请刷新重试。';}
  finally {busy=false;$('refresh').disabled=false;if(requestedDay!==$('date').value)refresh();}
}
$('date').value=new Date().toISOString().slice(0,10);$('filters').addEventListener('submit',e=>e.preventDefault());$('date').addEventListener('change',()=>{refresh();});
$('agent').addEventListener('change',()=>{updateTasks();render();if(!busy)updateNotice();});
$('task').addEventListener('change',render);$('refresh').addEventListener('click',refresh);
$('auto').addEventListener('change',()=>{if($('auto').checked&&pageVisible&&!expanded)refresh();else if(!busy)updateNotice();});
async function start(){try{await magpie.ready;const options=await magpie.options.get();readKey=options.receiptReadKey;
if(!/^[a-f0-9]{64}$/.test(readKey||""))throw new Error("not_configured");base=new URL(".",location.href).href;pageVisible=magpie.visible;
magpie.onVisibility?.(value=>{pageVisible=value;if(!value)closeDetail();else if($('auto').checked&&!expanded)refresh();});await refresh();setInterval(()=>{if($("auto").checked&&pageVisible&&!expanded)refresh();},10000);
}catch{unavailable=true;showHealth();$("notice").className="error";$("notice").textContent="未连接回执服务";$("refresh").disabled=true;}}
start();
