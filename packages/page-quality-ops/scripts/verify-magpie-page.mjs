import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { browserPath } from '../src/render/capture.mjs';
import { credentialStore } from '../src/runtime/paths.mjs';
import { openStore } from '../src/db/open.mjs';

const location=resolve(fileURLToPath(new URL('../',import.meta.url)));
const magpie=process.argv[2];
if(!magpie || !existsSync(magpie)) throw Error('请指定 Magpie 原生可执行文件的绝对路径');
const profile=mkdtempSync(join(tmpdir(),'quality-ops-host-'));
const data=join(profile,'quality-data');
const webKey=randomBytes(24).toString('hex');
const reservations=Array.from({length:3},()=>Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()}));
const [webPort,gatewayPort,servicePort]=reservations.map(server=>server.port);
await Promise.all(reservations.map(server=>server.stop(true)));
const origin=`http://127.0.0.1:${webPort}`;
const env={...process.env, HOME:profile,USERPROFILE:profile,APPDATA:join(profile,'roaming'),LOCALAPPDATA:join(profile,'local'),
  XDG_CONFIG_HOME:join(profile,'config'),XDG_CACHE_HOME:join(profile,'cache'),CODEX_HOME:join(profile,'codex'),MAGPIE_ADDR:`127.0.0.1:${gatewayPort}`,
  MAGPIE_PLUGIN_MARKET:'off',MAGPIE_NO_ACCOUNTS:'1',MAGPIE_BUN:process.execPath,MAGPIE_WEB_KEY:webKey,QUALITY_OPS_DATA_DIR:data};
