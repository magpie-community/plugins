import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { readJSON, writeJSON } from './files.mjs';
import { synchronize } from './sync.mjs';
import { createAPI, normalizeURL } from './api.mjs';

export const defaultDirectory = path.join(homedir(),'.config','magpie-nowledge-mem');
const expand = p => path.resolve(p.startsWith('~/') ? path.join(homedir(),p.slice(2)) : p);
const hash = text => createHash('sha256').update(text).digest('hex');

export async function settings(options = {}) {
  const file = process.env.MAGPIE_NOWLEDGE_CONFIG || path.join(defaultDirectory,'adapter.json');
  const local = await readJSON(expand(file)) || {};
  const config = {...local,...options};
  const selectionFile = expand(config.selectionFile || path.join(defaultDirectory,'selection.json'));
  const directory = path.dirname(selectionFile);
  const apiUrl = normalizeURL(config.apiUrl || process.env.NMEM_API_URL || 'http://127.0.0.1:14242');
  let apiKey = process.env.NMEM_API_KEY || '';
  if (config.apiKeyFile) apiKey = (await fs.readFile(expand(config.apiKeyFile),'utf8')).trim();
  if (typeof config.pollMs !== 'undefined' && (!Number.isSafeInteger(config.pollMs) || config.pollMs<500 || config.pollMs>60000)) throw new Error('pollMs must be an integer from 500 to 60000.');
  return {apiUrl,apiKey,selectionFile,stateFile:path.join(directory,'state.json'),statusFile:path.join(directory,'status.json'),pauseFile:path.join(directory,'paused.json'),pollMs:config.pollMs || 2000,timeoutMs:10000};
}

export async function selectionText(file) {
  try { await fs.chmod(file,0o600);return await fs.readFile(file,'utf8'); }
  catch(error) { if(error.code==='ENOENT')return '';throw error; }
}

export async function runOnce(config, {restore=false,resume=false}={}) {
  const text = await selectionText(config.selectionFile);
  if(restore) await writeJSON(config.pauseFile,{selectionHash:hash(text)});
  if(resume) await fs.rm(config.pauseFile,{force:true});
  const pause=await readJSON(config.pauseFile);
  if(!restore && pause?.selectionHash===hash(text)) return {status:'paused',conflicts:[]};
  if(pause&&!restore) await fs.rm(config.pauseFile,{force:true});
  const selection=restore||!text.trim()?null:JSON.parse(text);
  const result=await synchronize(selection,config);
  const last=await readJSON(config.statusFile);
  const {updatedAt,...previous}=last || {};
  if(JSON.stringify(previous)!==JSON.stringify(result)) await writeJSON(config.statusFile,{...result,updatedAt:new Date().toISOString()});
  return result;
}

export async function status(config) {
  const journal=await readJSON(config.stateFile);
  const last=await readJSON(config.statusFile);
  const paused=!!await readJSON(config.pauseFile);
  const api=createAPI(config);
  const c=await api('/remote-llm/config');
  return {apiUrl:config.apiUrl,selectionFile:config.selectionFile,recoveryPending:!!journal,paused,last,enabled:c.enabled,purposes:Object.fromEntries(['default','ai_now','background'].map(p=>[p,{provider:c.purposes?.[p]?.provider??null,model:c.purposes?.[p]?.model??null}]))};
}

// A sync that fails is tried again after a wait that doubles, from pollMs up
// to RETRY_CAP, each wait drawn from its second half so two adapters (an old
// plugin host and its successor) drift apart. The count starts again once
// syncs have gone well for STABLE_MS, so a backend that comes and goes keeps
// its wait. A busy journal lock is another process syncing, not a failure:
// it is tried again within a poll, and told only when it lasts BUSY_TELL_MS.
export const RETRY_CAP=60000, STABLE_MS=60000, BUSY_TELL_MS=5*60000;

// said is the line a sync's result is logged as
const said=result=>`nowledge-agent: ${result.status}${result.model?` · ${result.model}`:''}${result.conflicts?.length?` · conflicts: ${result.conflicts.join(', ')}`:''}`;

