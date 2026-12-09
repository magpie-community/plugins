import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

export function dataDirectory() {
  if(process.env.QUALITY_OPS_DATA_DIR) return resolve(process.env.QUALITY_OPS_DATA_DIR);
  const system=platform();
  const base=system==='win32' ? process.env.LOCALAPPDATA || join(homedir(),'AppData','Local')
    : system==='darwin' ? join(homedir(),'Library','Application Support') : process.env.XDG_DATA_HOME || join(homedir(),'.local','share');
  return join(base,'magpie-quality-ops');
}

export function credentialStore(directory) {
  const service='magpie-quality-ops:'+createHash('sha256').update(resolve(directory)).digest('hex').slice(0,24);
  return {get:name=>Bun.secrets.get({service,name}),
    set:(name,value)=>Bun.secrets.set({service,name,value,...(platform()==='win32' ? {persist:'local'}:{})}),
    remove:name=>Bun.secrets.delete({service,name})};
}
