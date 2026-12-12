import {test,expect} from 'bun:test';
import {mkdtempSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTicketHeader} from '../src/host/ticket-setup.mjs';

test('只追加指定供应商的响应头，保留大整数及其他原文，重复点击只备份一次',()=>{
  const dir=mkdtempSync(join(tmpdir(),'quality-ticket-'));
  const file=join(dir,'providers.json');
  const input='{"large":90071992547409971,"providers":[{"id":"other","replyHeaders":["Trace"]},{"id":"codex","replyHeaders":["Trace"]}]}';
  const expected=input.replace('"codex","replyHeaders":["Trace"]','"codex","replyHeaders":["Trace","X-Codex-Turn-State"]');
  writeFileSync(file,input);
  setTicketHeader(file,true);setTicketHeader(file,true);
  expect(readFileSync(file,'utf8')).toBe(expected);
  const backups=readdirSync(dir).filter(name=>name.endsWith('.bak'));
  expect(backups).toHaveLength(1);
  expect(readFileSync(join(dir,backups[0]),'utf8')).toBe(input);
  const newer=expected.replace('"providers":','"addedLater":true,"providers":');
  writeFileSync(file,newer);
  setTicketHeader(file,false);setTicketHeader(file,false);
  expect(readFileSync(file,'utf8')).toBe(newer.replace(',"X-Codex-Turn-State"',''));
  expect(readdirSync(dir).filter(name=>name.endsWith('.bak'))).toHaveLength(2);
});

test('全新安装可创建设置，遇到损坏或歧义的配置保留原文件',()=>{
  const file=join(mkdtempSync(join(tmpdir(),'quality-ticket-new-')),'providers.json');
  setTicketHeader(file,false);
  expect(readdirSync(dirname(file))).toHaveLength(0);
  setTicketHeader(file,true);
  expect(JSON.parse(readFileSync(file,'utf8')).providers).toEqual([{id:'codex',replyHeaders:['X-Codex-Turn-State']}]);
  for(const text of ['{','{"providers":[{"id":"codex"},{"id":"codex"}]}','{"providers":[{"id":"codex","replyHeaders":false}]}']){
    writeFileSync(file,text);expect(()=>setTicketHeader(file,true)).toThrow();expect(()=>setTicketHeader(file,false)).toThrow();expect(readFileSync(file,'utf8')).toBe(text);
  }
});

test('还原预先配置的门票时兼容大小写，仅移除 Codex 条目中的匹配项',()=>{
  const file=join(mkdtempSync(join(tmpdir(),'quality-ticket-existing-')),'providers.json');
  const providers=[{id:'other',replyHeaders:['X-Codex-Turn-State']},{id:'codex',replyHeaders:['trace','x-codex-turn-state','X-CODEX-TURN-STATE','another']}];
  writeFileSync(file,JSON.stringify({providers}));
  setTicketHeader(file,false);
  expect(JSON.parse(readFileSync(file,'utf8')).providers).toEqual([providers[0],{id:'codex',replyHeaders:['trace','another']}]);
});