export async function startAdapter(input, options, dependencies={}) {
  const resolveSettings=dependencies.settings||settings;
  const readSelection=dependencies.selectionText||selectionText;
  const synchronizeOnce=dependencies.runOnce||runOnce;
  const schedule=dependencies.setTimeout||setTimeout;
  const cancel=dependencies.clearTimeout||clearTimeout;
  const now=dependencies.now||Date.now;
  const random=dependencies.random||Math.random;
  const readStatus=dependencies.readStatus||(file=>file?readJSON(file).catch(()=>null):null);
  const initial=await resolveSettings(options);
  const directory=path.dirname(initial.selectionFile);
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  // Only tighten our own standard directory; do not chmod arbitrary parents
  // supplied by an integrator through selectionFile.
  if(directory===defaultDirectory)await fs.chmod(directory,0o700);
  let stopped=false, timer, previousText, previousMessage='',lastResult,nextRemoteSync=0,remoteDelay=initial.pollMs;
  let failures=0,retryAt=0,goodSince=null,busySince=null;
  // Magpie starts a new plugin host each time plugins change, and with it this
  // adapter: the state the last one saw (status.json) isn't news, so it isn't
  // logged again.
  const last=await readStatus(initial.statusFile);
  if(typeof last?.status==='string')previousMessage=said(last);
  const log=(level,message)=>{
    if(message===previousMessage)return;
    previousMessage=message;
    try { input?.client?.app?.log?.({body:{service:'nowledge-agent',level,message}})?.catch?.(()=>{}); } catch {}
  };
  const tick=async()=>{
    if(stopped)return;
    let delay=2000;
    let remote=false;
    try {
      const config=await resolveSettings(options);delay=config.pollMs;
      remote=!['127.0.0.1','localhost','[::1]'].includes(new URL(config.apiUrl).hostname);
      const text=await readSelection(config.selectionFile);
      // Magpie patches individual keys. Wait for a full quiet polling period
      // before interpreting a newly changed selection.
      if(text!==previousText){previousText=text;nextRemoteSync=0;remoteDelay=config.pollMs;lastResult=undefined;retryAt=0;return;}
      if(now()<retryAt)return;
      if(remote&&now()<nextRemoteSync)return;
      let result;
      try { result=await synchronizeOnce(config); }
      catch(error) {
        if(!error?.busy)throw error;
        busySince??=now();
        retryAt=now()+Math.round(random()*config.pollMs);
        if(now()-busySince>=BUSY_TELL_MS)log('warn',`nowledge-agent: ${error.message}`);
        return;
      }
      busySince=null;
      goodSince??=now();
      if(failures&&now()-goodSince>=STABLE_MS)failures=0;
      if(remote){
        const signature=JSON.stringify(result);
        remoteDelay=signature===lastResult?Math.min(Math.max(config.pollMs,30000),remoteDelay*2):config.pollMs;
        nextRemoteSync=now()+remoteDelay;lastResult=signature;
      }
      log(result.conflicts.length?'warn':'info',said(result));
    } catch(error) {
      busySince=null;goodSince=null;failures++;
      const wait=Math.min(RETRY_CAP,Math.max(delay,500)*2**(failures-1));
      retryAt=now()+Math.round(wait/2+random()*wait/2);
      if(remote){remoteDelay=Math.min(Math.max(delay,30000),Math.max(delay,remoteDelay*2));nextRemoteSync=now()+remoteDelay;}
      // Errors from our API wrapper contain no server body or credentials.
      const message=error instanceof SyntaxError?'Selection/config JSON is incomplete; waiting for a valid file.':error.code==='ENOENT'?'A configured credential file is missing.':error.message;
      log('warn',`nowledge-agent: ${message}`);
    } finally {
      if(!stopped){timer=schedule(tick,delay);timer.unref?.();}
    }
  };
  // Init must finish before a backend is available; no network in this call.
  timer=schedule(tick,0);timer.unref?.();
  return ()=>{stopped=true;cancel(timer);};
}
