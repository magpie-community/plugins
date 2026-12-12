import { expect,test } from 'bun:test';
import { openStore,withWrite } from '../src/db/open.mjs';
import { listHistory,listPictures,appendHistory,savePicture,clearKind,hideBatch,undoBatch } from '../src/db/records.mjs';
import { getSettings,saveSettings,selectAccounts } from '../src/db/catalog.mjs';
import { FakeHost,FakeClock } from './support/fakes.mjs';
import { Engine } from '../src/runtime/engine.mjs';
import { claim,enqueue,reserveAttempt } from '../src/runtime/queue.mjs';

const image={bytes:Uint8Array.from([82,73,70,70,0,0,0,0,87,69,66,80]),width:960,height:600};
async function fixture(){
  const db=openStore(':memory:'),clock=new FakeClock(),host=new FakeHost(),engine=new Engine(db,host,{now:clock.now});
  const accounts=await engine.reload();saveSettings(db,1,{model:'gpt-test',effort:'medium',imageLimit:2});
  selectAccounts(db,2,['A'],accounts,clock.now());
  const options={...getSettings(db),items:['candy']};
  function append(index,category='pass') {
    const job={job_id:`run-${index}`,account_key:'A',source:'manual'};
    appendHistory(db,job,{ruleId:null,label:'A',started:clock.now(),finished:clock.now(),category,beforeQuality:'healthy',afterQuality:'healthy',beforeOn:1,actionStatus:'none',evidence:[]},options);
    clock.advance(1);return job;
  }
  return {db,engine,clock,options,append};
}

test('51 条历史按日期、账号和结果分页，跨页删除一次撤回',async()=>{
  const {db,engine,clock,append}=await fixture();
  try {
    for(let index=0;index<51;index++)append(index,index%10===0?'fail':'skip');
    const all=listHistory(db,{key:'A',types:['fail','skip'],size:10,page:6});
    expect([all.total,all.first,all.last,all.page]).toEqual([51,51,51,6]);
    const matching=listHistory(db,{search:'a',types:['skip'],page:4,size:10});
    expect([matching.total,matching.first,matching.last]).toEqual([45,31,40]);
    expect(listHistory(db,{search:'%'}).total).toBe(0);
    expect(listHistory(db,{key:'A',types:['fail'],size:20}).total).toBe(6);
    expect(listHistory(db,{types:[],size:50}).total).toBe(0);
    const deletion=hideBatch(db,'history',['run-0','run-50'],'A',clock.now());
    expect(listHistory(db,{page:6,types:['fail','skip']}).page).toBe(5);
    expect(undoBatch(db,deletion.batchId,clock.now()+2999).restored).toBe(2);
    expect(listHistory(db,{key:'B'}).total).toBe(0);
    expect(listHistory(db,{from:clock.now()-1,to:clock.now(),types:['fail','skip']}).items[0].run_id).toBe('run-50');
  } finally {await engine.stop();db.close();}
});

test('测试历史将排队和执行中的任务单独列出，过滤后不占用完成分页',async()=>{
  const {db,engine,clock,append}=await fixture();
  try{
    append(1);
    const finishedAt=clock.now();
    engine.submit({source:'manual',accountKey:'A',mode:'probe',requestId:'history-probe'});
    const ongoing=claim(db,engine.epoch,clock.now());
    expect(reserveAttempt(db,ongoing,'probe',clock.now())).toBe(true);
    engine.submit({source:'manual',accountKey:'B',mode:'candy',requestId:'history-candy'});
    engine.submit({source:'manual',accountKey:'B',mode:'html',requestId:'history-html'});
    const all=listHistory(db,{pending:true});
    expect(all.total).toBe(1);
    expect(all.pendingTotal).toBe(3);
    expect(all.pending[0]).toMatchObject({account_key:'A',state:'running',item:'probe',run_at:finishedAt});
    expect(listHistory(db,{pending:true,types:['pass'],search:'B'}).pending).toMatchObject([{account_key:'B',state:'queued',methods:['candy']}]);
    expect(listHistory(db,{pending:true,from:finishedAt+1}).pendingTotal).toBe(0);
    expect(listHistory(db,{pending:true,source:'batch'}).pendingTotal).toBe(0);
    const restUntil=clock.now()+3600000;
    db.query("UPDATE accounts SET rest_until=? WHERE account_key='A'").run(restUntil);
    enqueue(db,{key:'A',source:'scheduled',mode:'quality',dedupe:'limit:rest-history'},restUntil);
    const recheck=now=>listHistory(db,{pending:true,source:'scheduled',now}).pending[0];
    expect(recheck(clock.now())).toMatchObject({due_at:restUntil,state:'queued',wait:'rest',limitRecheck:true});
    expect(recheck(restUntil).wait).toBeNull();
  }finally{await engine.stop();db.close();}
});
test('删 A 图期间新增 C 图，撤回遵守两张上限',async()=>{
  const {db,engine,clock,options,append}=await fixture();
  try {
    const capture=index=>{const job=append(index,'html');savePicture(db,job,image,options,clock.now(),job.job_id);return listPictures(db,'A')[0].picture_id;};
    const first=capture(1),second=capture(2);
    const hidden=hideBatch(db,'image',[first],'A',clock.now());
    const third=capture(3);
    expect(undoBatch(db,hidden.batchId,clock.now()+2998)).toMatchObject({restored:0,retentionExcluded:1});
    expect(listPictures(db,'A').map(row=>row.picture_id)).toEqual([third,second]);
  } finally {await engine.stop();db.close();}
});
for(const kind of ['history','image'])test(`清理${kind}期间完成 HTML 轮只写允许的那一类`,async()=>{
  const {db,engine,clock}=await fixture();
  try {
    let release,entered;
    const rendering=new Promise(resolve=>{entered=resolve;});
    engine.render=()=>{entered();return new Promise(resolve=>{release=()=>resolve(image);});};
    engine.submit({source:'manual',mode:'html',accountKey:'A',requestId:'html'});
    await engine.tick();await rendering;withWrite(db,()=>clearKind(db,kind));clock.advance(100);
    release();await Promise.all(engine.running);
    const pictures=listPictures(db,'A');
    expect(pictures.length).toBe(kind==='history'?1:0);
    if(pictures.length)expect(pictures[0].run_id).toBeNull();
    expect(db.query('SELECT count(*) AS total FROM history').get().total).toBe(kind==='image'?1:0);
  } finally {await engine.stop();db.close();}
});
