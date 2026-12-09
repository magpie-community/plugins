import { credentialStore,dataDirectory } from '../src/runtime/paths.mjs';
import { emitKeypressEvents } from 'node:readline';
import process from 'node:process';

async function readHidden(prompt) {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw Error('请在交互终端输入密钥');
  const input=process.stdin;
  process.stdout.write(prompt);
  emitKeypressEvents(input);
  input.setRawMode(true);input.resume();
  return new Promise((resolve,reject)=>{
    let secret='';
    function done() {input.off('keypress',key);input.setRawMode(false);input.pause();process.stdout.write('\n');}
    function key(text,info) {
      if(info.ctrl && info.name==='c'){done();reject(Error('已取消'));return;}
      if(info.name==='return' || info.name==='enter'){done();resolve(secret.trim());return;}
      if(info.name==='backspace'){secret=secret.slice(0,-1);return;}
      if(typeof text==='string' && /^[\x21-\x7e]+$/.test(text) && secret.length+text.length<=4096) secret+=text;
    }
    input.on('keypress',key);
  });
}

const store=credentialStore(dataDirectory());
const usage=process.argv.includes('--gateway') ? 'gateway':'admin';
const secret=await readHidden(usage==='admin' ? '本机管理网关键（隐藏输入）：' : '检测网关键（隐藏输入）：');
if(!secret) throw Error('未输入密钥');
await store.set(usage,secret);
console.log('已保存到当前用户的系统凭据库。');