const spawn=args=>Bun.spawn([magpie,...args],{cwd:dirname(location),env,stdin:'ignore',stdout:'pipe',stderr:'ignore',windowsHide:true});
async function cli(...args){
  const child=spawn(args);
  const timeout=setTimeout(()=>child.kill(),20000);
  try{const [code,text]=await Promise.all([child.exited,new Response(child.stdout).text()]);assert.equal(code,0,`Magpie ${args[0]} ${args[1]} failed`);return text;}
  finally{clearTimeout(timeout);}
}
let web,browser,gatewayKeyId,phase='注册隔离包';
const timer=setInterval(()=>console.log(`宿主测试进行中：${phase}`),12000);
async function startWeb(){
  web=spawn(['web','--addr',`127.0.0.1:${webPort}`,'--no-open']);
  void web.stdout.pipeTo(new WritableStream({write(){}})).catch(()=>{});
  let ready=false;
  for(let tries=0;tries<70;tries++){
    ready=await fetch(origin,{signal:AbortSignal.timeout(500)}).then(async response=>{await response.body?.cancel();return true;},()=>false);
    if(ready || web.exitCode!==null)break;await Bun.sleep(250);
  }
  assert.ok(ready,'隔离 Web 宿主未就绪');
}
async function stopWeb(){
  if(web && web.exitCode===null)web.kill();
  if(web)await web.exited;
  web=null;
}
async function checkReconnect(key){
  const bootstrap=await fetch(`${origin}/?k=${webKey}`,{redirect:'manual'});
  const cookie=bootstrap.headers.get('set-cookie')?.split(';')[0];
  await bootstrap.body?.cancel();
  assert.ok(cookie,'没有隔离 Web 会话');
  const headers={cookie};
  const listing=await fetch(`${origin}/api/plugin-pages`,{headers});
  assert.equal(listing.status,200);
  const plugin=(await listing.json()).find(page=>page.title==='Quality Operations');
  assert.ok(plugin?.url && plugin.service,'未发现插件代理');
  const entry=new URL(plugin.url,origin);
  const index=await fetch(entry,{headers,signal:AbortSignal.timeout(20000)});
  assert.equal(index.status,200);await index.body?.cancel();
  const asset=await fetch(new URL('.quality-ops/quality-page-access.js',entry),{headers});
  assert.equal(asset.status,200);
  const access=/^globalThis\.qualityPageAccess="([0-9a-f]{64})";\n$/.exec(await asset.text())?.[1];
  assert.ok(access,'没有宿主页面凭证');
  for(const pathname of ['quality-page-access.js','.quality-ops/quality-page-access.js']){
    const direct=await fetch(`http://127.0.0.1:${servicePort}/${pathname}`);
    assert.equal(direct.status,404);await direct.body?.cancel();
  }
  const call=async(path,body)=>fetch(new URL('api/page-call',new URL(plugin.service,entry)),{
    method:'POST',headers:{...headers,origin:'null','content-type':'text/plain'},body:JSON.stringify({path,method:'POST',body}),signal:AbortSignal.timeout(12000),
  });
  const result=await (key?call('pair',{gatewayKey:key}):call('connect',{pageAccess:access}));
  assert.equal(result.status,200,`连接失败：${(result.status===200?'':(await result.json()).error?.code)??'未知原因'}`);
  const {token}=await result.json();
  if(key){
    const service=`http://127.0.0.1:${servicePort}`;
    for(let sample=0;sample<8;sample++){
      await Bun.sleep(1000);
      const response=await fetch(`${service}/api/overview`,{headers:{'x-quality-session':token},signal:AbortSignal.timeout(5000)});
      assert.equal(response.status,200,'配对后插件后台没有保留已签发会话');
      await response.body?.cancel();
    }
  }
  return access;
}
try {
  assert.deepEqual(JSON.parse(await cli('plugin','list','--json'))??[],[]);
  await cli('plugin','add',location);
  await cli('plugin','options',location,JSON.stringify({port:servicePort}));
  const keyName=`quality-reconnect-${randomBytes(6).toString('hex')}`;
  const temporaryKey=(await cli('gateway-key','add',keyName)).trim();
  const keyLine=(await cli('gateway-key','list')).split('\n').find(line=>line.trim().split(/\s+/).includes(keyName));
  assert.ok(keyLine,'隔离管理密钥未创建');
  gatewayKeyId=keyLine.trim().split(/\s+/)[0];
  await cli('gateway-key','admin',gatewayKeyId,'local');
  const databasePath=join(data,'quality.sqlite');
  const seed=openStore(databasePath);
  seed.query("INSERT INTO deletions VALUES ('cold-start-check','image',0,1,?)").run(Date.now()-1);
  seed.close();
  phase='启动本机 Web 宿主';
  await startWeb();
  if(process.argv.includes('--http-only')){
    phase='隔离宿主首次授权';
    const first=await checkReconnect(temporaryKey);
    phase='隔离宿主重启后授权';
    await stopWeb();await startWeb();
    assert.ok(await checkReconnect()!==first,'后台没有换发凭证');
    console.log(JSON.stringify({transport:'native Magpie Web',reconnectedAfterRestart:true,productionWrites:0}));
  }else{
  phase='核对不开插件页时的后台任务';
  async function waitMaintenance(id,ms) {
    const deadline=Date.now()+ms;
    while(Date.now()<deadline){
      const db=openStore(databasePath);
      let present;
      try {present=!!db.query('SELECT 1 FROM deletions WHERE batch_id=?').get(id);} finally {db.close();}
      if(!present)return true;
      await Bun.sleep(250);
    }
    return false;
  }
  const backgroundBeforePage=await waitMaintenance('cold-start-check',5500);
  browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true,timeout:10000});
  const page=await browser.newPage();page.setDefaultTimeout(15000);
  const pairTrace=[];
  page.on('console',message=>{
    if(message.type()==='error' && /access-control|cross-origin|content security policy|preflight/i.test(message.text())) {
      pairTrace.push(message.text().replace(/https?:\/\/[^\s'"<>]+/g,'[url]').slice(0,240));
    }
  });
  page.on('response',response=>{
    const target=new URL(response.url());
    if(/\/api\/(?:pair|page-call)$/.test(target.pathname))pairTrace.push(`${target.origin===origin?'proxy':'direct'} ${response.request().method()} ${response.status()}`);
  });
  page.on('requestfailed',request=>{
    const target=new URL(request.url());
    if(/\/api\/(?:pair|page-call)$/.test(target.pathname))pairTrace.push(`${target.origin===origin?'proxy':'direct'} ${request.failure()?.errorText}`);
  });
  await page.goto(`${origin}/?k=${webKey}`,{waitUntil:'domcontentloaded'});
  phase='通过 Magpie 的侧栏打开插件';
  const tab=page.locator('button[data-plugin-page]').filter({hasText:/质量运维|Quality Operations/}).first();
  await tab.waitFor({state:'attached'});
  if(await tab.isVisible())await tab.click();else await tab.evaluate(button=>button.click());
  phase='验证沙箱页和页面配对';
  let frame;
  for(let attempt=0;attempt<60;attempt++){
    for(const candidate of page.frames().slice(1))if(await candidate.locator('[data-pair-key]').count().catch(()=>0)){frame=candidate;break;}
    if(frame)break;await Bun.sleep(250);
  }
  assert.ok(frame,'Magpie 内未找到插件配对页');
  assert.equal(await frame.evaluate(()=>self.origin),'null');
  await frame.locator('[data-pair-key]').fill(temporaryKey);
  await frame.locator('[data-pair-submit]').click();
  await frame.locator('[data-pair]').waitFor({state:'hidden',timeout:5000}).catch(async()=>{
    const reason=await frame.locator('[data-pair-error]').textContent();
    throw Error(`配对失败 ${reason} (${pairTrace.join(', ')})`);
  });
  await frame.getByText('供应商中暂无可用的 ChatGPT 账号。').waitFor();
  phase='在内嵌页面创建自定义分组';
  const groupCommands=[];
  let formBlocked=false;
  page.on('console',message=>{if(/blocked form submission/i.test(message.text()))formBlocked=true;});
  page.on('request',request=>{
    if(!new URL(request.url()).pathname.endsWith('/api/page-call'))return;
    const call=request.postDataJSON();
    if(call.path==='groups')groupCommands.push(call.body.action);
  });
  const groupDialog=frame.locator('[data-group-dialog]');
  const groupName='订阅测试组';
  await frame.getByRole('button',{name:'新建分组'}).click();
  await groupDialog.getByRole('textbox').fill(groupName);
  await groupDialog.getByRole('button',{name:'创建',exact:true}).click();
  await groupDialog.waitFor({state:'hidden',timeout:5000}).catch(()=>{
    throw Error(`创建后弹窗仍打开，分组请求数 ${groupCommands.length}，浏览器拦截表单 ${formBlocked}`);
  });
  await frame.getByRole('button',{name:new RegExp(`${groupName} · 0`)}).waitFor();
  assert.deepEqual(groupCommands,['create']);
  await frame.getByRole('button',{name:'新建分组'}).click();
  await groupDialog.getByRole('textbox').fill(groupName);
  await groupDialog.getByRole('textbox').press('Enter');
  await groupDialog.getByText('该组名已存在。').waitFor();
  await groupDialog.getByRole('button',{name:'取消'}).click();
  await frame.locator('[data-page=settings]').click();
  await frame.getByRole('group',{name:groupName,exact:true}).getByLabel('测试模型',{exact:true}).waitFor();
  phase='验证动态窗口设置与探针提示';
  const windowCard=frame.getByRole('region',{name:'质量检测',exact:true});
  const toggle=windowCard.getByRole('switch',{name:'动态检测'});
  const idle=windowCard.getByRole('spinbutton',{name:'闲置冷却时间（分钟）'});
  assert.equal(await toggle.isChecked(),false);
  await toggle.check();
  await idle.waitFor();
  assert.equal(await idle.inputValue(),'15');
  const coldStart=windowCard.getByRole('spinbutton',{name:'冷启动预检账号数'});
  const frequency=windowCard.getByRole('spinbutton',{name:'低频检测频率（分钟）',exact:true});
  const minimum=windowCard.getByRole('spinbutton',{name:'最低静置时长（分钟）',exact:true});
  assert.equal(await frequency.inputValue(),'60');assert.equal(await minimum.inputValue(),'10');
  assert.equal(await coldStart.inputValue(),'2');
  for(const input of [coldStart,idle,frequency,minimum])assert.ok(await input.evaluate(node=>!!node.closest('[data-round-wheel]')?.querySelector('.qo-round-track')));
  await coldStart.press('ArrowUp');
  await Bun.sleep(900);
  await idle.press('ArrowDown');
  await Bun.sleep(900);
  await frequency.press('ArrowDown');await Bun.sleep(900);
  await minimum.press('ArrowUp');await Bun.sleep(900);
  assert.equal(await frame.getByLabel('Codex 门票探针').isChecked(),true);
  assert.equal(await frame.getByLabel('糖果测试',{exact:true}).isChecked(),true);
  const verify=openStore(databasePath);
  try{
    const saved=JSON.parse(verify.query('SELECT settings_json FROM app_state WHERE singleton=1').get().settings_json);
    assert.deepEqual([saved.dynamicWindow,saved.idleMinutes,saved.coldStartCount,saved.probe,saved.candy],[true,14,3,true,true]);
    assert.deepEqual([saved.recoveryMinutes,saved.minimumRestMinutes],[59,11]);
  }finally{verify.close();}
  phase='在嵌入页保存网关密钥';
  const keyInput=frame.getByLabel('Magpie 网关密钥',{exact:true});
  await keyInput.fill(temporaryKey);
  await frame.locator('#qo-settings-title').click();
  await frame.getByText('已配置',{exact:true}).waitFor();
  assert.equal(await keyInput.inputValue(),'');
  assert.ok(await credentialStore(data).get('shared-gateway')===temporaryKey,'隔离凭据库回读不符');
  await page.close();
  const later=openStore(databasePath);
  later.query("INSERT INTO deletions VALUES ('after-close-check','image',0,1,?)").run(Date.now()-1);
  later.close();
  const backgroundAfterClose=await waitMaintenance('after-close-check',6500);
  assert.ok(backgroundAfterClose,'关闭页面后后台任务未运行');
  phase='重启隔离宿主并确认自动连接';
  await stopWeb();await startWeb();
  const reopened=await browser.newPage();
  await reopened.goto(`${origin}/?k=${webKey}`,{waitUntil:'domcontentloaded'});
  const reopenedTab=reopened.locator('button[data-plugin-page]').filter({hasText:/质量运维|Quality Operations/}).first();
  await reopenedTab.waitFor({state:'attached',timeout:15000});
  if(await reopenedTab.isVisible())await reopenedTab.click();else await reopenedTab.evaluate(button=>button.click());
  const deadline=Date.now()+20000;
  let reconnected=false;
  while(Date.now()<deadline && !reconnected){
    for(const candidate of reopened.frames().slice(1)){
      if(await candidate.getByText('供应商中暂无可用的 ChatGPT 账号。').isVisible().catch(()=>false)){reconnected=true;break;}
    }
    if(!reconnected)await Bun.sleep(250);
  }
  assert.ok(reconnected,'宿主重启后未免配对连接');
  console.log(JSON.stringify({embedded:true,profile:'isolated',sandboxOrigin:'null',paired:true,hostAccounts:0,settings:true,dynamicWindowSaved:true,probeEnabled:true,gatewayKeySaved:true,reconnectedAfterRestart:true,productionWrites:0,backgroundBeforePage,backgroundAfterClose}));
  }
} catch(error) {
  throw Error(`${phase}：${String(error.message).replaceAll(webKey,'[redacted]').replace(/\/_magpie\/plugin\/[^/\s]+/g,'/_magpie/plugin/[redacted]').slice(0,400)}`);
} finally {
  clearInterval(timer);await browser?.close();
  await stopWeb();
  if(gatewayKeyId)await cli('gateway-key','remove',gatewayKeyId).catch(()=>{});
  await credentialStore(data).remove('shared-gateway');
}
