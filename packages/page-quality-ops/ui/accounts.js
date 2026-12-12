import { api } from './api.js';
import { create,formatInterval,qualityBadge,quotaLine } from './appearance.js';
import { invoke,localStamp,names,notify,qualitySchedule } from './view.js';

import { playRefresh } from './refresh-v2.js';
import {bindResetMotion,paintResetStack} from './reset-motion.js';
import { listedAccounts } from './account-list.js';
import { groupActions } from './group-actions.js';

const roleLabels={active:'当前运行',retained:'闲置保留',reserve:'预备账号'};
const holdLabels={quality:'质量隔离',baseline:'门票基线待核实',limit:'限流保护',quota:'额度保护'};

function paintSubscriptionTerm(node,now){
  const until=Number(node.dataset.paidUntil);
  const remaining=until-now;
  let duration='本期已结束';
  if(remaining>=86400000)duration=`剩 ${Math.ceil(remaining/86400000)} 天`;
  else if(remaining>0)duration=`剩 ${Math.ceil(remaining/3600000)} 小时`;
  const stamp=localStamp(until);
  const text=`${stamp.date} 到期 · ${duration}`;
  if(node.textContent!==text)node.textContent=text;
  node.title=`当前订阅周期截止于 ${stamp.date} ${stamp.time}`;
}

function syncSubscriptionTerm(metrics,account){
  let node=metrics.querySelector('[data-paid-until]');
  if(!account.plan || account.plan.trim().toLowerCase()==='free' || !Number.isFinite(account.paidUntil)){
    node?.remove();return;
  }
  if(!node){node=create('time','qo-subscription-term');metrics.prepend(node);}
  node.dateTime=new Date(account.paidUntil).toISOString();
  node.dataset.paidUntil=String(account.paidUntil);
  paintSubscriptionTerm(node,Date.now());
}

function restDuration(minutes){
  const hours=Math.floor(minutes/60),extra=minutes%60;
  const days=Math.floor(hours/24),dayHours=hours%24;
  if(days)return `${days} 天${dayHours?` ${dayHours} 小时`:''}${extra?` ${extra} 分钟`:''}`;
  return hours?`${hours} 小时${extra?` ${extra} 分钟`:''}`:`${minutes} 分钟`;
}

function paintRestTime(node,now){
  const until=Number(node.dataset.restUntil);
  const [remainingText,elapsedText]=node.children;
  const since=Number(node.dataset.restSince);
  const active=until>now;
  const expired=!active && node.hasAttribute('data-resting');
  node.toggleAttribute('data-resting',active);
  elapsedText.hidden=!active;
  if(!active){
    const label=Object.hasOwn(node.dataset,'restDisabled')?'静置已关闭':'未静置';
    if(remainingText.textContent!==label)remainingText.textContent=label;
    return expired;
  }
  const remaining=until-now;
  const duration=remaining<60000?'不足 1 分钟':` ${restDuration(Math.ceil(remaining/60000))}`;
  const elapsed=Math.max(0,now-since);
  const elapsedLabel=!Number.isFinite(since)?'静置开始时间未知':elapsed<60000?'已静置不足 1 分钟':`已静置 ${restDuration(Math.floor(elapsed/60000))}`;
  const text=`剩余${duration}`;
  if(remainingText.textContent!==text)remainingText.textContent=text;
  if(elapsedText.textContent!==elapsedLabel)elapsedText.textContent=elapsedLabel;
}

function paintQuotaCountdown(node,now){
  const remaining=Number(node.dataset.quotaResetAt)-now;
  const text=remaining<=0?'':remaining<3600000?'不足 1 小时刷新':`剩 ${Math.floor(remaining/3600000)} 小时刷新`;
  if(node.textContent!==text)node.textContent=text;
  node.hidden=!text;
}

function updateQuotaCountdowns(values,now){
  let visible=false;
  for(const node of values.querySelectorAll('[data-quota-reset-at]')){
    paintQuotaCountdown(node,now);
    visible ||= !node.hidden;
  }
  values.toggleAttribute('data-refresh-countdowns',visible);
}

