import {create} from './appearance.js';

const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const rest='translate(0px, 0px) rotate(0deg)';
const drawn='translate(5px, -5px) rotate(-7deg)';
const lifted='translate(9px, -11px) rotate(-4deg) scale(1.08)';
const flightMs=1160;
const foilColors=['#947df5','#d6c4ff','#78d4e5','#569dc8','#efb788','#fff1cc','#efc9ed'];

function foilFlight(canvas,timeline,origin,target){
  const context=canvas.getContext('2d');
  if(!context)return;
  const start=origin.getBoundingClientRect(),end=target.getBoundingClientRect();
  const landingX=end.left+end.width/2-start.left,landingY=end.top+end.height/2-start.top;
  const left=Math.floor(Math.min(-12,landingX-16)),top=Math.floor(Math.min(-44,landingY-18));
  const width=Math.ceil(Math.max(start.width+20,landingX+16))-left;
  const height=Math.ceil(Math.max(start.height+16,landingY+18))-top;
  Object.assign(canvas.style,{left:`${left}px`,top:`${top}px`,width:`${width}px`,height:`${height}px`});
  const density=Math.min(2,devicePixelRatio||1);
  canvas.width=width*density;canvas.height=height*density;
  context.scale(canvas.width/width,canvas.height/height);
  context.translate(-left,-top);
  let seed=19,frame=0;
  const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/2**32;};
  const particles=Array.from({length:188},(_,index)=>{
    const across=random(),down=random(),spread=random()-.5;
    return {x:8+28*across,y:-9+12*down,spread,begin:205+across*125+random()*160,end:865+random()*232,
      size:.65+random()*1.12,color:foilColors[index%foilColors.length],shimmer:random()*Math.PI*2};
  });
  const clear=()=>context.clearRect(left,top,width,height);
  function draw(){
    clear();
    const time=Number(timeline.currentTime)||0;
    for(const mote of particles){
      const progress=(time-mote.begin)/(mote.end-mote.begin);
      if(progress<=0 || progress>=1)continue;
      const step=progress*progress*(3-2*progress),left=1-step;
      const easeOrigin=left**3,departure=3*left**2*step,approach=3*left*step**2,easeTarget=step**3;
      const x=easeOrigin*mote.x+departure*(mote.x*.72+landingX*.28)+approach*(landingX*.78+mote.spread*16)+easeTarget*(landingX+mote.spread*5);
      const y=easeOrigin*mote.y+departure*(-36+mote.spread*14)+approach*(landingY-16+mote.spread*24)+easeTarget*(landingY+mote.spread*4);
      context.globalAlpha=Math.min(1,progress*12,(1-progress)*9)*(.77+.23*Math.sin(progress*21+mote.shimmer));
      context.fillStyle=mote.color;
      const size=mote.size*(1-.43*step);
      context.fillRect(x,y,size,size);
    }
    context.globalAlpha=1;
    if(timeline.playState==='running' || timeline.pending)frame=requestAnimationFrame(draw);
  }
  return {play(){cancelAnimationFrame(frame);frame=requestAnimationFrame(draw);},clear(){cancelAnimationFrame(frame);clear();}};
}

export function paintResetStack(button,count){
  const stack=button.querySelector('.qo-reset-stack');
  const layers=Math.max(1,Math.min(5,count));
  stack.dataset.cards=String(count?layers:0);
  if(stack.childElementCount===layers+1 || button.dataset.resetMotion)return;
  const cards=Array.from({length:layers},(_,index)=>{
    const card=create('span','qo-reset-card');
    card.style.setProperty('--qo-card-layer',String(index-layers+1));
    return card;
  });
  cards.at(-1).classList.add('qo-reset-card-front');
  stack.replaceChildren(...cards,create('canvas','qo-reset-foil'));
}

export function bindResetMotion(button,{target,claim,release,confirm}){
  let press,flight,effects=[],stage='';
  function state(value){
    stage=value;
    if(value)button.dataset.resetMotion=value;
    else delete button.dataset.resetMotion;
    if(value==='dispersing' || value==='rewinding')button.setAttribute('aria-busy','true');
    else button.removeAttribute('aria-busy');
  }
  function finish(){
    press?.cancel();effects.forEach(animation=>animation.cancel());flight?.clear();
    press=null;flight=null;effects=[];state('');release(motion);
  }
  const settled=animations=>Promise.allSettled(animations.map(animation=>animation.finished));
  async function rewind(){
    if(!stage || stage==='rewinding')return;
    if(reduced.matches){finish();return;}
    state('rewinding');
    try{
      for(const animation of effects)animation.reverse();
      flight?.play();
      await settled(effects);
      flight?.clear();effects.forEach(animation=>animation.cancel());effects=[];
      if(press){press.reverse();await settled([press]);}
    }finally{finish();}
  }
  const motion={finish,rewind};
  button.onpointerdown=event=>{
    if(event.button!==0 || stage || button.disabled || reduced.matches || !claim(motion))return;
    state('pressed');
    press=button.querySelector('.qo-reset-card-front').animate([{transform:rest},{transform:drawn}],{duration:120,easing:'ease-out',fill:'both'});
  };
  button.onpointerleave=button.onpointercancel=()=>{if(stage==='pressed')void rewind();};
  button.onpointerup=()=>{
    const released=press;
    if(stage==='pressed')setTimeout(()=>{if(stage==='pressed' && press===released)void rewind();},350);
  };
  button.onclick=async()=>{
    if(stage && stage!=='pressed')return;
    if(button.disabled){if(stage)await rewind();return;}
    if(!stage && !claim(motion))return;
    state('dispersing');
    if(!reduced.matches){
      const stack=button.querySelector('.qo-reset-stack'),card=stack.querySelector('.qo-reset-card-front'),canvas=stack.querySelector('.qo-reset-foil');
      const initial=press?getComputedStyle(card).transform:rest;
      press?.pause();
      const timing={duration:flightMs,fill:'both'};
      effects=[card.animate([
        {transform:initial,opacity:1,offset:0,easing:'cubic-bezier(.18,.75,.32,1)'},
        {transform:lifted,opacity:1,filter:'brightness(1.12)',offset:.18},
        {transform:lifted,opacity:.52,filter:'brightness(1.45)',offset:.26},
        {transform:lifted,opacity:0,offset:.39},
        {transform:lifted,opacity:0,offset:1},
      ],timing)];
      flight=foilFlight(canvas,effects[0],stack,target);flight?.play();
      await settled(effects);
      flight?.clear();
    }
    state('preview');
    if(!confirm())await rewind();
  };
}
