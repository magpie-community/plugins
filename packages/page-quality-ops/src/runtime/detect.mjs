import { admitsProbe, decideRound } from '../domain/verdict.mjs';
import { candyPrompt, scoreCandy } from '../domain/candy.mjs';
import { modelIssue } from '../domain/settings.mjs';
import { preflight, requiredWindowKeys } from '../host/eligibility.mjs';

function blocked(snapshot, settings, account, context) {
  return preflight(snapshot,context) ?? modelIssue(settings,account);
}

export async function runChecks({host, account, settings, items, before, context, reserve, finishAttempt, stillCurrent, now, signal, render, channel='direct'}) {
  const evidence=[];
  const authentication=[];
  let snapshot;
  let image=null;
  let stopped=false;
  let skipReason=null;
  for (const item of items) {
    if (stopped) {evidence.push({item,outcome:'not_sent'});continue;}
    if (!stillCurrent() || signal.aborted) throw Error('job_cancelled');
    snapshot=await host.eligibility(account,settings.model,{refresh:false,quotaSince:context.quotaSince});
    if (preflight(snapshot,context)==='quota_unknown') snapshot=await host.eligibility(account,settings.model,{refresh:true,quotaSince:context.quotaSince});
    const reason=blocked(snapshot,settings,account,{...context,now:now()});
    if (reason) {
      skipReason=reason; stopped=true;
      const unavailable=reason==='quota_unknown' ? requiredWindowKeys(snapshot.quota).filter(key=>snapshot.quota[key]?.state==='unknown') : [];
      evidence.push({item,outcome:'gate_closed',code:reason,...(unavailable.length?{unavailableWindows:unavailable}:{})});continue;
    }
    if(item==='probe' && snapshot.ticketHeaderConfigured===false){
      skipReason='probe_setup_required';
      evidence.push({item,outcome:'gate_closed',code:skipReason,gatewayRequestCount:0});
      continue;
    }
    if (item==='probe' && (!admitsProbe(host.capabilities.probe) || context.probeDisabled) || item==='html' && !render) {
      evidence.push({item,outcome:item==='probe'?'unknown':'unavailable',code:`${item}_unavailable`});continue;
    }
    if (!reserve(item) || signal.aborted) throw Error('job_cancelled');
    let sample;
    try {
      if (item==='probe') {
        const probe=await host.probeOnce(account,settings,signal,stillCurrent);
        sample={outcome:probe.outcome,code:probe.code ?? probe.outcome,wireRequestCount:probe.wireRequestCount ?? null};
        if(probe.outcome==='unknown' && probe.code==='probe_no_first_ticket') {
          if(snapshot.ticketHeaderConfigured===true)sample.code='probe_missing_after_passthrough';
        }
        if(probe.gatewayRequestCount!==undefined)sample.gatewayRequestCount=probe.gatewayRequestCount;
        if (!['pass','fail','baseline_missing','known_baseline_missing','limit','unavailable','unknown','model_unavailable'].includes(sample.outcome)) sample={...sample,outcome:'unknown',code:'invalid_verdict'};
        if(host.capabilities.probe.maxWire===0 && !['known_baseline_missing','baseline_missing','unknown','unavailable'].includes(sample.outcome)) sample={...sample,outcome:'unknown',code:'invalid_verdict'};
      } else {
        const html=item==='html';
        const send=channel==='bps' ? host.runBpsCandy?.bind(host):host.runPinned.bind(host);
        const reply=send ? await send(account,settings,html ? settings.htmlPrompt : candyPrompt,
          html ? '只输出可独立渲染的完整 HTML。' : '只输出最终答案数字，不要解释。',signal,html?{mode:'html'}:undefined) : {outcome:'unavailable',code:'bps_unavailable'};
        if(reply.authEvidence && host.capabilities.credentialEvidence && channel==='direct' && reply.authEvidence.accountKey===account.accountKey){
          const {outcome,epoch,direct,revocationCode}=reply.authEvidence;
          authentication.push({item,outcome,epoch,direct,revocationCode});
        }
        if (reply.outcome!=='completed') sample={outcome:reply.outcome,code:reply.code};
        else if (html) {
          try {image=await render(reply.text,signal);sample={outcome:'captured',code:'image_saved'};}
          catch {sample={outcome:'unknown',code:signal.aborted?'interrupted':'html_failed'};}
        }
        else sample=scoreCandy(reply.text);
        sample.wireRequestCount=reply.wireRequestCount ?? null;
      }
    } catch(error) {
      const timedOut=error?.name==='TimeoutError' || error?.code==='ETIMEDOUT';
      sample={outcome:'unknown',code:signal.aborted?'interrupted':timedOut?'request_timeout':'transport_error'};
    }
    if (sample.wireRequestCount > (item==='probe' ? host.capabilities.probe.maxWire ?? 2 : 1) || sample.gatewayRequestCount>2) {sample.outcome='unknown';sample.code='budget_violation';image=null;}
    stopped=['limit','model_unavailable'].includes(sample.outcome) || ['budget_violation','probe_http_429'].includes(sample.code);
    if(item==='probe' && !['pass','fail','limit'].includes(sample.outcome))sample.outcome='unknown';
    finishAttempt(item,sample);
    evidence.push({item,...sample});
  }
  const outcomes=evidence.map(sample=>sample.outcome);
  const html=items[0]==='html';
  const quality=html ? {category:image ? 'html':outcomes.includes('limit') ? 'limit':skipReason ? 'skip':'unknown',afterQuality:before,
    holdsToAdd:outcomes.includes('limit') ? ['limit']:[],holdsToRelease:[]} : decideRound(before,items,outcomes,{direct:channel==='direct'});
  const authSamples=items.map((item,index)=>authentication.find(sample=>sample.item===item) ?? {item,outcome:outcomes[index]});
  if(channel!=='direct') {
    for(const sample of evidence)sample.channel=channel;
    if(quality.holdsToAdd.includes('limit')) quality.holdsToAdd=quality.holdsToAdd.filter(reason=>reason!=='limit');
  }
  return {...quality,evidence,snapshot,skipReason,image,authSamples};
}
