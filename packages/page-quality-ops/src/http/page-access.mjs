import {randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,writeFileSync,renameSync,readFileSync,unlinkSync} from 'node:fs';

export function pageAccess(file){
  mkdirSync(new URL('./',file),{recursive:true,mode:0o700});
  const secret=randomBytes(32);
  const text=`globalThis.qualityPageAccess=${JSON.stringify(secret.toString('hex'))};\n`;
  const temporary=new URL(`./.quality-access-${randomBytes(16).toString('hex')}`,file);
  try {
    writeFileSync(temporary,text,{mode:0o600,flag:'wx'});
    renameSync(temporary,file);
  } catch(error) {
    try{unlinkSync(temporary);}catch{}
    throw error;
  }
  return {
    verify(value){return typeof value==='string' && /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(secret,Buffer.from(value,'hex'));},
    close(){try{if(readFileSync(file,'utf8')===text)unlinkSync(file);}catch{}},
  };
}