function drawWindows(values,quota) {
  values.replaceChildren();
  const addLine=(label,window)=>{
    const line=quotaLine(label,window.used);
    if(Number.isFinite(window.resetAt)){
      const countdown=create('small','qo-quota-countdown');countdown.dataset.quotaResetAt=String(window.resetAt);
      line.append(countdown);
    }
    values.append(line);
  };
  const windows=quota?.report?.windows?.filter(window=>!/^(图像生成|image generation)$/i.test(window.label)) ?? [];
  if(windows.length){
    const order=label=>label==='5 小时'?0:label==='周额度'?1:2;
    windows.sort((left,right)=>order(left.label)-order(right.label));
    for(const window of windows){
      if(Number.isFinite(window.used))addLine(window.label,window);
      else values.append(create('div','qo-muted',`${window.label} ${window.text}`));
    }
  }else{
    for(const [period,title] of [['five','5 小时'],['week','周额度']]){
      const window=quota?.[period];
      if(window?.state==='not_applicable')continue;
      if(Number.isFinite(window?.used))addLine(title,window);
      else values.append(create('div','qo-muted',`${title} ${window?.state==='unlimited' ? '无限':'待查询'}`));
    }
  }
  updateQuotaCountdowns(values,Date.now());
}

function paintResetExpiry(node,now){
  const remaining=Number(node.dataset.resetUntil)-now;
  const text=remaining<=0?'重置卡已到期':remaining>=86400000?`重置卡剩 ${Math.floor(remaining/86400000)} 天到期`
    :remaining>=3600000?`重置卡剩 ${Math.floor(remaining/3600000)} 小时到期`
    :remaining>=60000?`重置卡剩 ${Math.floor(remaining/60000)} 分钟到期`:'重置卡不足 1 分钟到期';
  if(node.textContent!==text)node.textContent=text;
}

function availableResetCards(resets,now){
  if(!resets)return null;
  const dates=(resets.each??[]).filter(Number.isFinite);
  const expired=dates.length ? dates.filter(date=>date<=now).length : Number.isFinite(resets.until) && resets.until<=now ? resets.count:0;
  const count=Math.max(0,resets.count-expired);
  const upcoming=[...dates,resets.until].filter(date=>Number.isFinite(date) && date>now);
  return {count,until:upcoming.length?Math.min(...upcoming):null,expired:resets.count>0 && count===0};
}

function syncResetExpiry(node,resets,pending,signedOut,oauth,now){
  delete node.dataset.resetUntil;
  const message=!oauth?'':pending==='reset'?'正在刷新重置卡…':signedOut?'重新登录后可查询'
    :!resets?'重置卡待查询':resets.expired?'重置卡已到期':resets.count===0?'':resets.until===null?'到期时间未知':null;
  node.hidden=message==='';
  if(message!==null){node.textContent=message;return;}
  node.dataset.resetUntil=String(resets.until);
  paintResetExpiry(node,now);
}

