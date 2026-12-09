const regions=new Intl.DisplayNames(['zh-CN'],{type:'region'});
const englishRegions=new Intl.DisplayNames(['en'],{type:'region'});
const collator=new Intl.Collator('zh-CN');
const system={id:'',label:'跟随系统',search:'跟随系统 system'};

export function regionSettings(form,save){
  const input=form.querySelector('[data-region-zone]');
  const list=form.querySelector('#qo-region-options');
  const status=form.querySelector('[data-region-status]');
  let zones=[system],selected='',pending,visible=[],active=-1,expanded=false;
  const currentLabel=()=>zones.find(zone=>zone.id===selected)?.label??selected;

  function close(){
    expanded=false;list.hidden=true;input.value=currentLabel();
    input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');
    status.textContent='';
  }

  function highlight(index){
    active=index;
    for(const [position,option] of [...list.children].entries())option.toggleAttribute('data-active',position===index);
    const option=list.children[index];
    if(option){
      input.setAttribute('aria-activedescendant',option.id);
      if(option.offsetTop<list.scrollTop)list.scrollTop=option.offsetTop;
      else if(option.offsetTop+option.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=option.offsetTop+option.offsetHeight-list.clientHeight;
    }else input.removeAttribute('aria-activedescendant');
  }

  async function choose(zone){
    close();
    if(zone.id===selected)return;
    input.value=zone.label;input.readOnly=true;
    try {await save({timeZone:zone.id});}
    catch {input.value=currentLabel();status.textContent='时区未保存，请重试。';}
    finally {input.readOnly=false;}
  }

  function render(){
    const query=input.value.trim().toLowerCase();
    const byCode=zones.filter(zone=>zone.code===query);
    visible=byCode.length?byCode:zones.filter(zone=>zone.search.includes(query));
    list.replaceChildren(...visible.map((zone,index)=>{
      const option=document.createElement('button');
      option.type='button';option.id=`qo-region-option-${index}`;option.tabIndex=-1;
      option.setAttribute('role','option');option.setAttribute('aria-selected',String(zone.id===selected));
      option.textContent=zone.label;option.onmousedown=event=>event.preventDefault();
      option.onclick=()=>void choose(zone);
      return option;
    }));
    status.textContent=visible.length?'':'没有匹配的时区。';
    list.hidden=!visible.length;
    input.setAttribute('aria-expanded',String(visible.length>0));
    highlight(-1);
  }

  function open(){
    if(expanded || input.readOnly)return;
    expanded=true;input.value='';render();
  }

  function load(){
    pending??=fetch(new URL('./zone.tab',import.meta.url)).then(response=>{
      if(!response.ok)throw Error('region_list_unavailable');
      return response.text();
    }).then(text=>{
      const entries=text.split(/\r?\n/).filter(line=>/^[A-Z]{2}\t/.test(line)).flatMap(line=>{
        const [code,,id]=line.split('\t');
        try {new Intl.DateTimeFormat('en',{timeZone:id});} catch {return [];}
        const country=regions.of(code),english=englishRegions.of(code),label=`${country} (${code}) · ${id}`;
        return [{id,label,code:code.toLowerCase(),search:`${code} ${country} ${english} ${id} ${id.replaceAll('_',' ')}`.toLowerCase()}];
      }).sort((left,right)=>collator.compare(left.label,right.label));
      zones=[system,{id:'UTC',label:'协调世界时 (UTC)',search:'utc 协调世界时'},...entries];
      input.disabled=false;
      if(!expanded)input.value=currentLabel();
    }).catch(()=>{status.textContent='无法加载时区列表，请重新打开设置页。';pending=null;});
  }

  input.onfocus=open;
  input.onclick=open;
  input.onblur=()=>{if(expanded)close();};
  input.oninput=()=>{expanded=true;render();};
  input.onkeydown=event=>{
    if(event.isComposing || event.keyCode===229 || input.readOnly)return;
    if(['ArrowDown','ArrowUp'].includes(event.key)){
      event.preventDefault();open();
      if(visible.length)highlight(active<0 && event.key==='ArrowUp'?visible.length-1:Math.min(visible.length-1,Math.max(0,active+(event.key==='ArrowDown'?1:-1))));
    }else if(event.key==='Enter' && expanded){
      event.preventDefault();
      if(visible[active] || visible.length===1)void choose(visible[active]??visible[0]);
    }else if(event.key==='Escape' && expanded){event.preventDefault();close();}
  };

  return {load,sync(zone){if(selected!==zone){selected=zone;if(!expanded)input.value=currentLabel();}}};
}
