// Magpie loads page backends as hooks. No request or response hook is registered.
// This empty lifecycle callback receives no arguments in our code.
import {readFile,rename,writeFile,stat,realpath} from 'node:fs/promises'
import {dirname,join,resolve,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {collectBundle,config,windowFor} from './lib/collect.mjs'
import {dateKey} from './lib/events.mjs'

export function onSignIn() {}

const here=dirname(fileURLToPath(import.meta.url))
const target=join(here,'page','edition.js')
const configPath=join(config,'plugins.json')
const packageName='@magpie-community/page-coding-daily'
export function matchesInstall(raw) {
  const spec=String(raw||'').replace(/^npm:/,'')
  if(spec===packageName || spec.startsWith(packageName+'@')) return true
  const path=spec.replace(/^file:(?:\/\/)?/,'')
  return isAbsolute(path) && resolve(path)===here
}
let last='',busy=false

async function tick() {
  if(busy) return
  busy=true
  try {
    const st=await stat(configPath)
    const key=[st.mtimeMs,st.ino,st.size].join('/')
    if(key===last) return
    const list=JSON.parse(await readFile(configPath,'utf8')).plugins||[]
    const plugin=list.find(p=>matchesInstall(p.spec))
    if(!plugin || plugin.disabled || plugin.off) return
    last=key
    const {date,refresh}=plugin.options||{}
    // Only a recent explicit page request can start a scan. Do not rescan on every gateway call.
    if(!Number.isSafeInteger(refresh)||Math.abs(Date.now()-refresh)>120000) return
    const day=date||dateKey(new Date())
    if(typeof day!=='string'||day>dateKey(new Date())) return
    windowFor(day)
    if(await realpath(join(here,'page'))!==join(here,'page')) return
    const old=await readFile(target,'utf8').catch(()=>'')
    if(old.startsWith('globalThis.DailyEdition={"refresh":'+refresh+',')) return
    const snapshot=await collectBundle(day)
    if((await stat(configPath)).mtimeMs!==st.mtimeMs) {last='';return}
    if(await realpath(join(here,'page'))!==join(here,'page')) return
    const file=target+'.'+process.pid+'.tmp'
    await writeFile(file,'globalThis.DailyEdition='+JSON.stringify({refresh,schema:5,...snapshot}).replaceAll('<','\\u003c')+';\n',{mode:0o600,flag:'wx'})
    await rename(file,target)
  } catch { /* A later refresh retries a failed scan. */ } finally {busy=false}
}
if(!process.env.MAGPIE_CODING_DAILY_TEST) {
  void tick()
  setInterval(tick,450).unref()
}
