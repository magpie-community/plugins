import { test,expect } from 'bun:test';
import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startService } from '../src/http/service.mjs';
import { browserPath } from '../src/render/capture.mjs';
import { FakeHost } from './support/fakes.mjs';
import {openStore} from '../src/db/open.mjs';
import {syncAccounts} from '../src/db/catalog.mjs';
import {appendHistory} from '../src/db/records.mjs';

test('HTML、探针和糖果题单测在列表重绘和页面重载后仍锁定，结束后恢复',async()=>{
  const values=new Map(),store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const host=new FakeHost();host.verifyManagementKey=async()=>{};
  let started,finish,submit;
  async function reply(result){started.resolve();await finish.promise;return result;}
  host.probeOnce=()=>reply({outcome:'pass'});
  host.runPinned=(_account,_settings,_input,instructions)=>reply(instructions.includes('HTML')
    ? {outcome:'unknown',code:'html_stream_failed'}:{outcome:'completed',text:'21'});
  const temp=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});const port=temp.port;await temp.stop(true);
  const service=startService({port,application:{directory:mkdtempSync(join(tmpdir(),'ops-manual-buttons-')),host,store,render:async()=>null}});
  let browser;
  try{
    browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true});
    const page=await browser.newPage();page.setDefaultTimeout(7000);
    const gatewayKey=crypto.randomUUID(),pair=async()=>{
      await page.locator('[data-pair-key]').fill(gatewayKey);await page.locator('[data-pair-submit]').click();
      await page.locator('[data-account="A"]').waitFor();
    };
    await page.goto(`http://127.0.0.1:${port}/`);await pair();
    for(const mode of ['html','probe','candy']){
      submit=Promise.withResolvers();started=Promise.withResolvers();finish=Promise.withResolvers();
      const received=Promise.withResolvers();
      await page.route('**/api/runs',async route=>{received.resolve();await submit.promise;await route.continue();},{times:1});
      const button=page.locator(`[data-account="A"] [data-manual-run="${mode}"]`);
      const other=page.locator(`[data-account="B"] [data-manual-run="${mode}"]`);
      await button.click();await received.promise;
      expect(await button.isDisabled()).toBe(true);
      const search=page.getByRole('searchbox',{name:'搜索账号',exact:true});
      await search.fill('ChatGPT A');await other.waitFor({state:'detached'});
      expect(await button.isDisabled(),`${mode} during submission after redraw`).toBe(true);
      await search.fill('');await other.waitFor();
      submit.resolve();await started.promise;
      await page.reload();await pair();
      expect(await button.isDisabled(),`${mode} while running after reload`).toBe(true);
      expect(await button.getAttribute('aria-busy')).toBe('true');
      expect(await button.evaluate(node=>Number(getComputedStyle(node).opacity))).toBeLessThan(1);
      expect(await other.isEnabled()).toBe(true);
      finish.resolve();
      await page.locator(`[data-account="A"] [data-manual-run="${mode}"]:enabled`).waitFor();
    }
  }finally{submit?.resolve();finish?.resolve();await browser?.close();await service.stop();}
},45000);

test('历史日期时间单行、长账号下拉项完整，双额度刷新倒计时自动更新',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'ops-history-layout-'));
  const db=openStore(join(directory,'quality.sqlite')),host=new FakeHost(),now=Date.now();
  const longName=`${'long-account-name-'.repeat(6)}@example.test`;
  host.rows[0].label=longName;
  const quota={...host.status.quota,report:{readAt:now,windows:[
    {label:'5 小时',used:12,resetAt:now+4*3600000+20*60000},{label:'周额度',used:27,resetAt:now+36*3600000},
  ]}};
  host.quotaSnapshot=async()=>new Map([['A',{quota}]]);
  host.eligibility=async account=>account.accountKey==='A'?{...host.status,quota}:host.status;
  host.verifyManagementKey=async()=>{};
  syncAccounts(db,host.rows,'lab');
  for(const account of host.rows)appendHistory(db,{job_id:`history-${account.accountKey}`,account_key:account.accountKey,source:'manual'},
    {ruleId:null,label:account.label,started:now,finished:now,category:'pass',beforeQuality:'healthy',afterQuality:'healthy',beforeOn:1,actionStatus:'none',evidence:[]},
    {items:['probe'],model:'gpt-test',effort:'medium'});
  db.close();
  const values=new Map(),store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const temp=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});const port=temp.port;await temp.stop(true);
  const service=startService({port,application:{directory,host,store,render:null}});
  let browser;
  try{
    browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true});
    const page=await browser.newPage();page.setDefaultTimeout(7000);await page.clock.setFixedTime(now);
    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator('[data-pair-key]').fill(crypto.randomUUID());await page.locator('[data-pair-submit]').click();
    const account=page.locator('[data-account="A"]'),countdowns=account.locator('.qo-quota-countdown');
    for(const width of [320,1280]){
      await page.setViewportSize({width,height:800});
      await countdowns.last().waitFor();
      expect(await countdowns.allTextContents(),`quota countdowns at ${width}px`).toEqual(['剩 4 小时刷新','剩 36 小时刷新']);
      expect(await countdowns.last().evaluate(node=>node.getBoundingClientRect().right<=node.closest('td').getBoundingClientRect().right)).toBe(true);
      await page.locator('[data-page=history]').click();
      const select=page.getByLabel('按账号筛选'),option=select.locator('option[value="A"]');
      await select.click();
      expect(await option.evaluate(node=>{
        const range=document.createRange();range.selectNodeContents(node);
        const bounds=node.getBoundingClientRect(),lines=[...range.getClientRects()];
        return lines.length>0 && lines.every(line=>line.width>0 && line.left>=bounds.left && line.right<=Math.min(bounds.right,innerWidth)+1);
      })).toBe(true);
      const response=page.waitForResponse(reply=>new URL(reply.url()).searchParams.get('accountKey')==='A');
      await option.click();await response;
      const records=page.locator('[data-history] tr');
      await records.first().waitFor();
      await page.waitForFunction(()=>document.querySelectorAll('[data-history] tr').length===1);
      expect(await records.first().getByText(longName,{exact:true}).count()).toBe(1);
      expect(await records.first().locator('time').evaluate(node=>{
        const range=document.createRange();range.selectNodeContents(node);
        const [line,...more]=range.getClientRects(),cell=node.parentElement.getBoundingClientRect();
        return !!line && !more.length && line.right<=cell.right && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(node.textContent);
      })).toBe(true);
      await select.selectOption('');
      await page.locator('[data-page=accounts]').click();
    }
    await page.clock.setFixedTime(now+4*3600000);
    await page.locator('[data-page=accounts]').click();
    await countdowns.first().getByText('不足 1 小时刷新',{exact:true}).waitFor();
    expect(await countdowns.last().textContent()).toBe('剩 32 小时刷新');
    await page.clock.setFixedTime(now+5*3600000);
    await page.locator('[data-page=accounts]').click();
    await countdowns.first().waitFor({state:'hidden'});
    expect(await countdowns.last().textContent()).toBe('剩 31 小时刷新');

    await page.locator('[data-page=history]').click();
    const matching=page.locator('[data-history] tr').filter({hasText:longName});
    const button=matching.getByRole('button',{name:'删除这条测试记录'}),disc=button.locator('.qo-record-delete-disc');
    await button.hover();
    expect(await button.locator('.qo-record-delete-mark').evaluate(async node=>{
      const style=getComputedStyle(node),source=style.backgroundImage.match(/^url\("([^"]+)"\)/)?.[1];
      if(!source || !style.backgroundBlendMode.includes('darken'))return false;
      const image=new Image();image.src=source;await image.decode();
      return image.naturalWidth===128 && getComputedStyle(node).transform==='none';
    })).toBe(true);
    const normalWidth=(await disc.boundingBox()).width;
    expect(await disc.evaluate(node=>node.getAnimations().length)).toBe(0);
    await page.mouse.down();
    await disc.evaluate(async node=>await Promise.all(node.getAnimations().map(animation=>animation.finished)));
    expect((await disc.boundingBox()).width).toBeLessThan(normalWidth*.90);
    expect(await button.locator('.qo-record-delete-mark').evaluate(node=>getComputedStyle(node).transform)).toBe('none');
    const rebound=page.waitForFunction(()=>[...document.querySelectorAll('.qo-record-delete[data-releasing] .qo-record-delete-disc')]
      .some(node=>node.getAnimations().some(animation=>animation.effect.getKeyframes().some(frame=>frame.transform==='scale(1.045)'))));
    const deleted=page.waitForResponse(reply=>new URL(reply.url()).pathname==='/api/deletions');
    await page.mouse.up();await rebound;
    expect((await deleted).ok()).toBe(true);
    await matching.waitFor({state:'detached'});
  }finally{await browser?.close();await service.stop();}
},45000);

