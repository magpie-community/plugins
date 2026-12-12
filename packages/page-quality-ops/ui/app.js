import { api } from './api.js';
import { create } from './appearance.js';
import { invoke, notify, names, setDisplayTimeZone } from './view.js';
import { settingsPanel } from './settings.js';
import { installGallery } from './gallery.js';
import { accountPanel } from './accounts.js';
import { historyPanel } from './history.js';
import {runProgress} from './run-progress.js';

const view={data:null,page:'accounts',detail:null};
const root=document.querySelector('#quality-ops-plugin');
const progress=runProgress(root.querySelector('[data-run-progress]'));
const pairing=root.querySelector('[data-pair]');
const preferred=new URLSearchParams(location.search).get('theme');
if(['dark','light'].includes(preferred)) document.documentElement.style.colorScheme=preferred;
const pairInput=pairing.querySelector('[data-pair-key]');
const pairSubmit=pairing.querySelector('[data-pair-submit]');
const pairError=pairing.querySelector('[data-pair-error]');
pairInput.addEventListener('input',()=>{pairError.textContent='';});
function showPair(){if(!pairing.open){pairInput.value='';pairError.textContent='';pairing.showModal();}}
async function connectSaved(){
  if(await api.reconnect()){
    pairing.close();
    await refresh();
    if(view.page==='settings')await settings.readKeyStatus();
  }else showPair();
}
window.addEventListener('quality-pair-required',invoke(connectSaved));
pairing.addEventListener('cancel',event=>event.preventDefault());
const connect=async()=>{
  if(pairSubmit.disabled) return;
  const value=pairInput.value.trim();
  if(!value){
    pairError.textContent='请粘贴网关密钥。';
    pairInput.focus();return;
  }
  pairError.textContent='';pairSubmit.disabled=pairInput.disabled=true;
  try {
    await api.pair(value);
    pairInput.value='';pairing.close();notify('');
    if(view.page==='settings') await settings.readKeyStatus();
    await refresh();
  }
  catch(error){pairError.textContent=error.message;}
  finally {pairSubmit.disabled=pairInput.disabled=false;}
};
pairSubmit.onclick=connect;
pairInput.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void connect();}};

