import {api} from './api.js';
import {create} from './appearance.js';
import {invoke} from './view.js';

export function groupActions(root,view,refresh,afterMove,afterReset){
  const dialog=root.querySelector('[data-group-dialog]');
  const menu=root.querySelector('[data-group-menu]');
  const field=dialog.querySelector('[data-group-name]');
  const submit=dialog.querySelector('[data-group-submit]');
  const cancel=dialog.querySelector('[data-group-cancel]');
  const message=dialog.querySelector('[data-group-message]');
  let deleting=null;
  async function write(command){
    await api.write('groups','POST',{...command,expectedRev:view.data.configRev});
    await refresh();
  }
  function openDialog(group){
    deleting=group;
    dialog.querySelector('h3').textContent=group?`删除分组「${group.name}」？`:'新建分组';
    message.textContent=group?'组内账号将移回未分组，测试历史保留。':'';
    field.hidden=field.disabled=!!group;
    field.value='';submit.textContent=group?'删除分组':'创建';
    dialog.showModal();(group?cancel:field).focus();
  }
  root.querySelector('[data-new-group]').onclick=()=>openDialog(null);
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=event=>{if(submit.disabled)event.preventDefault();};
  async function confirmGroup(){
    if(submit.disabled)return;
    const name=field.value.trim();
    if(!deleting && !name){message.textContent='请输入分组名称。';field.focus();return;}
    submit.disabled=cancel.disabled=field.readOnly=true;
    message.textContent=deleting?'正在删除分组…':'正在创建分组…';
    try{
      await write(deleting?{action:'delete',id:deleting.id}:{action:'create',name});
      dialog.close();
    }catch(error){message.textContent=error.code==='group_name_conflict'?'该组名已存在。':error.code==='invalid_group_name'?'请输入有效的组名。':error.message;}
    finally{submit.disabled=cancel.disabled=field.readOnly=false;}
  }
  submit.onclick=confirmGroup;
  field.onkeydown=event=>{
    if(event.key!=='Enter' || event.isComposing || event.keyCode===229)return;
    event.preventDefault();void confirmGroup();
  };
  function openMenu(event,items){
    event.preventDefault();
    const anchor=event.currentTarget.getBoundingClientRect();
    const left=event.clientX||anchor.left,top=event.clientY||anchor.bottom;
    const scrollLeft=window.scrollX,scrollTop=window.scrollY;
    if(menu.matches(':popover-open'))menu.hidePopover();
    menu.replaceChildren(...items.map(({name,action})=>{
      const button=create('button','',name);button.type='button';
      button.onclick=invoke(()=>{menu.hidePopover();return action();});return button;
    }));
    menu.style.left=`${Math.max(4,left)}px`;
    menu.style.top=`${Math.max(4,top)}px`;
    menu.showPopover();
    menu.style.left=`${Math.max(4,Math.min(left,innerWidth-menu.offsetWidth-4))}px`;
    menu.style.top=`${Math.max(4,Math.min(top,innerHeight-menu.offsetHeight-4))}px`;
    menu.firstElementChild.focus({preventScroll:true});
    if(window.scrollX!==scrollLeft || window.scrollY!==scrollTop)window.scrollTo({left:scrollLeft,top:scrollTop,behavior:'instant'});
  }
  const move=(event,keys)=>openMenu(event,[
    {name:'使用重置卡',action:()=>afterReset(keys)},
    ...[...(view.data.groups??[]),{id:null,name:'未分组'}].map(group=>({
      name:`移动到${group.name}`,action:async()=>{await write({action:'assign',id:group.id,accountKeys:keys});afterMove(keys);},
    })),
  ]);
  const remove=(event,group)=>openMenu(event,[{name:'删除分组',action:()=>openDialog(group)}]);
  return {move,remove};
}