test('到期重置卡不显示为可用，剩余卡继续倒计时，确认时重新校验',async()=>{
  const values=new Map();
  const store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const tempServer=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});const port=tempServer.port;await tempServer.stop(true);
  const host=new FakeHost(),readAt=Date.now(),first=readAt+30000,last=readAt+2*86400000;
  const resetInfo=(count,until,each)=>({login:'ok',quota:{...host.status.quota,report:{readAt,windows:[],resets:{count,until,each}}}});
  host.quotaSnapshot=async()=>new Map([['A',resetInfo(2,last,[first,last])],['B',resetInfo(1,readAt-1000,[])]]);
  host.verifyManagementKey=async()=>{};
  const used=[];host.useReset=async account=>{used.push(account.accountKey);return {code:'reset'};};
  const service=startService({port,application:{directory:mkdtempSync(join(tmpdir(),'ops-reset-expiry-')),host,store,render:null}});
  let browser;
  try{
    browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true});
    const page=await browser.newPage({reducedMotion:'reduce'});page.setDefaultTimeout(7000);
    await page.clock.setFixedTime(readAt);
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('[data-pair-key]').fill(crypto.randomUUID());await page.locator('[data-pair-submit]').click();
    const firstAccount=page.locator('[data-account="A"]'),secondAccount=page.locator('[data-account="B"]');
    await secondAccount.getByText('重置卡已到期',{exact:true}).waitFor();
    expect(await secondAccount.locator('[data-use-reset]').isDisabled()).toBe(true);
    const use=firstAccount.locator('[data-use-reset]');
    await use.locator('.qo-reset-count').getByText('2',{exact:true}).waitFor();
    await page.clock.setFixedTime(first+1000);
    await page.locator('[data-page=accounts]').click();
    await use.locator('.qo-reset-count').getByText('1',{exact:true}).waitFor();
    expect(await firstAccount.locator('.qo-reset-info').getAttribute('data-reset-until')).toBe(String(last));
    await use.click();
    const confirm=page.locator('[data-reset-submit]');await confirm.waitFor();
    await page.clock.setFixedTime(last+1000);await confirm.click();
    await page.locator('[data-feedback]').getByText(/未使用重置卡/).waitFor();
    expect(used).toEqual([]);
    expect(await use.isDisabled()).toBe(true);
  }finally{await browser?.close();await service.stop();}
},35000);