let serial=0, lastAccountState='',displayTimeZone;
async function refresh() {
  const sequence=++serial;
  const data=await api.get('overview');if(sequence!==serial)return;
  const zoneChanged=data.settings.timeZone!==displayTimeZone;
  if(zoneChanged){displayTimeZone=data.settings.timeZone;setDisplayTimeZone(displayTimeZone);}
  view.data=data;settings.render();
  root.querySelector('[data-host-status]').textContent=data.online?'':'网关未连接';
  const digest=JSON.stringify([data.configRev,data.accounts,data.online,data.nextQualityAt,data.lastScheduled,data.windowStatus]);
  if(digest!==lastAccountState){accounts.render();lastAccountState=digest;}
  else if(view.page==='accounts' && !view.detail)accounts.updateCountdowns();
  if(view.page==='history') await history.render();
  if(view.page==='accounts' && view.detail) await detail.render();
  if(zoneChanged)await gallery.refresh();
}
async function waitFor(path,pending,success) {
  for(let count=0;count<240;count++) {
    const item=await api.get(path);
    const status=item.status ?? item.state;
    if(!pending.includes(status)){if(!success.includes(status)) throw Error(names[item.reasonCode] ?? item.reasonCode ?? status);return item;}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw Error('任务仍在后台处理，可在历史记录中查看结果。');
}
async function run(source,mode,accountKey,accountKeys,onProgress) {
  await progress.poll().catch(()=>{});
  const {requestId}=await api.write('runs','POST',{source,mode,accountKey,accountKeys});
  await progress.poll();
  let report;
  for(;;){
    report=await api.get(`run-progress?requestId=${encodeURIComponent(requestId)}`);
    onProgress?.(report);
    if(!report.total || report.finished===report.total)break;
    await new Promise(resolve=>setTimeout(resolve,800));
  }
  await progress.poll();await refresh();await gallery.refresh();
  notify([`本轮已记录 ${report.finished-report.stopped} 条，可在测试历史中查看。`,report.skip?`其中 ${report.skip} 条因保护条件跳过。`:'',
    report.resting?`${report.resting} 个账号仍在静置，本轮已跳过，静置时间未重置。`:'',
    report.stopped?`${report.stopped} 项已取消或中断。`:''].filter(Boolean).join(' '));
}

const notices=new Map();
function dismiss(id){const entry=notices.get(id);if(!entry)return;clearTimeout(entry.timer);entry.bar.remove();notices.delete(id);
  root.querySelector('[data-undo-shelf]').hidden=!notices.size;}
async function remove(kind,ids,accountKey,message) {
  let payload={kind,ids,accountKey};
  if(ids.length>500) {
    const uploadId=crypto.randomUUID(),partCount=Math.ceil(ids.length/500);
    for(let part=0;part<partCount;part++) await api.write(`selection-uploads/${uploadId}/${part}`,'PUT',{kind,ids:ids.slice(part*500,(part+1)*500),accountKey});
    payload={kind,uploadId,partCount,accountKey};
  }
  const batch=await api.write('deletions','POST',payload);
  const shelf=root.querySelector('[data-undo-shelf]'),bar=create('div','qo-undo-bar'),text=create('span','',message),undo=create('button','qo-text-button','撤回');
  text.setAttribute('role','status');bar.append(text,undo);shelf.hidden=false;shelf.append(bar);
  const timer=setTimeout(()=>dismiss(batch.batchId),Math.max(0,batch.expiresAt-batch.serverNow));notices.set(batch.batchId,{bar,timer,kind});
  undo.onclick=invoke(async()=>{dismiss(batch.batchId);const result=await api.write(`deletions/${batch.batchId}/undo`,'POST',{});
    await refresh();await gallery.refresh();if(result.retentionExcluded)notify('该图片已达到保留上限。');});
  await refresh();
}

const gallery=installGallery(view,remove);
const history=historyPanel(view,'history',remove,gallery),detail=historyPanel(view,'detail',remove,gallery);
const settings=settingsPanel(view,refresh);
let listPosition;
const overview=root.querySelector('[data-accounts-overview]'),accountDetail=root.querySelector('[data-account-detail]');
const back=accountDetail.querySelector('[data-close-account]');
async function openHistory(key){
  if(!view.detail)listPosition={left:window.scrollX,top:window.scrollY,key};
  view.detail=key;overview.hidden=true;accountDetail.hidden=false;
  back.focus({preventScroll:true});
  await detail.reset();
}
const accounts=accountPanel(view,refresh,openHistory,run,id=>waitFor(`actions/${id}`,['queued','prepared','sent'],['confirmed']),gallery);
back.onclick=()=>{
  view.detail=null;accountDetail.hidden=true;overview.hidden=false;
  if(!listPosition)return;
  const {left,top,key}=listPosition;listPosition=null;
  overview.querySelector(`[data-account="${CSS.escape(key)}"] [data-open-account]`)?.focus({preventScroll:true});
  window.scrollTo({left,top,behavior:'instant'});
};
for(const button of root.querySelectorAll('[data-page]')) button.onclick=invoke(async()=>{
  view.page=button.dataset.page;
  for(const panel of root.querySelectorAll('[data-panel]'))panel.hidden=panel.dataset.panel!==view.page;
  for(const tab of root.querySelectorAll('[data-page]')){if(tab===button)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');}
  if(view.page==='settings') await settings.readKeyStatus();
  else settings.resetKeyInput();
  await refresh();
});
const dialog=root.querySelector('[data-confirm]');let cleanup;
const cleanupText={cache:['清理插件缓存？','释放页面临时数据和预览缓存。'],image:['清理 HTML 截图？','删除全部账号已保存的 HTML 截图，保留测试记录。'],history:['清理测试记录？','删除所有账号的测试记录，保留 HTML 截图。']};
for(const button of root.querySelectorAll('[data-clean]'))button.onclick=()=>{
  cleanup=button.dataset.clean;const [title,message]=cleanupText[cleanup];
  dialog.querySelector('h2').textContent=title;dialog.querySelector('p').textContent=message;dialog.showModal();
};
dialog.querySelector('[value=cancel]').onclick=()=>dialog.close();
dialog.querySelector('[value=confirm]').onclick=invoke(async()=>{
  const kind=cleanup;dialog.close();
  if(kind==='cache'){accounts.clearCache();}else{
    await api.write('clear','POST',{kind,confirmed:true});
    for(const [id,entry] of notices)if(entry.kind===kind)dismiss(id);
  }
  if(kind==='cache' || kind==='image'){gallery.clearCache();lastAccountState='';}
  await refresh();await gallery.refresh();notify('清理完成。');
});
window.addEventListener('keydown',()=>root.setAttribute('data-keyboard',''));window.addEventListener('pointerdown',()=>root.removeAttribute('data-keyboard'));
void invoke(connectSaved)();
setInterval(()=>{if(api.connected && !document.hidden)void refresh().catch(error=>notify(error.message));},5000);
