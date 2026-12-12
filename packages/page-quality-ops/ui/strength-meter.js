export const strengthControl = `<div class="qo-strength" data-strength>
  <div class="qo-secret-field">
    <div class="qo-secret-value"><input id="qo-gateway-key" type="password" maxlength="4096" placeholder="粘贴网关密钥" autocomplete="new-password" spellcheck="false" autocapitalize="none" aria-describedby="qo-strength-note"><span class="qo-star-mask" aria-hidden="true"></span><span class="qo-key-transition" aria-hidden="true" hidden></span></div>
    <button class="qo-secret-eye" type="button" data-key-visibility aria-label="显示密钥" aria-pressed="false" disabled>
      <svg viewBox="0 0 20 20" aria-hidden="true"><g class="lid"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z"/><circle cx="10" cy="10" r="2.4"/></g><path class="slash" d="M3.5 3.5l13 13"/></svg>
    </button>
  </div>
  <div class="qo-secret-meter" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
  <p class="qo-secret-note" id="qo-strength-note" role="status">密钥强度 <strong>待输入</strong></p>
</div>`;

export function bindStrengthMeter(box) {
  const input = box.querySelector('input');
  const eye = box.querySelector('[data-key-visibility]');
  const lid = eye.querySelector('.lid');
  const container = input.parentElement;
  const mask = container.querySelector('.qo-star-mask');
  const overlay = container.querySelector('.qo-key-transition');
  let frame = 0;
  let progress = null;
  const segments = box.querySelectorAll('.qo-secret-meter i');
  const label = box.querySelector('.qo-secret-note strong');
  const levels = ['过短', '弱', '一般', '良好', '强'];
  let blink;

  function paint(value, emptyLabel = '待输入') {
    const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/].filter(pattern => pattern.test(value)).length;
    const points = (value.length >= 8 ? 2 : 1) + kinds - 1;
    const level = value.length < 4 ? 0 : Math.min(4, Math.max(1, points));
    box.dataset.level = String(level);
    segments.forEach((segment, index) => segment.toggleAttribute('data-on', index < level));
    const text = value ? levels[level] : emptyLabel;
    if (label.textContent !== text) label.textContent = text;
  }

  function syncMask() {
    const masked=input.type==='password' && input.value.length>0;
    mask.textContent=masked?'*'.repeat(input.value.length):'';
    container.toggleAttribute('data-masked',masked);
    mask.scrollLeft=input.scrollLeft;
  }

  function clearTransition() {
    cancelAnimationFrame(frame);
    progress=null;
    overlay.replaceChildren();
    overlay.hidden=true;
    container.removeAttribute('data-transition');
  }

  function animateValue(value,visible,from) {
    if(!value.length || !input.clientWidth)return;
    const advance=parseFloat(getComputedStyle(input).fontSize)*.6;
    const first=Math.max(0,Math.floor(input.scrollLeft/advance));
    const characters=value.slice(first,first+Math.ceil(input.clientWidth/advance)+1);
    if(!characters.length)return;
    const cells=Array.from(characters,character=>{
      const cell=document.createElement('span');
      const layers=Array.from({length:4},()=>document.createElement('i'));
      layers[0].textContent='*';layers[3].textContent=character;
      layers[1].className=layers[2].className='qo-morph-frame';
      cell.dataset.stage='morph';cell.append(...layers);
      return {cell,layers};
    });
    overlay.replaceChildren(...cells.map(item=>item.cell));
    overlay.hidden=false;
    container.dataset.transition=visible?'reveal':'conceal';
    const started=performance.now();
    function draw(now){
      progress=Math.max(0,Math.min(1,from+(visible?1:-1)*(now-started)/300));
      for(const [index,{layers}] of cells.entries()){
        const time=Math.max(0,Math.min(1,(progress*300-65*index/Math.max(1,cells.length-1))/235));
        const amount=time*time*(3-2*time);
        const phase=amount*9;
        const position=Math.max(0,Math.min(7,phase-1));
        const frameIndex=Math.floor(position),blend=position-frameIndex;
        const star=Math.max(0,1-phase),letter=Math.max(0,phase-8);
        layers[0].style.opacity=star;layers[3].style.opacity=letter;
        layers[1].style.maskPosition=`${frameIndex*100/7}% 50%`;
        layers[2].style.maskPosition=`${Math.min(7,frameIndex+1)*100/7}% 50%`;
        layers[1].style.opacity=(1-star-letter)*(1-blend);
        layers[2].style.opacity=(1-star-letter)*blend;
      }
      if(progress!==(visible?1:0))frame=requestAnimationFrame(draw);
      else clearTransition();
    }
    draw(started);
  }

  function setVisible(visible, animate = false) {
    const changed = (input.type === 'text') !== visible;
    const from=progress ?? (visible?0:1);
    if(changed || !animate)clearTransition();
    input.type = visible ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(visible));
    eye.title = visible ? '隐藏密钥' : '显示密钥';
    eye.setAttribute('aria-label', eye.title);
    syncMask();
    if (changed && animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animateValue(input.value,visible,from);
      blink?.cancel();
      blink = lid.animate([{transform:'scaleY(1)'}, {transform:'scaleY(.1)'}, {transform:'scaleY(1)'}],
        {duration:260, easing:'ease-in-out'});
    }
  }

  input.addEventListener('input', () => {clearTransition();syncMask();paint(input.value);});
  input.addEventListener('scroll',syncMask);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTransition();});
  paint(input.value);
  syncMask();
  return {paint, setVisible, syncMask};
}
