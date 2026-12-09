function readPageAccess(path){
  const script=document.createElement('script');
  return new Promise(resolve=>{
    const finish=value=>{clearTimeout(timer);script.remove();resolve(value);};
    const timer=setTimeout(()=>finish(''),1500);
    script.onload=()=>{
      const access=globalThis.qualityPageAccess;
      delete globalThis.qualityPageAccess;
      finish(typeof access==='string' && /^[0-9a-f]{64}$/.test(access)?access:'');
    };
    script.onerror=()=>finish('');
    script.setAttribute('src',path);document.head.appendChild(script);
  });
}

async function openQualityOps() {
  const retry = document.querySelector('button');
  retry.hidden = true;
  try {
    const theme = await window.magpie.ready;
    const options = await window.magpie.options.get();
    const port = Number(options.port ?? 3468);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口无效');
    const entry=new URL(document.baseURI);
    const target = window.magpie.service
      ? new URL(window.magpie.service, entry)
      : new URL(`http://127.0.0.1:${port}/`);
    if (!target.pathname.endsWith('/')) target.pathname += '/';
    target.searchParams.set('theme', theme?.dark ? 'dark' : 'light');
    const folder=new URL('./',entry);
    const proxied=['http:','https:'].includes(folder.protocol) && target.href.startsWith(new URL('_magpie/service/',folder).href);
    if(/^\/_magpie\/plugin\/[0-9a-f]{32}\/$/.test(folder.pathname) && (!window.magpie.service || proxied)){
      for(const delay of [0,350,800,1600,3000]){
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
        const asset=new URL('.quality-ops/quality-page-access.js',folder);
        asset.search=entry.search;
        asset.searchParams.set('load',String(Date.now()));
        const access=await readPageAccess(`./.quality-ops/quality-page-access.js${asset.search}`);
        if(access){target.hash=`access=${access}`;break;}
      }
    }
    location.replace(target.href);
  } catch {
    document.querySelector('[role=status]').textContent = '无法连接质量运维，请检查插件是否已启用。';
    retry.hidden = false;
  }
}
document.querySelector('button').addEventListener('click', openQualityOps);
void openQualityOps();