test('真实浏览器配对、勾选、单项检测、历史和设置',async()=>{
  const values=new Map();
  const store={get:async key=>values.get(key),set:async(key,value)=>values.set(key,value),remove:async key=>values.delete(key)};
  const tempServer=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});const port=tempServer.port;await tempServer.stop(true);
  const host=new FakeHost();
  host.rows[0].plan='plus';
  let concurrencyLimit=null;
  const concurrencyForAccount=()=>({used:0,limit:concurrencyLimit??0,override:concurrencyLimit});
  host.accountConcurrency=async()=>new Map([['A',concurrencyForAccount()]]);
  host.setAccountConcurrency=async(key,limit)=>{expect(key).toBe('A');concurrencyLimit=limit;return concurrencyForAccount();};
  const paidUntil=Date.now()+2*3600000;
  const firstResetExpiry=Date.now()+5*86400000+3*3600000,secondResetExpiry=firstResetExpiry+7*86400000;
  host.quotaSnapshot=async()=>new Map([['A',{quota:{five:{state:'unknown'},week:{state:'unknown'},report:{plan:'plus',readAt:1,paidUntil,windows:[],resets:{count:0,until:null,each:[]}}}}]]);
  let passthroughEnabled=false;
  host.ticketStatus=async()=>({state:passthroughEnabled?'enabled':'missing'});
  host.configureTicketHeader=async enabled=>{passthroughEnabled=enabled;return host.ticketStatus();};
  const quotaCalls=[];
  const quotaReply=Promise.withResolvers();
  let signedOut=false,resetCount=1;
  host.refreshQuotaForDisplay=async account=>{
    quotaCalls.push(account.accountKey);
    if(signedOut)return {login:'required'};
    const quota=await quotaReply.promise;
    return {login:'ok',quota:{...quota,report:{...quota.report,resets:{...quota.report.resets,count:resetCount}}}};
  };
  const service=startService({port,application:{directory:mkdtempSync(join(tmpdir(),'ops-ui-')),host,store}});
  let browser;
  try {
    browser=await chromium.launch({executablePath:browserPath(),headless:true,chromiumSandbox:true,timeout:7000});
    const page=await browser.newPage();page.setDefaultTimeout(6000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    if(errors.length)throw Error(errors.join('\n'));
    const pairingField=page.locator('[data-pair-key]');
    const dialog=page.getByRole('dialog',{name:'连接本机插件'});
    await dialog.getByText('配对码连接',{exact:true}).waitFor();
    expect(await dialog.getByText('或在Magpie网关中开启局域网共享并粘贴网关密钥',{exact:true}).isVisible()).toBe(true);
    expect(await dialog.getByText(/配对脚本|一次性配对码|scripts\/pair/).count()).toBe(0);
    const gatewayKey=crypto.randomUUID();
    const managedKeys=new Set([gatewayKey]);
    host.verifyManagementKey=async input=>{if(!managedKeys.has(input))throw Error('gateway_management_required');};
    await pairingField.fill('wrong-management-key-for-test');
    await page.getByLabel('网关密钥',{exact:true}).waitFor();
    await page.locator('[data-pair-submit]').click();
    await page.locator('[data-pair-error]').filter({hasText:'管理 API'}).waitFor();
    await pairingField.fill(gatewayKey);await pairingField.press('Enter');
    await page.locator('[data-account="A"]').waitFor();
    expect(await page.locator('[data-account="A"] .qo-reset-info').isVisible()).toBe(false);
    expect(await page.locator('[data-account="A"] [data-use-reset]').isDisabled()).toBe(true);
    const unlimited=page.getByRole('button',{name:'ChatGPT A 网关并发上限：不限'});
    const pill=page.locator('[data-account="A"] .qo-seat-load');
    await page.locator('[data-account="A"] .qo-subscription-term').waitFor();
    expect(await page.locator('[data-account="A"]').evaluate(row=>{
      const rect=selector=>row.querySelector(selector).getBoundingClientRect();
      const badge=rect('.qo-account-plan'),name=rect('.qo-account-link'),term=rect('.qo-subscription-term'),seats=rect('.qo-seat-load');
      return badge.right<name.left && Math.abs(name.left-term.left)<1 && Math.abs(name.left-seats.left)<1 && name.top<term.top && term.top<seats.top;
    })).toBe(true);
    const displayWidth=(await unlimited.boundingBox()).width;
    expect(await pill.evaluate(async node=>{
      const icon=getComputedStyle(node,'::before').maskImage.match(/^url\("(.+\/seat-tune\.png)"\)$/)?.[1];
      if(!icon)return false;
      const asset=new Image();asset.src=icon;await asset.decode();return asset.naturalWidth>0;
    })).toBe(true);
    await unlimited.click();
    const seatLimit=page.getByRole('textbox',{name:'ChatGPT A 网关并发上限'});
    expect(await seatLimit.evaluate(node=>node.closest('.qo-seat-load')!==null)).toBe(true);
    expect((await seatLimit.boundingBox()).width).toBe(displayWidth);
    expect(await seatLimit.evaluate(node=>getComputedStyle(node).borderWidth)).toBe('0px');
    await seatLimit.fill('3');
    expect(concurrencyLimit).toBeNull();
    await page.getByRole('searchbox',{name:'搜索账号'}).click();
    const updatedLimit=page.getByRole('button',{name:'ChatGPT A 网关并发上限：3'});
    await updatedLimit.waitFor();expect(concurrencyLimit).toBe(3);
    await updatedLimit.click();
    await seatLimit.fill('7');await seatLimit.press('Escape');
    await updatedLimit.waitFor();expect(concurrencyLimit).toBe(3);
    await updatedLimit.click();
    await seatLimit.fill('');await seatLimit.press('Enter');
    await page.getByRole('button',{name:'ChatGPT A 网关并发上限：不限'}).waitFor();expect(concurrencyLimit).toBeNull();
    const refreshQuota=page.locator('[data-refresh-quota="A"]');
    const accountsPanel=page.locator('[data-panel=accounts]');
    expect(await accountsPanel.locator('thead input[type=checkbox]').count()).toBe(0);
    const names=accountsPanel.locator('tbody tr[data-account]');
    const order=()=>names.evaluateAll(rows=>rows.map(row=>row.dataset.account));
    const nameSort=page.locator('[data-account-sort=name]');
    await nameSort.click();expect(await order()).toEqual(['A','B']);
    await nameSort.click();expect(await order()).toEqual(['B','A']);
    await accountsPanel.getByRole('button',{name:'新建分组'}).click();
    await page.getByRole('textbox',{name:'新分组名称'}).fill('Free');
    await page.getByRole('button',{name:'创建',exact:true}).click();
    await accountsPanel.locator('[data-group-dialog]').waitFor({state:'hidden'});
    const originalAccounts=host.rows;
    host.rows=[...originalAccounts,...Array.from({length:36},(_,index)=>{
      const key=`scroll-${index}`;
      return {...originalAccounts[0],accountKey:key,hostId:key,pin:`codex/${key}`,label:index===4?`${key}-${'very-long-account-name-'.repeat(6)}@example.test`:key,user:`${key}@example.test`};
    })];
    await page.locator('[data-page=accounts]').click();
    const deepBox=page.locator('[data-account="scroll-4"] input[type=checkbox]');
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:720});
      await deepBox.evaluate(node=>node.scrollIntoView({block:'center'}));
      const position=await page.evaluate(()=>scrollY);
      expect(position).toBeGreaterThan(720);
      await deepBox.check();
      expect(await deepBox.evaluate(node=>node===document.activeElement)).toBe(true);
      expect(await page.evaluate(()=>scrollY)).toBe(position);
      await page.keyboard.press('Space');
      expect(await deepBox.isChecked()).toBe(false);
      expect(await page.evaluate(()=>scrollY)).toBe(position);
      await deepBox.check();
      await deepBox.click({button:'right'});
      await page.getByRole('button',{name:'移动到Free',exact:true}).waitFor();
      expect(await page.evaluate(()=>scrollY)).toBe(position);
      await page.keyboard.press('Escape');
      expect(await page.evaluate(()=>scrollY)).toBe(position);
      await deepBox.uncheck();
      await page.route('**/api/accounts/scroll-4/quota',route=>route.fulfill({json:{quota:null,resetCredits:null,login:'ok',resetRead:true,plan:'plus'}}));
      const deepRow=page.locator('[data-account="scroll-4"]');
      for(const [control,message] of [['data-refresh-quota','Magpie 暂无有效额度读数'],['data-refresh-reset','重置卡已刷新']]){
        const button=deepRow.locator(`[${control}]`);
        await button.evaluate(node=>node.scrollIntoView({block:'center'}));
        const before=await page.evaluate(()=>scrollY);
        expect(before).toBeGreaterThan(720);
        await button.click();
        expect(await page.evaluate(()=>scrollY)).toBe(before);
        await deepRow.getByRole('status').filter({hasText:message}).waitFor();
        expect(Math.abs(await page.evaluate(()=>scrollY)-before)).toBeLessThan(24);
      }
      await page.unroute('**/api/accounts/scroll-4/quota');
      const deepAccount=deepRow.locator('[data-open-account]');
      expect(await deepAccount.evaluate(node=>{
        const range=document.createRange();range.selectNodeContents(node);
        const box=node.getBoundingClientRect(),lines=[...range.getClientRects()];
        return node.textContent.endsWith('@example.test') && lines.length>1 && lines.every(line=>line.right<=box.right+1 && line.bottom<=box.bottom+1);
      })).toBe(true);
      await deepAccount.evaluate(node=>node.scrollIntoView({block:'center'}));
      const listOffset=await page.evaluate(()=>scrollY);
      await deepAccount.click();
      await page.locator('[data-close-account]').click();
      expect(await page.evaluate(()=>scrollY)).toBe(listOffset);
      expect(await deepAccount.evaluate(node=>node===document.activeElement)).toBe(true);
    }
    expect(await accountsPanel.getByRole('button',{name:'Free 分组操作'}).count()).toBe(0);
    host.rows=originalAccounts;
    await page.locator('[data-page=accounts]').click();
    await deepBox.waitFor({state:'detached'});
    await page.getByRole('checkbox',{name:'选择 ChatGPT A 用于批量检测'}).check();
    await page.getByRole('checkbox',{name:'选择 ChatGPT B 用于批量检测'}).check();
    await page.locator('[data-account="B"]').click({button:'right'});
    await page.getByRole('button',{name:'移动到Free',exact:true}).click();
    await accountsPanel.getByRole('button',{name:/Free · 2/}).waitFor();
    await page.locator('[data-account="A"]').click({button:'right'});
    await page.getByRole('button',{name:'移动到未分组',exact:true}).click();
    const fold=accountsPanel.getByRole('button',{name:/Free · 1/});
    await fold.click();expect(await order()).toEqual(['A']);
    const search=page.getByRole('searchbox',{name:'搜索账号'});
    await search.fill('b@example.test');expect(await order()).toEqual(['B']);
    await search.fill('');expect(await order()).toEqual(['A']);
    await fold.click();expect(await order()).toEqual(['B','A']);
    await accountsPanel.getByRole('button',{name:'新建分组'}).click();
    await page.getByRole('textbox',{name:'新分组名称'}).fill('Plus');
    await page.getByRole('button',{name:'创建',exact:true}).click();
    await accountsPanel.locator('[data-group-dialog]').waitFor({state:'hidden'});
    await page.locator('[data-page=settings]').click();
    const groupRow=page.getByRole('group',{name:'Free',exact:true});
    const groupModel=groupRow.getByLabel('测试模型',{exact:true});
    await groupModel.dblclick();await groupModel.fill('gpt-test-group');await groupModel.press('Tab');
    await page.waitForFunction(()=>document.querySelector('[aria-label="Free"] [name=modelChoice]')?.value==='gpt-test-group');
    expect(await page.getByRole('group',{name:'Plus',exact:true}).getByLabel('测试模型',{exact:true}).inputValue()).toBe('gpt-test');
    expect(await page.getByRole('group',{name:'未分组',exact:true}).getByLabel('测试模型',{exact:true}).inputValue()).toBe('gpt-test');
    await groupRow.getByLabel('糖果测试').uncheck();
    await page.waitForFunction(()=>!document.querySelector('[aria-label="Free"]').inert);
    expect(await page.getByRole('group',{name:'Plus',exact:true}).getByLabel('糖果测试').isChecked()).toBe(true);
    await page.locator('[data-page=accounts]').click();
    await fold.click({button:'right'});await accountsPanel.getByRole('button',{name:'删除分组',exact:true}).click();
    await accountsPanel.getByRole('dialog').getByRole('button',{name:'删除分组',exact:true}).click();
    await fold.waitFor({state:'detached'});expect(await order()).toEqual(['B','A']);
    await page.emulateMedia({reducedMotion:'no-preference'});
    expect(await page.locator('[data-account="A"] .qo-account-plan').textContent()).toBe('plus');
    await page.locator('[data-account="A"] time[data-paid-until]').filter({hasText:'剩 2 小时'}).waitFor();
    await refreshQuota.hover();
    expect(await refreshQuota.getAttribute('data-motion')).toBeNull();
    await page.mouse.down();
    expect(await refreshQuota.locator('.qo-refresh-glyph').evaluate(node=>getComputedStyle(node).scale)).toBe('0.9');
    expect(quotaCalls).toHaveLength(0);
    await page.mouse.up();
    expect(await refreshQuota.locator('.qo-refresh-glyph').evaluate(glyph=>glyph.getAnimations()[0]?.effect.getKeyframes().some(frame=>frame.transform==='rotate(370deg)'))).toBe(true);
    const quotaCell=page.locator('[data-account="A"] .qo-cell-quota');
    await quotaCell.getByRole('status').filter({hasText:'正在查询'}).waitFor();
    const readAt=await page.evaluate(()=>new Date(2026,11,3,16,27,30).getTime());
    quotaReply.resolve({five:{state:'unknown'},week:{state:'unknown'},report:{plan:'free',readAt,windows:[{label:'30 天',used:0},{label:'图像生成',text:'Unknown'}],resets:{count:1,until:secondResetExpiry,each:[secondResetExpiry,firstResetExpiry]}}});
    await quotaCell.getByRole('progressbar',{name:'30 天额度已用 0%'}).waitFor();
    await quotaCell.getByRole('status').filter({hasText:'查询完成'}).waitFor();
    expect(await page.locator('[data-account="A"] .qo-account-plan').textContent()).toBe('free');
    expect(await page.locator('[data-account="A"] [data-paid-until]').count()).toBe(0);
    await search.fill('plus');expect(await order()).toEqual([]);
    await search.fill('free');expect(await order()).toEqual(['A']);
    await search.fill('');
    expect(await quotaCell.getByText(/图像生成/).count()).toBe(0);
    expect(await quotaCell.getByRole('status').textContent()).toBe('查询完成');
    expect(await quotaCell.locator('.qo-quota-readout time').count()).toBe(0);
    expect(await quotaCell.getByText('16:27',{exact:true}).count()).toBe(0);
    expect(quotaCalls).toEqual(['A']);
    signedOut=true;
    await refreshQuota.click();
    await quotaCell.getByRole('status').filter({hasText:'此账号需要在 Magpie 重新登录'}).waitFor();
    expect(await quotaCell.getByRole('progressbar').count()).toBe(0);
    signedOut=false;
    await refreshQuota.click();
    await quotaCell.getByRole('status').filter({hasText:'查询完成'}).waitFor();
    const resetRefresh=quotaCell.getByRole('button',{name:'刷新 ChatGPT A 的重置卡'});
    const resetRoutes=[];
    const recordReset=request=>{if(request.method()==='POST')resetRoutes.push(new URL(request.url()).pathname);};
    page.on('request',recordReset);
    await resetRefresh.click();
    await quotaCell.getByRole('status').filter({hasText:'重置卡已刷新'}).waitFor();
    expect(resetRoutes.filter(path=>path.startsWith('/api/accounts/'))).toEqual(['/api/accounts/A/quota']);
    const expiry=quotaCell.locator('.qo-reset-info');
    expect(await expiry.textContent()).toBe('重置卡剩 5 天到期');
    expect(await expiry.getAttribute('title')).toBeNull();
    const useReset=quotaCell.getByRole('button',{name:'使用重置卡'});
    for(const width of [320,768,1120,1200,1440]){
      await page.setViewportSize({width,height:750});
      const alignment=await quotaCell.evaluate(cell=>{
        const rect=selector=>cell.querySelector(selector).getBoundingClientRect();
        const center=box=>box.top+box.height/2;
        const quota=rect('.qo-quota-readout'),expiry=rect('.qo-reset-info');
        const quotaRefresh=rect('[data-refresh-quota]'),resetRefresh=rect('[data-refresh-reset]'),use=rect('[data-use-reset]');
        const expiryText=document.createRange();expiryText.selectNodeContents(cell.querySelector('.qo-reset-info'));
        return {
          refreshX:Math.abs(quotaRefresh.left-resetRefresh.left),textX:Math.abs(quota.left-expiry.left),
          quotaY:Math.abs(center(quotaRefresh)-center(quota)),expiryY:Math.abs(center(resetRefresh)-center(expiry)),
          cardY:Math.abs(center(use)-center(expiry)),
          cardGap:use.left-expiryText.getBoundingClientRect().right,
        };
      });
      for(const offset of ['refreshX','textX','quotaY','expiryY','cardY'])expect(alignment[offset],`${offset} at ${width}px`).toBeLessThan(2);
      expect(alignment.cardGap,`card clearance at ${width}px`).toBeGreaterThan(1);
    }
    await page.setViewportSize({width:1280,height:720});
    const stack=useReset.locator('.qo-reset-stack');
    const card=stack.locator('.qo-reset-card-front');
    const particles=stack.locator('.qo-reset-foil');
    const resetDialog=page.locator('[data-reset-dialog]');
    expect(await useReset.isEnabled()).toBe(true);
    expect(await stack.getAttribute('aria-hidden')).toBe('true');
    expect(await stack.locator('.qo-reset-card').count()).toBe(1);
    expect(await card.evaluate(async node=>{
      const background=getComputedStyle(node).backgroundImage;
      const url=background.match(/^url\("(.+\/reset-card-foil\.png)"\)$/)?.[1];
      if(!url)return false;
      const asset=new Image();asset.src=url;await asset.decode();
      return asset.naturalWidth>asset.naturalHeight;
    })).toBe(true);
    for(const count of [2,8]){
      resetCount=count;
      await resetRefresh.click();
      await page.locator(`[data-account="A"] .qo-reset-stack[data-cards="${Math.min(5,count)}"]`).waitFor();
      expect(await stack.locator('.qo-reset-card').count()).toBe(Math.min(5,count));
      expect(await useReset.locator('.qo-reset-count').textContent()).toBe(String(count));
      expect(await expiry.getAttribute('data-reset-until')).toBe(String(firstResetExpiry));
      expect(await expiry.textContent()).toBe('重置卡剩 5 天到期');
    }
    await useReset.hover();
    expect(await card.evaluate(node=>node.getAnimations().length)).toBe(0);
    expect(await particles.isVisible()).toBe(false);
    await page.mouse.down();
    expect(await useReset.getAttribute('data-reset-motion')).toBe('pressed');
    expect(await resetDialog.isVisible()).toBe(false);
    await page.mouse.up();
    expect(await useReset.getAttribute('data-reset-motion')).toBe('dispersing');
    expect(await resetDialog.isVisible()).toBe(false);
    const particleCanvas=await particles.elementHandle();
    await page.waitForFunction(canvas=>{
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      return pixels.some((value,index)=>index%4===3 && value>0);
    },particleCanvas);
    await page.waitForFunction(canvas=>{
      const target=canvas.closest('tr').querySelector('[data-open-account]').getBoundingClientRect();
      const box=canvas.getBoundingClientRect(),scale=canvas.width/box.width;
      const left=Math.round((target.left+target.width/2-box.left-8)*scale);
      const top=Math.round((target.top+target.height/2-box.top-8)*scale);
      const pixels=canvas.getContext('2d').getImageData(left,top,16*scale,16*scale).data;
      return pixels.some((value,index)=>index%4===3 && value>0);
    },particleCanvas);
    await particleCanvas.dispose();
    await resetDialog.waitFor();
    expect(await card.evaluate(node=>getComputedStyle(node).opacity)).toBe('0');
    expect(await particles.isVisible()).toBe(false);
    expect(await stack.locator('.qo-reset-landing').count()).toBe(0);
    await resetDialog.getByRole('button',{name:'取消'}).click();
    await quotaCell.locator('[data-reset-motion="rewinding"]').waitFor();
    expect(await card.evaluate(node=>node.getAnimations().some(animation=>animation.playbackRate<0))).toBe(true);
    await quotaCell.locator('[data-reset-motion]').waitFor({state:'detached'});
    expect(await card.evaluate(node=>getComputedStyle(node).opacity)).toBe('1');
    expect(await particles.isVisible()).toBe(false);
    await page.emulateMedia({reducedMotion:'reduce'});
    await useReset.press('Enter');
    expect(await resetDialog.isVisible()).toBe(true);
    await resetDialog.getByRole('button',{name:'取消'}).click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    expect(resetRoutes.filter(path=>path.startsWith('/api/accounts/'))).toEqual(Array(3).fill('/api/accounts/A/quota'));
    const spent=[];
    host.useReset=async account=>{spent.push(account.accountKey);resetCount--;return {code:'reset'};};
    await useReset.click();await resetDialog.waitFor();
    expect(spent).toEqual([]);
    const receipt=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/accounts/A/reset');
    await resetDialog.getByRole('button',{name:'确认使用'}).click();
    expect(await (await receipt).json()).toEqual({code:'reset',refreshed:true});
    expect(spent).toEqual(['A']);
    await useReset.locator('.qo-reset-count').filter({hasText:/^7$/}).waitFor();
    await page.locator('[data-feedback]').filter({hasText:'已使用重置卡'}).waitFor();
    page.off('request',recordReset);
    expect(resetRoutes.filter(path=>path.endsWith('/reset'))).toEqual(['/api/accounts/A/reset']);
    expect(values.get('shared-gateway')).toBe(gatewayKey);
    await page.reload();
    await pairingField.fill(gatewayKey);await page.locator('[data-pair-submit]').click();
    await page.locator('[data-account="A"]').waitFor();
    expect(await page.locator('[data-account="A"] .qo-account-plan').textContent()).toBe('free');
    await page.locator('[data-page=settings]').click();
    await page.getByText('门票透传待配置',{exact:true}).waitFor();
    const concurrency=page.getByRole('region',{name:'质量检测',exact:true}).getByRole('spinbutton',{name:'并发'});
    expect(await concurrency.inputValue()).toBe('2');
    const savedLimit=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/settings' && response.request().postDataJSON()?.patch?.detectionConcurrency===3);
    await concurrency.press('ArrowUp');
    expect((await (await savedLimit).json()).settings.detectionConcurrency).toBe(3);
    const htmlWheel=page.getByRole('region',{name:'HTML 检测',exact:true}).getByRole('spinbutton',{name:'并发'});
    expect(await htmlWheel.inputValue()).toBe('2');
    const htmlSave=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/settings' && response.request().postDataJSON()?.patch?.htmlConcurrency===1);
    await htmlWheel.press('ArrowDown');
    expect((await (await htmlSave).json()).settings).toMatchObject({detectionConcurrency:3,htmlConcurrency:1});
    expect(passthroughEnabled).toBe(false);
    const enableTicket=page.getByRole('button',{name:'一键配置门票透传'});
    const restoreTicket=page.getByRole('button',{name:'还原门票透传配置'});
    expect(await restoreTicket.isVisible()).toBe(true);
    expect(await restoreTicket.isDisabled()).toBe(true);
    await enableTicket.click();
    await page.getByText('门票透传已就绪',{exact:true}).waitFor();
    const ticketGlyph=page.locator('[data-ticket-glyph]');
    await ticketGlyph.waitFor();
    expect(await ticketGlyph.evaluate(node=>getComputedStyle(node).animationName)).toBe('qo-ticket-in');
    await page.emulateMedia({reducedMotion:'reduce'});
    expect(await ticketGlyph.evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    expect(passthroughEnabled).toBe(true);
    expect(await enableTicket.isVisible()).toBe(true);
    expect(await enableTicket.isDisabled()).toBe(true);
    await restoreTicket.click();
    await page.getByText('门票透传待配置',{exact:true}).waitFor();
    expect(passthroughEnabled).toBe(false);
    expect(await enableTicket.isEnabled()).toBe(true);
    expect(await page.locator('#qo-settings').getByText(/上次质量检测|下次质量检测|需要重新登录或处于 429/).count()).toBe(0);
    const master=page.getByRole('switch',{name:'质量运维总开关'});
    expect(await master.isChecked()).toBe(true);
    await master.uncheck();await page.locator('[data-master-label]').filter({hasText:'已暂停'}).waitFor();
    await page.locator('[data-page=accounts]').click();
    const pausedRow=page.locator('[data-account="A"]');
    expect(await pausedRow.locator('[data-manual-run=probe]').isDisabled()).toBe(true);
    expect(await pausedRow.locator('[data-manual-run=candy]').isDisabled()).toBe(true);
    expect(await pausedRow.locator('[data-manual-run=html]').isEnabled()).toBe(true);
    expect(await pausedRow.locator('[data-refresh-quota]').isEnabled()).toBe(true);
    await pausedRow.locator('[data-refresh-reset]').click();
    await pausedRow.getByRole('status').filter({hasText:'重置卡已刷新'}).waitFor();
    expect(await pausedRow.locator('[data-use-reset]').isEnabled()).toBe(true);
    await master.check();
    await page.locator('[data-master-label]').filter({hasText:'已开启'}).waitFor();
    await page.locator('[data-page=accounts]').click();
    await page.locator('[data-selected]').filter({hasText:/上次质量检测.*下次质量检测/}).waitFor();
    await page.waitForFunction(()=>document.querySelector('[data-model-summary]').textContent.includes('gpt-test'));
    await page.locator('[data-account="A"] [data-manual-run=candy]').click();
    await page.locator('[data-account="A"] .qo-last-quality time').waitFor();
    expect(await page.locator('[data-account="A"] .qo-cell-quality small').count()).toBe(0);
    await page.locator('[data-page=history]').click();
    const historyRequest=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/history');
    await page.getByRole('button',{name:'刷新测试历史'}).click();await historyRequest;
    await page.locator('[data-history] input[data-record]').waitFor();
    expect(await page.locator('[data-history-range]').textContent()).toContain('共 1 条');
    const historySearch=page.getByRole('searchbox',{name:'搜索历史账号'});
    await historySearch.fill('B@EXAMPLE.TEST');await page.locator('[data-history-range]').getByText('共 0 条').waitFor();
    await historySearch.fill('A@EXAMPLE.TEST');await page.locator('[data-history-range]').filter({hasText:'共 1 条'}).waitFor();
    await historySearch.fill('');
    await page.locator('[data-page=accounts]').click();
    const readEligibility=host.eligibility.bind(host);
    host.eligibility=async account=>account.accountKey==='B'?{...host.status,login:'required'}:readEligibility(account);
    await page.locator('[data-account="B"] [data-manual-run=probe]').click();
    await page.locator('[data-account="B"] [data-open-account]').click();
    const detailRows=page.locator('[data-detail-rows]');
    await detailRows.locator('.qo-log-name').getByText('探针',{exact:true}).waitFor();
    await detailRows.getByText('探针 需要重新登录',{exact:false}).waitFor();
    await page.locator('[data-close-account]').click();
    await page.locator('[data-page=history]').click();
    await page.getByLabel('按检测来源筛选').selectOption('manual');
    const skippedProbe=page.locator('[data-history] tr').filter({hasText:'ChatGPT B'});
    await skippedProbe.getByText('探针 需要重新登录',{exact:false}).waitFor();
    expect(await skippedProbe.getByText('手动单测',{exact:true}).count()).toBe(1);
    await page.getByLabel('按检测来源筛选').selectOption('scheduled');
    await skippedProbe.waitFor({state:'detached'});
    await page.getByLabel('按检测来源筛选').selectOption('');
    host.eligibility=readEligibility;
    const previewDirectory=process.env.QUALITY_OPS_LAYOUT_PREVIEWS;
    if(previewDirectory)mkdirSync(previewDirectory,{recursive:true});
    for(const width of [320,768,1024,1200,1440]){
      await page.setViewportSize({width,height:850});
      for(const section of ['accounts','history','settings']){
        await page.locator(`[data-page=${section}]`).click();
        await page.locator(`[data-panel=${section}]`).waitFor();
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        expect(overflow,`${section} at ${width}px`).toBeLessThanOrEqual(1);
        if(section==='accounts'){
          const buttons=await page.locator('[data-account="A"] .qo-run-option').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));
          expect(new Set(buttons).size,`manual buttons at ${width}px`).toBe(1);
        }
        if(section==='accounts' && width===1440){
          const accountRow=page.locator('[data-account="A"]');
          const columns=await accountRow.evaluate(row=>({
            account:row.querySelector('.qo-cell-name').getBoundingClientRect().width,
            routeInset:row.querySelector('.qo-route-toggle').getBoundingClientRect().left-row.querySelector('.qo-cell-route').getBoundingClientRect().left,
          }));
          expect(columns.account).toBeGreaterThan(210);
          expect(columns.routeInset).toBeLessThan(15);
          const spacing=await accountRow.evaluate(row=>{
            const content=cell=>{
              const {left,right}=cell.getBoundingClientRect(),style=getComputedStyle(cell);
              return {left:left+parseFloat(style.paddingLeft),right:right-parseFloat(style.paddingRight)};
            };
            const cells=[...row.cells].slice(1).map(content);
            const headers=[...row.closest('table').tHead.rows[0].cells].slice(1).map(content);
            const bounds=row.getBoundingClientRect();
            return {gaps:cells.slice(1).map((cell,index)=>cell.left-cells[index].right),
              headerAligned:headers.every((header,index)=>Math.abs(header.left-cells[index].left)<1),
              right:cells.at(-1).right-row.querySelector('.qo-run-group').getBoundingClientRect().right,
              sample:{x:Math.round((cells[0].right+cells[1].left)/2-bounds.left),y:Math.floor(bounds.height)-6}};
          });
          expect(spacing.gaps.every(gap=>Math.abs(gap-10)<1)).toBe(true);
          expect(spacing.headerAligned).toBe(true);
          expect(spacing.right).toBeLessThan(32);
          const sampleGutter=async()=>page.evaluate(async({png,x,y})=>{
            const image=new Image();image.src=`data:image/png;base64,${png}`;await image.decode();
            const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
            const context=canvas.getContext('2d');context.drawImage(image,x,y,1,1,0,0,1,1);
            return [...context.getImageData(0,0,1,1).data].slice(0,3);
          },{png:(await accountRow.screenshot({scale:'css'})).toString('base64'),...spacing.sample});
          await page.mouse.move(1,1);
          await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-account="A"]')).backgroundSize==='0% 100%');
          const idle=await sampleGutter();
          await accountRow.locator('.qo-cell-name').hover();
          await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-account="A"]')).backgroundSize==='100% 100%');
          const hovered=await sampleGutter();
          expect(Math.max(...hovered.map((channel,index)=>Math.abs(channel-idle[index])))).toBeGreaterThan(2);
        }
        if(section==='settings'){
          const gaps=await page.locator('.qo-settings-stack > section').evaluateAll(cards=>cards.slice(1).map((card,index)=>card.getBoundingClientRect().top-cards[index].getBoundingClientRect().bottom));
          expect(gaps.length).toBe(3);
          for(const gap of gaps){expect(gap).toBeGreaterThanOrEqual(8);expect(gap).toBeLessThanOrEqual(24);}
        }
        if(previewDirectory && width===1440){
          await page.screenshot({path:join(previewDirectory,`${section}.png`),animations:'disabled'});
        }
      }
    }
    await page.setViewportSize({width:1280,height:720});
    await page.locator('[data-page=settings]').click();
    const keyField=page.getByLabel('Magpie 网关密钥',{exact:true});
    expect(await keyField.getAttribute('type')).toBe('password');
    await page.getByText('已配置',{exact:true}).waitFor();
    expect(await keyField.getAttribute('placeholder')).toBe('*'.repeat(gatewayKey.length));
    await page.getByRole('button',{name:'显示密钥'}).click();
    await page.waitForFunction(()=>document.querySelector('#qo-gateway-key').type==='text');
    expect(await keyField.inputValue()).toBe(gatewayKey);
    await page.waitForFunction(()=>document.querySelector('[data-transition="reveal"]')?.querySelector('[data-stage]'));
    await page.getByRole('button',{name:'隐藏密钥'}).click();
    await page.waitForFunction(()=>document.querySelector('[data-transition="conceal"]')?.querySelector('[data-stage]'));
    await page.waitForFunction(()=>!document.querySelector('.qo-key-transition').childElementCount);
    expect(await keyField.inputValue()).toBe('');
    expect(await page.getByRole('button',{name:'保存设置',exact:true}).count()).toBe(0);
    await page.locator('select[name=qualityPeriod]').selectOption('10');
    await page.waitForFunction(()=>document.querySelector('[data-schedule-summary]').textContent.includes('10 分钟'));
    const sampleKey=crypto.randomUUID();
    managedKeys.add(sampleKey);
    await keyField.fill('abcd');
    await page.locator('.qo-secret-note strong').filter({hasText:'弱'}).waitFor();
    await keyField.fill(sampleKey);
    expect(await page.locator('.qo-secret-meter [data-on]').count()).toBe(4);
    await page.locator('#qo-settings-title').click();
    await page.waitForFunction(()=>document.querySelector('#qo-gateway-key').value==='');
    expect(await keyField.inputValue()).toBe('');
    expect(values.get('shared-gateway')).toBe(sampleKey);
    await page.route('**/api/credentials/gateway/status',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'pair_required'}})}),{times:1});
    await page.locator('[data-page=settings]').click();
    await pairingField.fill(sampleKey);await page.locator('[data-pair-submit]').click();
    await page.locator('[data-pair]').waitFor({state:'hidden'});
    await page.getByText('已配置',{exact:true}).waitFor();
    expect(await page.locator('[data-feedback]').textContent()).not.toContain('请重新配对');
    await page.locator('#qo-html-prompt').fill('制作一张测试图');await page.locator('#qo-settings-title').click();
    await page.locator('[data-page=accounts]').click();
    for(let index=0;index<3;index++){
      const motion=index===2?'<style>circle{animation:slide .7s linear infinite alternate}@keyframes slide{to{transform:translateX(80px)}}</style>':'';
      host.textReply={outcome:'completed',text:`${motion}<svg width="200" height="200"><circle cx="80" cy="80" r="60" fill="green"/></svg>`};
      const sample=page.locator('[data-account="A"] [data-open-gallery]');
      const previous=await sample.count()?await sample.getAttribute('data-open-gallery'):null;
      await page.locator('[data-account="A"] [data-manual-run=html]').click();
      await page.waitForFunction(last=>{const id=document.querySelector('[data-account="A"] [data-open-gallery]')?.dataset.openGallery;return id && id!==last;},previous,{timeout:16000});
    }
    const animationReply=page.waitForResponse(response=>new URL(response.url()).searchParams.get('animation')==='1');
    await page.locator('[data-account="A"] [data-open-gallery]').click();
    const deck=page.locator('[data-gallery]');
    await deck.waitFor();
    expect(await deck.locator('.qo-gallery-dot').count()).toBe(3);
    const animated=deck.locator('.qo-gallery-animation');
    await animated.waitFor();
    const animationBytes=[...await (await animationReply).body()];
    const frames=await page.evaluate(async bytes=>{
      const decoder=new ImageDecoder({data:new Uint8Array(bytes),type:'image/webp'});
      try{await decoder.tracks.ready;return decoder.tracks.selectedTrack.frameCount;}
      finally{decoder.close();}
    },animationBytes);
    expect(frames).toBeGreaterThan(1);
    await deck.getByRole('button',{name:'暂停动画'}).click();
    await animated.waitFor({state:'detached'});
    await deck.getByRole('button',{name:'播放动画'}).click();
    await animated.waitFor();
    await deck.locator('[data-gallery-next]').click();
    await page.waitForFunction(()=>document.querySelector('[data-gallery-caption]').textContent.includes('第 2 张'));
    expect(await deck.locator('.qo-gallery-playback').count()).toBe(0);
    await deck.locator('.qo-picture[data-active] [data-remove-picture]').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-gallery] .qo-gallery-dot').length===2);
    await deck.getByRole('button',{name:'撤回'}).click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-gallery] .qo-gallery-dot').length===3);
    await deck.locator('[data-close-gallery]').click();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('[data-account="A"] [data-open-gallery]').click();
    await deck.getByRole('button',{name:'播放动画'}).waitFor();
    expect(await animated.count()).toBe(0);
    await deck.locator('[data-close-gallery]').click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('[data-page=history]').click();
    const historyHtml=page.locator('#qo-history').getByRole('checkbox',{name:'HTML',exact:true});
    expect(await historyHtml.isChecked()).toBe(true);
    const captured=page.locator('[data-history] tr').filter({hasText:'已保存截图'});
    await captured.first().waitFor();expect(await captured.count()).toBe(3);
    await historyHtml.uncheck();await captured.first().waitFor({state:'detached'});
    await historyHtml.check();await captured.first().waitFor();expect(await captured.count()).toBe(3);
    const clean=async kind=>{
      await page.locator('[data-page=settings]').click();await page.locator(`[data-clean=${kind}]`).click();
      await page.locator('[data-confirm] [value=confirm]').click();await page.getByText('清理完成。',{exact:true}).waitFor();
    };
    await clean('cache');await page.locator('[data-page=accounts]').click();
    await page.locator('[data-account="A"] [data-open-gallery]').click();await deck.waitFor();
    expect(await deck.locator('.qo-gallery-dot').count()).toBe(3);await deck.locator('[data-close-gallery]').click();
    await clean('image');await page.locator('[data-page=accounts]').click();
    await page.locator('[data-account="A"] [data-open-gallery]').waitFor({state:'detached'});
    await page.locator('[data-page=history]').click();await captured.first().waitFor();expect(await captured.count()).toBe(3);
    await page.locator('[data-page=accounts]').click();
    host.textReply={outcome:'completed',text:'18'};
    await page.locator('[data-account="A"] [data-manual-run=candy]').click();
    const rest=page.locator('[data-account="A"] [data-rest-until]');
    await page.getByRole('columnheader',{name:'静置时间',exact:true}).waitFor();
    await rest.getByText('剩余 20 分钟',{exact:true}).waitFor();
    expect(await rest.locator('time').count()).toBe(0);
    const otherRest=page.locator('[data-account="B"] [data-rest-until]');
    expect(await otherRest.textContent()).toBe('未静置');
    await rest.getByText('已静置不足 1 分钟',{exact:true}).waitFor();
    const latest=page.locator('[data-account="A"] .qo-last-quality time');
    await latest.waitFor();
    expect(await page.locator('[data-account="B"] .qo-last-quality').textContent()).toBe('上次质量检测：暂无');
    const firstEnd=Number(await rest.getAttribute('data-rest-until'));
    expect(Date.parse(await latest.getAttribute('datetime'))).toBe(firstEnd-20*60000);
    await page.locator('[data-account="A"] [data-manual-run=candy]').click();
    await page.waitForFunction(previous=>Number(document.querySelector('[data-account="A"] [data-rest-until]')?.dataset.restUntil)>previous,firstEnd);
    const secondEnd=Number(await rest.getAttribute('data-rest-until'));
    expect(Date.parse(await latest.getAttribute('datetime'))).toBe(secondEnd-20*60000);
    await page.getByRole('checkbox',{name:'选择 ChatGPT A 用于批量检测'}).check();
    await accountsPanel.locator('.qo-section-head [data-run="quality"]').click();
    await page.waitForFunction(previous=>Number(document.querySelector('[data-account="A"] [data-rest-until]')?.dataset.restUntil)>previous,secondEnd);
    const restUntil=Number(await rest.getAttribute('data-rest-until'));
    expect(Date.parse(await latest.getAttribute('datetime'))).toBe(restUntil-20*60000);
    await page.locator('[data-account="A"] [data-open-account]').click();
    await detailRows.locator('.qo-log-name').getByText('探针+糖果题',{exact:true}).waitFor();
    await page.locator('[data-close-account]').click();
    const restSort=page.getByRole('button',{name:'静置时间',exact:true});
    await restSort.click();expect(await restSort.locator('..').getAttribute('aria-sort')).toBe('ascending');
    await restSort.click();expect(await restSort.locator('..').getAttribute('aria-sort')).toBe('descending');
    await master.uncheck();
    await page.locator('[data-master-label]').filter({hasText:'已暂停'}).waitFor();
    const lastBeforePause=await latest.getAttribute('datetime');
    await page.setViewportSize({width:390,height:720});
    await page.locator('[data-account="A"] .qo-cell-rest .qo-mobile-label').waitFor();
    await page.clock.setFixedTime(new Date(restUntil-30000));
    await rest.getByText('剩余不足 1 分钟',{exact:true}).waitFor();
    await rest.getByText('已静置 19 分钟',{exact:true}).waitFor();
    expect(await latest.evaluate(time=>{
      const label=time.parentElement,resting=label.previousElementSibling;
      const [remaining,elapsed]=resting.children;
      const tops=[remaining,elapsed,label].map(node=>node.getBoundingClientRect().top);
      return tops[0]<tops[1] && Math.abs((tops[1]-tops[0])-(tops[2]-tops[1]))<1 && getComputedStyle(label).whiteSpace==='nowrap' &&
        time.getBoundingClientRect().left>label.getBoundingClientRect().left && label.scrollWidth<=label.clientWidth;
    })).toBe(true);
    await page.clock.setFixedTime(new Date(restUntil+1000));
    await rest.getByText('未静置',{exact:true}).waitFor();
    expect(await rest.locator('time').count()).toBe(0);
    expect(await latest.getAttribute('datetime')).toBe(lastBeforePause);
    await page.locator('[data-page=settings]').click();
    const regionZone=page.getByRole('combobox',{name:'显示时区'});
    const zoneOptions=page.getByRole('listbox',{name:'可选时区'});
    await regionZone.fill('sg');
    expect(await zoneOptions.getByRole('option',{name:/Asia\/Singapore/}).count()).toBe(1);
    expect(await zoneOptions.getByRole('option').count()).toBe(1);
    await regionZone.fill('US');
    expect(await zoneOptions.getByRole('option',{name:/America\/New_York/}).count()).toBe(1);
    expect(await zoneOptions.getByRole('option',{name:/America\/Los_Angeles/}).count()).toBe(1);
    await regionZone.press('ArrowDown');
    expect(await regionZone.getAttribute('aria-activedescendant')).not.toBeNull();
    await regionZone.press('Escape');
    expect(await regionZone.inputValue()).toBe('跟随系统');
    await regionZone.click();await regionZone.fill('US');
    const zoneSaved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/settings' && response.request().postDataJSON()?.patch?.timeZone==='America/New_York');
    await zoneOptions.getByRole('option',{name:/America\/New_York/}).click();
    expect((await (await zoneSaved).json()).settings.timeZone).toBe('America/New_York');
    await page.locator('[data-page=accounts]').click();
    await page.waitForFunction(()=>{
      const node=document.querySelector('[data-account="A"] .qo-last-quality time');
      if(!node)return false;
      const actual=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',dateStyle:'short',timeStyle:'short'}).format(Date.parse(node.dateTime));
      return node.textContent===actual;
    });
    for(const [now,text] of [[firstResetExpiry-3*3600000,'重置卡剩 3 小时到期'],[firstResetExpiry-23*60000,'重置卡剩 23 分钟到期'],[firstResetExpiry+1,'重置卡剩 6 天到期']]){
      await page.clock.setFixedTime(new Date(now));
      await page.locator('[data-page=accounts]').click();
      await expiry.filter({hasText:text}).waitFor();
    }
    expect(await useReset.locator('.qo-reset-count').textContent()).toBe('6');
    expect(await useReset.isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {await browser?.close();await service.stop();}
},90000);
