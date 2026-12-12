import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, readFileSync, writeFileSync, linkSync, renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const ticketHeader='X-Codex-Turn-State';

export function headerState(names) {
  if(names==null)return false;
  if(!Array.isArray(names) || names.some(name=>typeof name!=='string'))return null;
  return names.some(name=>name.trim().toLowerCase()===ticketHeader.toLowerCase());
}

export function providerFile(env=process.env,home=homedir()) {
  const installed=join(isAbsolute(env.XDG_CONFIG_HOME || '')?env.XDG_CONFIG_HOME:join(home,'.config'),'magpie','providers.json');
  if(!env.MAGPIE_EXE || !isAbsolute(env.MAGPIE_EXE))throw Error('ticket_config_location');
  const exe=realpathSync(env.MAGPIE_EXE);
  let beside=dirname(exe);
  if(process.platform==='darwin' && basename(beside)==='MacOS' && basename(dirname(beside))==='Contents')beside=dirname(dirname(dirname(beside)));
  if(process.platform==='linux' && isAbsolute(env.APPIMAGE || '') && isAbsolute(env.APPDIR || '')){
    const inside=relative(env.APPDIR,exe);
    if(!inside.startsWith('..') && !isAbsolute(inside))beside=dirname(env.APPIMAGE);
  }
  const portable=join(beside,'data','providers.json');
  if(existsSync(join(beside,'.portable')))return portable;
  if(!existsSync(dirname(portable)))return installed;
  if(existsSync(portable) && !existsSync(installed))return portable;
  throw Error('ticket_config_location');
}

function changeHeader(text, enabled) {
  const config=JSON.parse(text);
  if(!config || typeof config!=='object' || Array.isArray(config))throw Error('ticket_config_format');
  const providers=config.providers ?? [];
  if(!Array.isArray(providers))throw Error('ticket_config_format');
  const matches=providers.filter(row=>row?.id==='codex');
  if(matches.length>1)throw Error('ticket_config_format');
  const codex=matches[0];
  const current=headerState(codex?.replyHeaders);
  if(current===null)throw Error('ticket_config_format');
  if(current===enabled)return text;
  const headers=enabled ? [...(codex?.replyHeaders ?? []),ticketHeader]
    : codex.replyHeaders.filter(name=>headerState([name])===false);
  const record={id:'codex',replyHeaders:headers};
  let pattern,replace;
  if(codex && Object.hasOwn(codex,'replyHeaders')){
    pattern=/("replyHeaders"\s*:\s*)(?:null|\[\s*(?:"(?:[^"\\]|\\.)*"\s*(?:,\s*"(?:[^"\\]|\\.)*"\s*)*)?\])/g;
    replace=match=>match[1]+JSON.stringify(headers);
  }else if(codex){
    pattern=/"id"\s*:\s*"codex"/g;
    replace=match=>match[0]+', "replyHeaders": '+JSON.stringify(headers);
  }else if(Array.isArray(config.providers)){
    pattern=/"providers"\s*:\s*\[/g;
    const suffix=providers.length?',':'';
    replace=match=>match[0]+JSON.stringify(record)+suffix;
  }else if(config.providers===null){
    pattern=/"providers"\s*:\s*null/g;
    replace=()=>'"providers": '+JSON.stringify([record]);
  }else{
    pattern=/^\s*\{/g;
    const suffix=Object.keys(config).length?',':'';
    replace=match=>match[0]+'"providers": '+JSON.stringify([record])+suffix;
  }
  if(codex)codex.replyHeaders=headers;
  else config.providers=[record,...providers];
  for(const match of text.matchAll(pattern)){
    const edited=text.slice(0,match.index)+replace(match)+text.slice(match.index+match[0].length);
    if(isDeepStrictEqual(JSON.parse(edited),config))return edited;
  }
  throw Error('ticket_config_format');
}

export function setTicketHeader(file,enabled) {
  if(typeof enabled!=='boolean')throw Error('ticket_config_format');
  const previous=lstatSync(file,{throwIfNoEntry:false});
  if(previous && (!previous.isFile() || previous.nlink!==1 || previous.size>8*1024*1024))throw Error('ticket_config_format');
  const original=previous?readFileSync(file):null;
  const text=original?new TextDecoder('utf-8',{fatal:true}).decode(original):'{}';
  const edited=changeHeader(text,enabled);
  if(edited===text)return;
  const tag=randomUUID();
  const temp=file+'.quality-'+tag+'.tmp';
  writeFileSync(temp,edited,{flag:'wx',mode:0o600});
  try {
    if(!original){linkSync(temp,file);return;}
    if(!readFileSync(file).equals(original))throw Error('ticket_config_conflict');
    writeFileSync(file+'.pre-quality-ticket-'+tag+'.bak',original,{flag:'wx',mode:0o600});
    if(!readFileSync(file).equals(original))throw Error('ticket_config_conflict');
    renameSync(temp,file);
  }finally{if(existsSync(temp))unlinkSync(temp);}
}