export function accountPanel(view,refresh,openHistory,run,waitAction,gallery) {
  const root=document.querySelector('#qo-accounts'),body=root.querySelector('[data-accounts]');
  const pendingQuota=new Map();
  const pendingManualRuns=new Set();
  const quotaMessages=new Map();
  const resetDialog=root.querySelector('[data-reset-dialog]');
  const resetSubmit=resetDialog.querySelector('[data-reset-submit]');
  const resetCancel=resetDialog.querySelector('[data-reset-cancel]');
  const seatEditors=new Set();
  let deferredRows=false,resetMotion=null,resetTargets=[],usingReset=false;
  function flushRows(){
    if(deferredRows)setTimeout(()=>{if(deferredRows)render();},0);
  }
  function editConcurrency(button,account,maximum){
    const key=account.accountKey,initial=account.concurrency?.override??null;
    const field=create('input','qo-seat-limit qo-seat-limit-input');
    field.inputMode='numeric';field.value=initial??'';field.placeholder='继承';
    field.title=`网关并发上限：0 表示不限，留空继承，最大 ${maximum}。Esc 取消。`;
    field.setAttribute('aria-label',`${account.label} 网关并发上限`);
    seatEditors.add(key);
    button.replaceWith(field);field.focus({preventScroll:true});field.select();
    let cancelled=false,restoreFocus=false;
    field.onkeydown=event=>{
      if(event.isComposing || !['Enter','Escape'].includes(event.key))return;
      event.preventDefault();cancelled=event.key==='Escape';restoreFocus=true;field.blur();
    };
    field.onblur=async()=>{
      field.onblur=null;
      const raw=field.value.trim(),limit=raw===''?null:Number(raw);
      try{
        if(cancelled)return;
        if(raw && (!/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit>maximum)){
          notify(`网关并发请输入 0 至 ${maximum} 的整数，或留空继承。`);return;
        }
        if(limit===initial)return;
        field.readOnly=true;field.setAttribute('aria-busy','true');
        const result=await api.write(`accounts/${key}/concurrency`,'PUT',{limit});
        const current=view.data.accounts.find(row=>row.accountKey===key);
        if(current)current.concurrency=result;
        account.concurrency=result;
        const saved=result.limit===0?'不限':result.limit??'待确认';
        button.textContent=saved;button.setAttribute('aria-label',`${account.label} 网关并发上限：${saved}`);
        void refresh().catch(()=>{});
      }catch(error){notify(error.message);}
      finally{
        const keepFocus=restoreFocus && document.activeElement===document.body;
        field.replaceWith(button);if(keepFocus)button.focus({preventScroll:true});
        seatEditors.delete(key);flushRows();
      }
    };
  }
  function syncPlan(badge,account){
    badge.textContent=account.plan || '未知';
    badge.title=account.plan?`供应商订阅：${account.plan}`:'供应商未返回订阅档位';
  }
  function syncQuota(cell,account) {
    const pending=pendingQuota.get(account.accountKey),busy=!!pending;
    for(const button of cell.querySelectorAll('[data-refresh-quota],[data-refresh-reset]')){
      button.disabled=!view.data.online;
      button.setAttribute('aria-busy',String(button.dataset.refreshReset!==undefined?pending==='reset':pending==='quota'));
      button.setAttribute('aria-disabled',String(button.disabled || busy));
    }
    const signedOut=account.login==='required';
    const values=cell.querySelector('.qo-quota-values');
    drawWindows(values,signedOut?null:account.quota);
    syncResetControls(cell,account,Date.now());
    const status=cell.querySelector('.qo-quota-status');
    status.textContent=busy?'正在查询…':signedOut?'此账号需要在 Magpie 重新登录':quotaMessages.get(account.accountKey)??'';
  }
  function syncResetControls(cell,account,now){
    const pending=pendingQuota.get(account.accountKey),signedOut=account.login==='required';
    const resetInfo=cell.querySelector('.qo-reset-info');
    const resets=signedOut?null:availableResetCards(account.resetCredits,now);
    syncResetExpiry(resetInfo,resets,pending,signedOut,account.kind==='oauth',now);
    const resetButton=cell.querySelector('[data-use-reset]');
    const count=resets?.count??0;
    resetButton.disabled=!!pending || usingReset || !view.data.online || count===0;
    paintResetStack(resetButton,count);
    const badge=resetButton.querySelector('.qo-reset-count');badge.hidden=!count;badge.textContent=count?String(count):'';
    if(count)resetButton.setAttribute('aria-description',`${count} 张重置卡`);
    else resetButton.removeAttribute('aria-description');
  }
  function eligibleReset(account,now){
    return account?.kind==='oauth' && account.login!=='required' && !pendingQuota.has(account.accountKey) && availableResetCards(account.resetCredits,now)?.count>0;
  }
  const selected=new Set();
  const groupChecks=new Map();
  const collapsed=new Set();
  let runningQuality=null;
  const search=root.querySelector('[data-account-search]');
  const move=root.querySelector('[data-move-selected]'),mobileSort=root.querySelector('[data-mobile-sort]');
  const actions=groupActions(root,view,refresh,keys=>{for(const key of keys)selected.delete(key);render();},keys=>{if(!resetMotion)confirmReset(keys);});
  function confirmReset(keys){
    if(usingReset || resetDialog.open || view.page!=='accounts' || view.detail || !view.data.online)return false;
    const picked=new Set(keys);
    const candidates=view.data.accounts.filter(account=>picked.has(account.accountKey));
    const now=Date.now();
    resetTargets=candidates.filter(account=>eligibleReset(account,now));
    if(!resetTargets.length){notify('所选账号没有可用的重置目标。');return false;}
    const skipped=candidates.length-resetTargets.length;
    resetDialog.querySelector('[data-reset-summary]').textContent=`将为以下 ${resetTargets.length} 个账号各尝试使用 1 张重置卡。Magpie 优先使用最早到期的一张。操作不可撤回。${skipped?` 已排除 ${skipped} 个当前不可重置的账号。`:''}`;
    resetDialog.querySelector('[data-reset-accounts]').replaceChildren(...resetTargets.map(account=>create('li','',account.label)));
    resetDialog.showModal();resetCancel.focus({preventScroll:true});return true;
  }
  resetCancel.onclick=()=>resetDialog.close();
  resetDialog.onclose=()=>{
    if(usingReset || resetDialog.open)return;
    resetTargets=[];
    void resetMotion?.rewind();
  };
  resetSubmit.onclick=invoke(async()=>{
    if(usingReset)return;
    usingReset=true;resetDialog.close();resetMotion?.finish();render();
    const results=[];
    try{
      for(const account of resetTargets){
        const current=view.data.accounts.find(row=>row.accountKey===account.accountKey);
        if(!eligibleReset(current,Date.now())){
          results.push(`${account.label}：当前没有可用的重置卡，未使用重置卡。`);continue;
        }
        try{
          const result=await api.write(`accounts/${account.accountKey}/reset`,'POST',{confirmed:true});
          results.push(`${account.label}：${result.refreshed?'已使用重置卡':'已使用重置卡，额度待读取'}`);
        }catch(error){results.push(`${account.label}：${error.message}`);}
      }
      await refresh().catch(()=>{});
      notify(results.join('\n'));
    }finally{usingReset=false;resetTargets=[];render();}
  });
  let sort='',reverse=false,matches=[];
  const selectedKeys=()=>[...selected];
  const detectionScope=(groupId)=>view.data.groups?.find(group=>group.id===groupId)??{
    enabled:view.data.settings.ungroupedEnabled,probe:view.data.settings.probe,candy:view.data.settings.candy};
  search.oninput=()=>render();
  mobileSort.onchange=()=>{reverse=mobileSort.value.startsWith('-');sort=mobileSort.value.replace(/^-/,'');render();};
  for(const button of root.querySelectorAll('[data-account-sort]'))button.onclick=()=>{
    reverse=sort===button.dataset.accountSort?!reverse:false;sort=button.dataset.accountSort;render();
  };
  const startQuality=invoke(async()=>{
    const keys=selectedKeys();
    if(runningQuality || !keys.length || !view.data.online || !view.data.settings.enabled)return;
    runningQuality={running:0,queued:keys.length};syncSelection();
    try{await run('batch','quality',undefined,keys,report=>{runningQuality=report;syncSelection();});}
    finally{runningQuality=null;syncSelection();}
  });
  for(const button of root.querySelectorAll('[data-run]'))button.onclick=button.dataset.run==='quality'?startQuality:invoke(()=>run('batch','html',undefined,selectedKeys()));
  move.onclick=event=>actions.move(event,selectedKeys());
  const detailText=(row)=>{
    if(row.owner==='uncertain') return '调度待核对';
    if(row.observedOn===false && row.quality==='healthy'){
      if(row.holds.length)return `满血 · ${row.holds.map(reason=>holdLabels[reason]).filter(Boolean).join('、')}`;
      if(row.routing && ['queued','prepared','sent','refused','conflict'].includes(row.routing.status))
        return names[row.routing.reason]??names[row.routing.status];
      if(row.login==='required')return '满血 · 需要重新登录';
    }
    if(row.manual==='manual_on' && row.holds.length) return '手动启用';
    if(row.manual==='manual_off' && !row.holds.length) return '手动禁用';
    if(row.observedOn===false && row.owner==='external' && !row.holds.length)return '外部禁用 · 满血后可恢复';
    return '';
  };
  function syncSelection(){
    const {accounts,groups=[]}=view.data;
    const picked=selected.size;
    for(const row of body.querySelectorAll('[data-account]'))row.querySelector('.qo-cell-check input').checked=selected.has(row.dataset.account);
    for(const [box,keys] of groupChecks){
      const count=keys.filter(key=>selected.has(key)).length;
      box.checked=keys.length>0 && count===keys.length;box.indeterminate=count>0 && !box.checked;
    }
    const last=view.data.lastScheduled;
    const lastTime=last?localStamp(last.finished_at).time:'暂无';
    root.querySelector('[data-selected]').textContent=`共 ${accounts.length} 个账号${search.value?` · 匹配 ${matches.length} 个`:''} · 批量操作已选 ${picked} 个 · 上次质量检测 ${lastTime} · ${qualitySchedule(view.data)}`;
    const hasMethods=accounts.some(account=>{
      const scope=detectionScope(account.groupId);
      return selected.has(account.accountKey) && (scope.probe || scope.candy);
    });
    for(const button of root.querySelectorAll('[data-run]')){
      const quality=button.dataset.run==='quality';
      button.disabled=!picked || !view.data.online || quality && (!view.data.settings.enabled || !hasMethods || !!runningQuality);
      if(quality){
        const label=button.querySelector('[data-quality-run-label]');
        const text=runningQuality?`执行 ${runningQuality.running} · 排队 ${runningQuality.queued}`:'降智检测';
        if(label.textContent!==text)label.textContent=text;
      }
    }
    move.hidden=!groups.length;
    move.disabled=!picked;
  }
  function syncManualButton(button,account){
    const mode=button.dataset.manualRun;
    const busy=pendingManualRuns.has(`${mode}:${account.accountKey}`) || !!account.activeManualModes?.includes(mode);
    button.disabled=busy || !view.data.online || mode!=='html' && !view.data.settings.enabled;
    button.setAttribute('aria-busy',String(busy));
  }
  function syncVisibleManualButtons(key){
    const accounts=new Map(view.data.accounts.map(account=>[account.accountKey,account]));
    const selector=key===undefined?'[data-account]':`[data-account="${CSS.escape(key)}"]`;
    for(const row of body.querySelectorAll(selector)){
      const account=accounts.get(row.dataset.account);
      if(account)for(const button of row.querySelectorAll('[data-manual-run]'))syncManualButton(button,account);
    }
  }
  function render(){
    if(seatEditors.size || resetMotion || pendingQuota.size){deferredRows=true;syncVisibleManualButtons();return;}
    deferredRows=false;
    const {accounts,settings,groups=[]}=view.data;
    const present=new Set(accounts.map(account=>account.accountKey));
    for(const key of selected)if(!present.has(key))selected.delete(key);
    matches=listedAccounts(accounts,search.value,sort,reverse);
    mobileSort.value=(reverse?'-':'')+(sort || 'name');
    for(const button of root.querySelectorAll('[data-account-sort]')){
      const active=button.dataset.accountSort===sort;
      const descending=sort==='quota' || sort==='routing' ? !reverse : reverse;
      button.querySelector('span').textContent=active?(descending?' ↓':' ↑'):' ↕';
      button.closest('th').setAttribute('aria-sort',active?(descending?'descending':'ascending'):'none');
    }
    root.querySelector('[data-model-summary]').textContent=[settings.model??'待选择',settings.effort].filter(Boolean).join(' · ');
    root.querySelector('[data-method-summary]').textContent=groups.length?'按分组设置':([settings.probe?'门票探针':'',settings.candy?'糖果测试':''].filter(Boolean).join(' + ') || '关闭');
    root.querySelector('[data-schedule-summary]').textContent=`质量 ${formatInterval(settings.qualityMinutes)} / HTML ${settings.htmlAuto?formatInterval(settings.htmlMinutes):'关闭'}`;
    root.querySelector('[data-rest-summary]').textContent=settings.restEnabled ? `开启 · ${formatInterval(settings.restMinutes)}`:'关闭';
    function accountRow(account){
      const key=account.accountKey,row=create('tr');row.dataset.account=key;
      row.toggleAttribute('data-routing-off',account.observedOn===false);
      row.oncontextmenu=event=>actions.move(event,selected.has(key)?selectedKeys():[key]);
      const pick=create('td','qo-cell-check'),label=create('label','qo-check cursor-interaction'),box=create('input');box.type='checkbox';box.checked=selected.has(key);
      box.setAttribute('aria-label',`选择 ${account.label} 用于批量检测`);
      box.onchange=()=>{if(box.checked)selected.add(key);else selected.delete(key);syncSelection();};label.append(box);pick.append(label);
      const plan=create('span','qo-account-plan');syncPlan(plan,account);
      const name=create('th','qo-cell-name qo-account-name'),heading=create('div','qo-account-identity'),details=create('div','qo-account-main');
      const open=create('button','qo-account-link cursor-interaction',account.label);open.dataset.openAccount='';open.onclick=invoke(()=>openHistory(key));
      const metrics=create('div','qo-seat-metrics');
      syncSubscriptionTerm(metrics,account);
      const {used=null,limit=null}=account.concurrency??{};
      const maximum=limit===0?'不限':limit??'待确认';
      const usage=create('span','qo-seat-load',`网关并发 ${used??'—'} / `);
      usage.title=`Magpie 网关当前占用 ${used??'待查询'}，账号上限 ${maximum}；与质量检测并发分开统计`;
      const concurrencyMax=view.data.capabilities?.accountConcurrencyMax;
      if(concurrencyMax){
        const limitButton=create('button','qo-seat-limit',String(maximum));limitButton.type='button';
        limitButton.disabled=!view.data.online;
        limitButton.setAttribute('aria-label',`${account.label} 网关并发上限：${maximum}`);
        limitButton.onclick=()=>editConcurrency(limitButton,account,concurrencyMax);usage.append(limitButton);
      }else usage.append(String(maximum));
      metrics.append(usage);
      if(account.windowRole){
        const role=create('span','qo-window-role',roleLabels[account.windowRole]);
        role.dataset.role=account.windowRole;role.prepend(create('i','qo-monitor-glyph'));metrics.append(role);
      }
      details.append(open,metrics);heading.append(plan,details);name.append(heading);
      const quota=create('td','qo-cell-quota');
      const quotaControls=create('div','qo-quota-controls'),values=create('div','qo-quota-values qo-quota-readout');
      const query=create('button','qo-button qo-icon-refresh');query.type='button';query.dataset.refreshQuota=key;
      const quotaStatus=create('small','qo-quota-status');quotaStatus.setAttribute('role','status');
      query.title=`查询 ${account.label} 的额度`;query.setAttribute('aria-label',query.title);
      const glyph=create('span','qo-refresh-glyph');glyph.setAttribute('aria-hidden','true');query.append(glyph);
      const checkQuota=(button,kind)=>invoke(async()=>{
        if(pendingQuota.has(key))return;
        playRefresh(button);
        pendingQuota.set(key,kind);syncQuota(quota,account);
        try {
          const result=await api.write(`accounts/${key}/quota`,'POST',{});
          const current=view.data.accounts.find(row=>row.accountKey===key);
          if(current){current.quota=result.quota;current.resetCredits=result.resetCredits;current.login=result.login;current.plan=result.plan;current.paidUntil=result.paidUntil;}
          const known=result.quota?.report?.windows.length || [result.quota?.five,result.quota?.week,result.quota?.month].some(window=>['ok','full','unlimited'].includes(window?.state));
          if(result.login==='required')quotaMessages.delete(key);
          else quotaMessages.set(key,kind==='reset' ? (result.resetRead?'重置卡已刷新':'暂未读到重置卡数据') : known ? '查询完成' : 'Magpie 暂无有效额度读数');
        } catch(error){
          quotaMessages.set(key,error.message || '额度查询失败，请重试');
        } finally {
          pendingQuota.delete(key);
          const cell=body.querySelector(`[data-account="${CSS.escape(key)}"] .qo-cell-quota`);
          const current=view.data.accounts.find(item=>item.accountKey===key);
          if(cell && current){
            const row=cell.closest('tr');
            syncPlan(row.querySelector('.qo-account-plan'),current);
            syncSubscriptionTerm(row.querySelector('.qo-seat-metrics'),current);
            syncQuota(cell,current);
          }
          if(sort==='quota' || search.value.trim())render();
          else flushRows();
        }
      });
      query.onclick=checkQuota(query,'quota');
      const resetButton=create('button','qo-button qo-use-reset','使用重置卡');
      const stack=create('span','qo-reset-stack');stack.setAttribute('aria-hidden','true');
      const countBadge=create('span','qo-reset-count');countBadge.setAttribute('aria-hidden','true');
      resetButton.prepend(stack);resetButton.append(countBadge);
      resetButton.type='button';resetButton.dataset.useReset='';
      bindResetMotion(resetButton,{
        target:open,
        claim:motion=>{if(resetMotion || resetDialog.open || usingReset)return false;resetMotion=motion;return true;},
        release:motion=>{if(resetMotion===motion){resetMotion=null;flushRows();}},
        confirm:()=>confirmReset([key]),
      });
      const resetRefresh=create('button','qo-button qo-icon-refresh');resetRefresh.type='button';resetRefresh.dataset.refreshReset=key;
      resetRefresh.title='刷新重置卡';resetRefresh.setAttribute('aria-label',`刷新 ${account.label} 的重置卡`);
      const resetGlyph=create('span','qo-refresh-glyph');resetGlyph.setAttribute('aria-hidden','true');resetRefresh.append(resetGlyph);
      resetRefresh.onclick=checkQuota(resetRefresh,'reset');
      const resetRow=create('div','qo-reset-row');
      resetRow.hidden=resetRefresh.hidden=account.kind!=='oauth';
      resetRow.append(create('span','qo-reset-info'),resetButton);
      quotaControls.append(query,values,resetRefresh,resetRow);
      quota.append(quotaControls,quotaStatus);
      syncQuota(quota,account);
      const quality=create('td','qo-cell-quality');quality.append(qualityBadge(account.quality,account.beforeQuality));
      const route=create('td','qo-cell-route'),control=create('div','qo-route-control'),toggle=create('button','qo-route-toggle cursor-interaction');
      toggle.dataset.routeToggle='';toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(!!account.observedOn));toggle.setAttribute('aria-label',`${account.label} 调度`);
      toggle.append(create('span','qo-route-track'),create('span','',account.observedOn ? '启用':'禁用'));toggle.disabled=!view.data.online || account.observedOn===null;
      toggle.onclick=invoke(async()=>{toggle.disabled=true;try{const result=await api.write(`accounts/${key}/routing`,'POST',{enabled:!account.observedOn,expectedIntentRev:account.intentRev});await waitAction(result.actionId);}finally{await refresh();}});
      control.append(create('small','qo-route-detail',detailText(account)),toggle);route.append(control);
      const pic=create('td','qo-cell-html');pic.append(account.latestPictureId ? gallery.thumb(account,account.latestPictureId,account.latestPictureAt):create('span','qo-thumb-empty','暂无截图'));
      const tests=create('td','qo-cell-run'),group=create('div','qo-run-group');
      for(const [mode,title] of [['html','HTML'],['probe','探针'],['candy','糖果题']]){
        const button=create('button','qo-run-option cursor-interaction');button.dataset.manualRun=mode;
        const runKey=`${mode}:${key}`;
        syncManualButton(button,account);
        const icon=create('span','qo-run-icon');icon.append(create('span','qo-run-glyph'));button.append(icon,create('span','qo-run-label',title));
        button.setAttribute('aria-label',`${account.label} 手动${title}`);
        button.onclick=invoke(async()=>{
          if(button.disabled || pendingManualRuns.has(runKey))return;
          pendingManualRuns.add(runKey);syncManualButton(button,account);
          try{await run('manual',mode,key);}
          catch(error){await refresh().catch(()=>{});throw error;}
          finally{pendingManualRuns.delete(runKey);syncVisibleManualButtons(key);}
        });
        group.append(button);
      }
      const restCell=create('td','qo-cell-rest');
      const rest=create('div','qo-rest-time');
      rest.dataset.restUntil=String(account.restUntil??0);
      if(Number.isFinite(account.restSince))rest.dataset.restSince=String(account.restSince);
      rest.toggleAttribute('data-rest-disabled',!settings.restEnabled);
      rest.append(create('span'),create('small','qo-rest-elapsed'));paintRestTime(rest,Date.now());
      const lastQuality=create('small','qo-last-quality','上次质量检测：暂无');
      if(Number.isFinite(account.lastQualityAt)){
        const stamp=localStamp(account.lastQualityAt);
        const timestamp=create('time','',`${stamp.date} ${stamp.time.slice(0,5)}`);
        timestamp.dateTime=new Date(account.lastQualityAt).toISOString();
        lastQuality.replaceChildren('上次质量检测：',timestamp);
      }
      restCell.append(create('span','qo-mobile-label','静置时间'),rest,lastQuality);
      tests.append(group);row.append(pick,name,quota,quality,route,pic,restCell,tests);return row;
    }
    const rows=[];
    groupChecks.clear();
    for(const group of [...groups,{id:null,name:'未分组'}]){
      const members=matches.filter(account=>(account.groupId??null)===group.id);
      if(!members.length && (!group.id || search.value.trim()))continue;
      if(groups.length){
        const expanded=!!search.value.trim() || !collapsed.has(group.id);
        const row=create('tr','qo-group-row'),cell=create('td');cell.colSpan=8;
        const keys=accounts.filter(account=>(account.groupId??null)===group.id).map(account=>account.accountKey);
        const picker=create('label','qo-check qo-group-pick'),box=create('input');box.type='checkbox';box.disabled=!keys.length;
        box.setAttribute('aria-label',`全选${group.name}的账号`);
        picker.title='选择组内所有账号，包括未显示的账号';picker.append(box);groupChecks.set(box,keys);
        box.onchange=()=>{
          for(const key of keys){if(box.checked)selected.add(key);else selected.delete(key);}
          syncSelection();
        };
        const fold=create('button','qo-group-fold',`${expanded?'▾':'▸'} ${group.name} · ${members.length}`);fold.type='button';
        fold.setAttribute('aria-expanded',String(expanded));fold.disabled=!!search.value.trim();
        fold.onclick=()=>{if(expanded)collapsed.add(group.id);else collapsed.delete(group.id);render();};
        const check=create('button','qo-button qo-group-scan');
        const checkLabel=create('span','','降智检测');checkLabel.dataset.qualityRunLabel='';
        const scope=detectionScope(group.id);
        check.append(create('i','qo-monitor-glyph'),checkLabel);check.type='button';check.dataset.run='quality';
        check.title='只检测已勾选的账号，支持跨组，不受静置限制';check.onclick=startQuality;
        const limit=create('span','qo-group-limit',`质量并发上限 ${settings.detectionConcurrency}`);
        limit.title='与设置中的质量检测并发一致，所有分组共用此上限';
        cell.append(picker,check,fold,limit);
        if(!scope.enabled)cell.append(create('span','qo-group-limit','自动检测已关闭'));
        if(group.id)row.oncontextmenu=event=>actions.remove(event,group);
        row.append(cell);rows.push(row);
        if(!expanded)continue;
      }
      rows.push(...members.map(accountRow));
    }
    if(!matches.length){const row=create('tr'),cell=create('td','qo-empty',search.value.trim()?'没有匹配的账号。':view.data.online?'供应商中暂无可用的 ChatGPT 账号。':'暂时无法读取本机 Magpie 网关。');cell.colSpan=8;row.append(cell);rows.push(row);}
    const scroller=document.scrollingElement;
    const scrollTop=scroller.scrollTop,scrollLeft=scroller.scrollLeft;
    const focused=document.activeElement;
    const refreshControl=focused?.matches('[data-refresh-quota],[data-refresh-reset]') && body.contains(focused);
    const selector=refreshControl ? focused.hasAttribute('data-refresh-quota')?'data-refresh-quota':'data-refresh-reset':null;
    const replacement=selector ? rows.find(row=>row.dataset.account===focused.getAttribute(selector))?.querySelector(`[${selector}]`):null;
    body.replaceChildren(...rows);
    syncSelection();
    replacement?.focus({preventScroll:true});
    if(scroller.scrollTop!==scrollTop || scroller.scrollLeft!==scrollLeft)scroller.scrollTo({top:scrollTop,left:scrollLeft,behavior:'instant'});
  }
  function updateCountdowns(){
    const now=Date.now();
    for(const node of body.querySelectorAll('[data-paid-until]'))paintSubscriptionTerm(node,now);
    for(const values of body.querySelectorAll('.qo-quota-values[data-refresh-countdowns]'))updateQuotaCountdowns(values,now);
    for(const node of body.querySelectorAll('[data-reset-until]')){
      if(Number(node.dataset.resetUntil)>now){paintResetExpiry(node,now);continue;}
      const key=node.closest('[data-account]')?.dataset.account,account=view.data.accounts.find(row=>row.accountKey===key);
      if(account)syncResetControls(node.closest('.qo-cell-quota'),account,now);
    }
    let orderChanged=false;
    for(const node of body.querySelectorAll('[data-rest-until]'))if(paintRestTime(node,now))orderChanged=true;
    if(orderChanged && sort==='rest')render();
  }
  return {render,updateCountdowns,clearCache:()=>quotaMessages.clear()};
}
