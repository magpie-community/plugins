import { api } from './api.js';
import { create,galleryComponent } from './appearance.js';
import { invoke,localStamp } from './view.js';

export function installGallery(view,remove) {
  const pictures=new Map(), urls=new Map();
  const reducedMotion=matchMedia('(prefers-reduced-motion:reduce)');
  let active, playback, sequence=0, paused=reducedMotion.matches;
  const toggle=create('button','qo-gallery-playback');
  toggle.type='button';toggle.hidden=true;
  const dialog=document.querySelector('[data-gallery]');
  const preload=id=>{
    if(!urls.has(id)) urls.set(id,api.image(id).then(blob=>URL.createObjectURL(blob)).catch(error=>{urls.delete(id);throw error;}));
    return urls.get(id);
  };
  function imageFor(picture) {
    const image=create('img');image.alt=`${picture.date} ${picture.time} HTML 截图`;image.draggable=false;
    preload(picture.id).then(src=>{image.src=src;}).catch(()=>{image.alt='截图暂时不可用';});return image;
  }
  function activatePicture(slide) {
    const generation=++sequence;
    if(playback){playback.remove();URL.revokeObjectURL(playback.src);playback=null;}
    toggle.remove();
    active=slide;
    if(!slide?.picture.animated)return;
    const {picture,media}=slide;
    toggle.hidden=false;toggle.textContent=paused?'播放动画':'暂停动画';
    media.append(toggle);
    if(paused)return;
    api.image(picture.id,true).then(blob=>{
      if(generation!==sequence || !dialog.open)return;
      const motion=create('img','qo-gallery-animation');motion.alt='';motion.draggable=false;
      motion.src=URL.createObjectURL(blob);playback=motion;
      return motion.decode().then(()=>{if(generation===sequence)media.prepend(motion);});
    }).catch(()=>{if(generation===sequence){toggle.hidden=true;if(playback){URL.revokeObjectURL(playback.src);playback=null;}}});
  }
  toggle.onclick=()=>{paused=!paused;activatePicture(active);active && toggle.focus({preventScroll:true});};
  reducedMotion.addEventListener('change',()=>{paused=reducedMotion.matches;activatePicture(active);});
  function removePictureButton(account,picture) {
    const button=create('button','qo-image-remove cursor-interaction');button.type='button';button.dataset.removePicture=picture.id;
    button.setAttribute('aria-label',`删除 ${account.name} ${picture.time} 的 HTML 截图`);
    button.append(create('span','qo-delete-glyph'));
    button.onclick=invoke(async()=>{
      const inGallery=!!button.closest('[data-gallery]');
      if(inGallery && !await deck.animateRemoval(button)) return;
      try {await remove('image',[picture.id],account.id,`已删除 ${account.name} ${picture.time} 的 HTML 截图。`);}
      finally {await load(account);if(inGallery) deck.refresh({removedId:picture.id});}
    });return button;
  }
  const deck=galleryComponent({pictures,removePictureButton,imageFor,activatePicture,detailRows:document.querySelector('[data-detail-rows]'),
    undoShelf:document.querySelector('[data-undo-shelf]'),get activePage(){return view.page;},get detailAccountId(){return view.detail;}});
  let opened=null;
  const toPicture=row=>({...row,id:row.picture_id,...localStamp(row.captured_at),model:`${row.model} · ${row.effort}`});
  async function load(account){const result=await api.get(`pictures?accountKey=${account.id}`);pictures.set(account.id,result.items.map(toPicture));}
  async function open(account,id,trigger){await load(account);opened=account;paused=reducedMotion.matches;deck.open(account,id,trigger);}
  function thumb(raw,id,capturedAt) {
    const account={name:raw.label,id:raw.accountKey}, picture={id,...localStamp(capturedAt ?? Date.now())};
    const frame=create('div','qo-image-frame'),button=create('button','qo-thumb cursor-interaction');button.type='button';button.dataset.openGallery=id;
    button.setAttribute('aria-label',`查看 ${raw.label} 的 HTML 截图`);button.append(imageFor(picture));
    button.onclick=invoke(()=>open(account,id,button));frame.append(button,removePictureButton(account,picture));return frame;
  }
  function clearCache(){for(const promise of urls.values()) promise.then(url=>URL.revokeObjectURL(url)).catch(()=>{});urls.clear();pictures.clear();}
  window.addEventListener('pagehide',()=>{activatePicture(null);clearCache();});
  return {thumb,clearCache,async refresh(){if(opened && document.querySelector('[data-gallery]').open){await load(opened);deck.refresh();}}};
}
