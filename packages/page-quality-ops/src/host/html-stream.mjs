const incomplete=()=>({outcome:'unknown',code:'incomplete_response'});
const maxEvent=4*1024*1024;
const maxOutput=512*1024;

export function responseText(output){
  if(!Array.isArray(output))return '';
  return output.filter(item=>item?.type==='message' && item.role==='assistant')
    .flatMap(item=>Array.isArray(item.content)?item.content:[]).filter(part=>part?.type==='output_text').map(part=>part.text).join('');
}

export async function readHtmlStream(body){
  if(!body)return incomplete();
  const reader=body.getReader(),decoder=new TextDecoder();
  let pending='',text='';
  const frameEnd=/\r?\n\r?\n/;
  try{
    while(true){
      const chunk=await reader.read();
      if(chunk.done)return incomplete();
      pending+=decoder.decode(chunk.value,{stream:true});
      for(let match;(match=frameEnd.exec(pending));){
        if(match.index>maxEvent)return incomplete();
        const frame=pending.slice(0,match.index);
        pending=pending.slice(match.index+match[0].length);
        const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
        if(!data)continue;
        if(data==='[DONE]')return incomplete();
        let event;
        try{event=JSON.parse(data);}catch{return incomplete();}
        if(event?.type==='response.output_text.delta' && typeof event.delta==='string'){
          text+=event.delta;
          if(text.length>maxOutput)return {outcome:'unknown',code:'html_output_too_large'};
        }
        if(event?.type==='response.completed' || event?.type==='response.done'){
          const result=event.response;
          if(result?.error || result?.incomplete_details || (result?.status ? result.status!=='completed' : event.type!=='response.completed'))return incomplete();
          if(result?.output?.some?.(item=>item?.type==='message' && item.content?.some?.(part=>part?.type==='refusal')))return incomplete();
          const html=responseText(result?.output)||text;
          if(Buffer.byteLength(html)>maxOutput)return {outcome:'unknown',code:'html_output_too_large'};
          return html.trim()?{outcome:'completed',text:html}:{outcome:'unknown',code:'no_final'};
        }
        if(['response.failed','error'].includes(event?.type))return {outcome:'unknown',code:'html_stream_failed'};
        if(['response.incomplete','response.refusal.delta','response.refusal.done'].includes(event?.type))return incomplete();
      }
      if(pending.length>maxEvent)return incomplete();
    }
  }finally{
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
