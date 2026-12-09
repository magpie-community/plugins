import { api } from './api.js';
import { bindStrengthMeter } from './strength-meter.js';

export function gatewayField(form) {
  const input=form.querySelector('#qo-gateway-key');
  const eye=form.querySelector('[data-key-visibility]');
  const status=form.querySelector('[data-gateway-status]');
  const meter=bindStrengthMeter(form.querySelector('[data-strength]'));
  let configured=false,dirty=false,revision=0,timer;
  let savedLength=0;
  let writes=Promise.resolve();

  function display(visible, animate=false) {
    meter.setVisible(visible,animate);
    input.placeholder=configured?'*'.repeat(savedLength):'粘贴网关密钥';
    eye.disabled=!configured && !input.value;
  }
  function resetKeyInput() {
    ++revision;
    clearTimeout(timer);
    dirty=false;input.value='';status.textContent='';meter.paint('');display(false);
  }
  async function readKeyStatus() {
    const current=++revision;
    await writes;
    try {
      const result=await api.get('credentials/gateway/status');
      if(current!==revision) return;
      configured=result.configured;
      savedLength=result.length;
      if (!input.value) meter.paint('',configured?'已隐藏':'待输入');
      status.textContent=configured?'已配置':'未配置网关密钥';
      display(false);
    } catch(error){if(current===revision)status.textContent=error.message;}
  }
  function save() {
    clearTimeout(timer);
    if(!dirty) return writes;
    const key=input.value.trim();
    if(!key){dirty=false;display(false);return writes;}
    dirty=false;
    const current=revision;
    status.textContent='正在保存…';
    writes=writes.then(async()=>{
      try {
        await api.write('credentials/gateway','PUT',{key});
        configured=true;
        savedLength=key.length;
        if(current!==revision)return;
        if(input.type==='password' && document.activeElement!==input){input.value='';meter.syncMask();}
        status.textContent='已配置';display(input.type==='text');
      } catch(error){if(current===revision){dirty=true;status.textContent=error.message;}}
    });
    return writes;
  }
  input.oninput=()=>{
    ++revision;dirty=true;clearTimeout(timer);display(input.type==='text');
    timer=setTimeout(save,700);
  };
  input.onchange=save;
  input.onblur=()=>{
    const current=revision;
    void save().then(()=>{if(current===revision && !dirty && input.type==='password' && document.activeElement!==input){input.value='';meter.syncMask();}});
  };
  input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void save();}};
  eye.onclick=async()=>{
    if(input.type==='text'){
      display(false,true);await save();if(!dirty && input.type==='password'){input.value='';meter.syncMask();}return;
    }
    if(dirty || input.value){display(true,true);return;}
    const current=++revision;
    try {
      await writes;
      const result=await api.write('credentials/gateway/reveal','POST',{});
      if(current!==revision || !api.connected || document.hidden)return;
      input.value=result.key;meter.paint(input.value);display(!!result.key,true);
    } catch(error){if(current===revision)status.textContent=error.message;}
  };
  window.addEventListener('quality-pair-required',resetKeyInput);
  window.addEventListener('pagehide',resetKeyInput);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){void save();resetKeyInput();}});
  return {readKeyStatus,resetKeyInput(){void save();resetKeyInput();}};
}
