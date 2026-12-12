import {api} from './api.js';
import {invoke} from './view.js';

const levels=['none','minimal','low','medium','high','xhigh','max','ultra'];

export function groupEditor(view,refresh,persist){
  const list=document.querySelector('[data-group-rows]');
  const template=document.querySelector('[data-group-row-template]');
  const rows=new Map();
  let pending=Promise.resolve();
  function serialize(operation){
    const result=pending.then(operation);
    pending=result.catch(()=>{});
    return result;
  }
  return function render(){
    const {accounts,groups=[]}=view.data;
    const scopes=[...groups];
    if(!groups.length || accounts.some(account=>!account.groupId))scopes.push({id:'',name:'未分组'});
    const wanted=new Set(scopes.map(group=>group.id));
    for(const [id,row] of rows)if(!wanted.has(id)){row.root.remove();rows.delete(id);}
    scopes.forEach((group,index)=>{
      if(!rows.has(group.id)){
        const root=template.content.firstElementChild.cloneNode(true);
        rows.set(group.id,modelRow(root,group.id,view,refresh,persist,serialize));
      }
      const row=rows.get(group.id);
      if(list.children[index]!==row.root)list.insertBefore(row.root,list.children[index]??null);
      row.root.querySelector('[data-group-name-label]').textContent=group.name;
      row.root.setAttribute('aria-label',group.name);
      row.render();
    });
  };
}

function modelRow(root,id,view,refresh,persist,serialize){
  root.setAttribute('role','group');
  const editor=root.querySelector('.qo-model-editor');
  editor.id=`qo-model-editor-${id||'default'}`;
  root.querySelector('label[for]').htmlFor=editor.id;
  const picker=root.querySelector('[name=modelChoice]');
  const strength=root.querySelector('[name=reasoningEffort]');
  const probe=root.querySelector('[name=probe]');
  const candy=root.querySelector('[name=candy]');
  const enabled=root.querySelector('[name=groupEnabled]');
  let signature='';
  const currentGroup=()=>view.data.groups?.find(group=>group.id===id);
  const members=()=>view.data.accounts.filter(row=>(row.groupId??'')===id);
  function setStrengths(model,wanted){
    const entries=members().flatMap(row=>row.models.filter(entry=>entry.id===model));
    const available=model?(entries[0]?.levels??levels).filter(level=>entries.every(entry=>entry.levels.includes(level))):[];
    strength.replaceChildren(...available.map(level=>new Option(level,level)));
    strength.value=available.includes(wanted)?wanted:available.includes('medium')?'medium':available[0]??'';
  }
  function render(force=false){
    const {settings}=view.data;
    const group=currentGroup(),accounts=members();
    const next=JSON.stringify([group,settings.ungroupedEnabled,settings.model,settings.effort,settings.probe,settings.candy,settings.customModels,accounts.map(row=>row.models)]);
    if(!force && next===signature)return;
    if(!force && !editor.readOnly)return;
    signature=next;
    const model=group?.model??settings.model;
    const shared=(accounts[0]?.models??[]).filter(entry=>accounts.every(row=>row.models.some(candidate=>candidate.id===entry.id)));
    const choices=new Set([...shared.map(entry=>entry.id),...settings.customModels,...(model?[model]:[])]);
    picker.replaceChildren(...Array.from(choices,id=>new Option(id,id)));
    picker.value=editor.value=model??'';
    setStrengths(model,group?.effort??settings.effort);
    probe.checked=group?.probe??settings.probe;
    candy.checked=group?.candy??settings.candy;
    enabled.checked=group?.enabled??settings.ungroupedEnabled;
  }
  async function save(model,effort,methods={}){
    root.inert=true;
    try{
      await serialize(async()=>{
        if(id){
          const group=currentGroup();
          if(!group)throw Error('分组已删除。');
          await api.write('groups','POST',{action:'update',id,name:group.name,model,effort,...methods,expectedRev:view.data.configRev});
          await refresh();
        }else{
          const customModels=[...view.data.settings.customModels];
          if(!members().some(row=>row.models.some(entry=>entry.id===model)) && model && !customModels.includes(model))customModels.push(model);
          await persist({model,effort,customModels,...methods});
        }
      });
    }finally{root.inert=false;render(true);}
  }
  editor.readOnly=true;
  editor.ondblclick=()=>{editor.readOnly=false;editor.select();};
  editor.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();editor.blur();}};
  editor.onblur=invoke(()=>{
    editor.readOnly=true;
    const model=editor.value.trim();
    if(!model || model===picker.value){editor.value=picker.value;return;}
    setStrengths(model,strength.value);
    return save(model,strength.value||null);
  });
  picker.onchange=invoke(()=>{setStrengths(picker.value,strength.value);return save(picker.value,strength.value||null);});
  strength.onchange=invoke(()=>save(picker.value||null,strength.value||null));
  for(const input of [probe,candy])input.onchange=invoke(()=>save(currentGroup()?.model??view.data.settings.model,
    currentGroup()?.effort??view.data.settings.effort,{[input.name]:input.checked}));
  enabled.onchange=invoke(()=>{
    const group=currentGroup(),{settings}=view.data;
    return save(group?group.model:settings.model,group?group.effort:settings.effort,{[id?'enabled':'ungroupedEnabled']:enabled.checked});
  });
  return {root,render};
}
