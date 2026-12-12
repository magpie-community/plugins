import { listChatGptAccounts } from './accounts.mjs';
import { readQuota, readHostStatus, requiredWindows } from './eligibility.mjs';
import { createHash } from 'node:crypto';
import { probeTickets } from './ticket-probe.mjs';
import {isDetectionRoute,detectionHeaders} from './detection-session.mjs';
import { setTicketHeader, headerState, providerFile } from './ticket-setup.mjs';
import { readHtmlStream,responseText } from './html-stream.mjs';

export const maxAccountConcurrency=1000;
const concurrencyRef=account=>account.kind==='oauth'?account.user:account.kind==='key'?account.hostId:null;

export function localGateway(address = process.env.MAGPIE_ADDR || '127.0.0.1:3425') {
  const url = new URL(address.includes('://') ? address : `http://${address}`);
  if (url.protocol !== 'http:' || !['127.0.0.1','[::1]','localhost'].includes(url.hostname) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) throw Error('local_gateway_required');
  return url.origin;
}

export class MagpieHost {
  constructor({address, instance, fetcher = fetch, key = async () => null, now = Date.now, configFile = providerFile} = {}) {
    this.origin = localGateway(address);
    this.instance = instance ?? this.origin;
    this.fetcher = fetcher;
    this.key = key;
    this.now = now;
    this.configFile=configFile;
    this.pendingQuota = new Map();
    this.capabilities = Object.freeze({probe:{maxGatewayRequests:2,accountBoundVerdict:true},event5xx:false,credentialEvidence:false});
  }

  async request(path, {method='GET', body, pin, headers:extraHeaders, admin=false, signal, guard, onSend, timeout=15_000, deadline}={}) {
    const token = await this.key(admin ? 'admin' : 'gateway');
    if (admin && !token) throw Error('management_unauthorized');
    const headers = new Headers({accept:'application/json'});
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body) headers.set('Content-Type','application/json');
    if (pin) headers.set('X-Magpie-Account',encodeURIComponent(pin));
    for(const [name,value] of Object.entries(extraHeaders ?? {}))if(typeof value==='string' && value)headers.set(name,value);
    const requestDeadline=deadline??AbortSignal.timeout(timeout);
    if(guard && !guard()) throw Error('stale_intent');
    onSend?.();
    return this.fetcher(this.origin+path, {method, headers, body:body ? JSON.stringify(body) : undefined,
      redirect:'error', signal:signal ? AbortSignal.any([signal,requestDeadline]) : requestDeadline});
  }

  async json(path, options) {
    const response = await this.request(path,options);
    if (!response.ok) { await response.body?.cancel(); throw Error(`gateway_http_${response.status}`); }
    return response.json();
  }

  async verifyManagementKey(secret) {
    let response;
    try {
      response = await this.fetcher(this.origin + '/v1/magpie/admin/providers', {
        headers:{Authorization:`Bearer ${secret}`, Accept:'application/json'},
        redirect:'error', signal:AbortSignal.timeout(6000),
      });
    } catch { throw Error('gateway_verification_unavailable'); }
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 401) throw Error('gateway_key_rejected');
      if (response.status === 403) throw Error('gateway_management_required');
      throw Error('gateway_verification_unavailable');
    }
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.providers)) throw Error('gateway_verification_unavailable');
  }

  async listAccounts() {
    return listChatGptAccounts(await this.json('/v1/magpie/accounts?provider=codex&models=full'),this.instance);
  }

  async ticketStatus() {
    try {
      const catalog=await this.json('/v1/magpie/admin/providers',{admin:true});
      const matches=catalog.providers.filter(row=>row.id==='codex' && row.account?.agent==='codex');
      if(catalog.fileError || matches.length!==1)return {state:'unknown'};
      const configured=headerState(matches[0].replyHeaders);
      return {state:configured===null?'unknown':configured?'enabled':'missing'};
    } catch{return {state:'unknown'};}
  }

  async accountConcurrency(accounts,{requireConfigured=false}={}){
    const [live,catalog]=await Promise.all([
      this.json('/v1/magpie/concurrency',{timeout:3500}).catch(()=>null),
      this.json('/v1/magpie/admin/providers',{admin:true,timeout:3500}).catch(()=>null),
    ]);
    const providers=new Map((!catalog?.fileError && Array.isArray(catalog?.providers)?catalog.providers:[]).map(provider=>[provider.id,provider]));
    const lanes=live?.data;
    const measured=lanes && typeof lanes==='object' && !Array.isArray(lanes);
    return new Map(accounts.map(account=>{
      const laneKey=account.kind==='oauth'&&account.user?`${account.provider}@${account.user.toLowerCase()}`:
        account.kind==='key'?`${account.provider}#${account.hostId}`:null;
      const lane=laneKey && lanes?.[laneKey];
      const provider=providers.get(account.provider);
      if(requireConfigured && !provider)throw Error('account_concurrency_failed');
      const configured=provider ? provider.maxConcurrency??provider.pluginConcurrency??0 : null;
      const ref=concurrencyRef(account)?.toLowerCase();
      const custom=ref && Object.hasOwn(provider?.accountConcurrency??{},ref)?provider.accountConcurrency[ref]:null;
      const override=Number.isSafeInteger(custom)?custom:null;
      const limit=override??(Number.isSafeInteger(lane?.limit)?lane.limit:Number.isSafeInteger(configured)?configured:null);
      let used=null;
      if(measured && laneKey && !lane)used=0;
      if(Number.isSafeInteger(lane?.busy))used=lane.busy;
      return [account.accountKey,{used,limit,override}];
    }));
  }

  async setAccountConcurrency(key,limit,signal){
    if(limit!==null && (!Number.isSafeInteger(limit) || limit<0 || limit>maxAccountConcurrency))throw Error('invalid_account_concurrency');
    const rows=await this.listAccounts();
    const target=rows.find(account=>account.accountKey===key);
    if(!target)throw Error('account_unavailable');
    const reference=concurrencyRef(target);
    if(!reference || rows.filter(account=>account.provider===target.provider &&
      concurrencyRef(account)?.toLowerCase()===reference.toLowerCase()).length!==1)throw Error('routing_reference_unavailable');
    signal?.throwIfAborted();
    const response=await this.request('/v1/magpie/admin/provider/accountconcurrency',{
      admin:true,method:'POST',body:{id:target.provider,account:reference,limit},signal,
    });
    await response.body?.cancel();
    if(response.status===404)throw Error('account_concurrency_unavailable');
    if(response.status===403)throw Error('gateway_management_required');
    if(response.status===401)throw Error('gateway_key_rejected');
    if(!response.ok)throw Error('account_concurrency_failed');
    const reading=(await this.accountConcurrency([target],{requireConfigured:true})).get(key);
    if(reading.override!==limit)throw Error('account_concurrency_failed');
    return reading;
  }

  async configureTicketHeader(enabled=true) {
    const desired=enabled?'enabled':'missing';
    const current=await this.ticketStatus();
    if(current.state===desired)return current;
    if(current.state==='unknown')throw Error('ticket_status_unknown');
    try {setTicketHeader(this.configFile(),enabled);}
    catch(error){throw Error(error.message.startsWith('ticket_config_')?error.message:'ticket_config_write_failed');}
    for(let attempt=0;attempt<6;attempt++){
      if(attempt)await Bun.sleep(250);
      const checked=await this.ticketStatus();
      if(checked.state===desired)return checked;
    }
    return {state:'pending'};
  }

  async recentConversationAccounts(accounts,since,signal,legacyAttempt=()=>false) {
    const trace=await this.json('/v1/magpie/trace',{admin:true,signal,timeout:3500});
    const seen=new Map();
    for(const route of trace.routes??[]) {
      if(typeof route.session!=='string' || !route.session || route.canceled || isDetectionRoute(route))continue;
      const attempt=route.tries?.at(-1);
      const seat=attempt && route.order?.find(item=>item.id===attempt.id && item.provider==='codex' && item.kind==='account');
      if(!seat || (attempt.done && !(attempt.status>=200 && attempt.status<300)))continue;
      const who=(seat.user || seat.who || '').toLowerCase();
      const matched=accounts.filter(account=>who && account.user?.toLowerCase()===who);
      if(matched.length!==1)continue;
      const start=Date.parse(route.time);
      if(!Number.isFinite(start) || start>this.now()+1000)continue;
      const key=matched[0].accountKey;
      const inflight=Number(!route.done && !attempt.done);
      const last=inflight?this.now():Math.max(start+(Number(route.ms)||0),Number(route.contentAt)||0);
      if(!Number.isFinite(last) || last<since || last>this.now()+1000)continue;
      if(route.pinned && route.agent==='Bun' && legacyAttempt(key,start))continue;
      const session=createHash('sha256').update(route.session).digest('hex');
      const previous=seen.get(session);
      if(!previous || start>previous.start || (start===previous.start && last>previous.last))seen.set(session,{key,last,start,inflight});
    }
    return seen;
  }

  quotaReport(path,options) {
    if (!this.pendingQuota.has(path)) {
      const pending = this.json(path,options).finally(() => this.pendingQuota.delete(path));
      this.pendingQuota.set(path, pending);
    }
    return this.pendingQuota.get(path);
  }

  async eligibility(account, model, {refresh=false, quotaSince=null}={}) {
    const [quotaData, providers] = await Promise.all([
      this.quotaReport('/v1/magpie/quotas?kept=1').catch(()=>null),
      this.json('/v1/magpie/admin/providers',{admin:true}).catch(() => null),
    ]);
    let quota = readQuota(quotaData,account,this.now(),quotaSince);
    const windows = requiredWindows(quota);
    if (refresh && windows.some(window => window.state === 'unknown') && !windows.some(window => window.state === 'full')) {
      quota = await this.refreshAccountQuota(account,quotaSince).catch(()=>quota);
    }
    return {...readHostStatus(providers,account,model,this.now()),quota};
  }

  async quotaSnapshot(accounts) {
    const payload=await this.json('/v1/magpie/quotas?kept=1');
    const now=this.now();
    return new Map(accounts.map(account=>[account.accountKey,{quota:readQuota(payload,account,now)}]));
  }

  async refreshAccountQuota(account,quotaSince=null) {
    if(account.provider!=='codex' || !account.user) throw Error('quota_reference_unavailable');
    const params=new URLSearchParams({provider:account.provider,user:account.user});
    const payload=await this.quotaReport(`/v1/magpie/quotas/refresh?${params}`,{method:'POST',timeout:36000})
      .catch(()=>{throw Error('quota_refresh_failed');});
    const refreshed=readQuota(payload,account,this.now(),quotaSince);
    if(refreshed.report?.windows.length || refreshed.report?.resets?.count>0) return refreshed;
    const latest=await this.quotaReport('/v1/magpie/quotas?kept=1');
    return readQuota(latest,account,this.now(),quotaSince);
  }

  async refreshQuotaForDisplay(account) {
    let quota,failure;
    try {quota=await this.refreshAccountQuota(account);}
    catch(error){failure=error;}
    const providers=await this.json('/v1/magpie/admin/providers',{admin:true,timeout:3500}).catch(()=>null);
    const {login}=readHostStatus(providers?.fileError?null:providers,account,null,this.now());
    if(login==='required')return {login};
    if(failure)throw failure;
    return {quota,login};
  }

  async useReset(account) {
    if(account.provider!=='codex' || account.kind!=='oauth' || !account.user)throw Error('quota_reference_unavailable');
    const matches=(await this.listAccounts()).filter(row=>row.kind==='oauth' && row.user.toLowerCase()===account.user.toLowerCase());
    if(matches.length!==1 || matches[0].accountKey!==account.accountKey)throw Error('quota_reference_unavailable');
    if(!await this.key('gateway'))throw Error('quota_reset_unauthorized');
    const params=new URLSearchParams({user:account.user});
    const response=await this.request(`/v1/magpie/quotas/codex-reset?${params}`,{method:'POST',timeout:36000}).catch(()=>{throw Error('quota_reset_uncertain');});
    const body=await response.json().catch(()=>null);
    if(['no_credit','nothing_to_reset'].includes(body?.code))throw Error(body.code);
    if([401,403].includes(response.status))throw Error('quota_reset_unauthorized');
    if(!response.ok || body?.code!=='reset')throw Error('quota_reset_uncertain');
    return {code:'reset'};
  }

  async rateLimitResult(account,model,payload){
    if(account.provider==='codex' && account.kind==='oauth' && payload?.error?.type==='usage_limit_reached'){
      return {outcome:'limit',code:'upstream_429'};
    }
    const current=await this.eligibility(account,model);
    if(current.cooldown==='active')return {outcome:'limit',code:'host_confirmed_429'};
    return {outcome:'unknown',code:'unattributed_429'};
  }

  async runPinned(account, settings, input, instructions, signal, {mode}={}) {
    const html=mode==='html',timeout=html?600_000:90_000;
    const deadline=html?AbortSignal.timeout(timeout):undefined;
    try{
      const response=await this.request('/v1/responses',{method:'POST',pin:account.pin,headers:{...detectionHeaders(),...(html?{Accept:'text/event-stream'}:{})},signal,timeout,deadline,
        body:{model:`codex/${settings.model}`,reasoning:{effort:settings.effort},input,instructions,store:false,stream:html}});
      if(html && response.ok && /(?:^|\s|;)text\/event-stream\b/i.test(response.headers.get('content-type')??''))return await readHtmlStream(response.body);
      const payload=await response.json().catch(()=>{deadline?.throwIfAborted();return null;});
      const code=payload?.error?.code;
      if(response.status===429)return this.rateLimitResult(account,settings.model,payload);
      if(code==='model_not_found' || code==='model_unavailable')return {outcome:'model_unavailable',code:'model_unavailable'};
      if(!response.ok)return {outcome:'unknown',code:`gateway_http_${response.status}`};
      if(payload?.status!=='completed' || payload.error || !Array.isArray(payload.output))return {outcome:'unknown',code:'incomplete_response'};
      const text=responseText(payload.output);
      return text.trim()?{outcome:'completed',text}:{outcome:'unknown',code:'no_final'};
    }catch(error){
      signal?.throwIfAborted();
      deadline?.throwIfAborted();
      throw error;
    }
  }

  probeOnce(account,settings,signal,stillCurrent) {
    return probeTickets(this,account,settings,signal,stillCurrent);
  }

  forwardConversation(account,model,session,body,bearer,signal,path) {
    return this.fetcher(this.origin+path,{
      method:'POST',redirect:'error',signal,
      headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json','x-magpie-session':session,'x-magpie-account':encodeURIComponent(account.pin)},
      body:JSON.stringify({...body,model:`codex/${model}`}),
    });
  }

  async readRouting(key) {
    const account = (await this.listAccounts()).find(row => row.accountKey === key);
    if (!account) throw Error('account_unavailable');
    return account;
  }

  async setRouting(key, enabled, guard) {
    const rows = await this.listAccounts();
    const account = rows.find(row=>row.accountKey===key);
    if(!account)throw Error('account_unavailable');
    let endpoint,body;
    if(account.kind==='key') {
      const metadata=await this.json('/v1/magpie/admin/providers',{admin:true});
      const providers=metadata?.providers?.filter(row=>row.id===account.provider);
      const keys=providers?.length===1 ? providers[0].keyList?.filter(row=>row.id===account.hostId):[];
      if(keys?.length!==1)throw Error('routing_reference_unavailable');
      endpoint='keys';body={id:account.provider,ref:keys[0].id};
    } else if(account.kind==='oauth' && account.user) {
      if(rows.filter(row=>row.kind==='oauth' && row.provider===account.provider && row.user?.toLowerCase()===account.user.toLowerCase()).length!==1)throw Error('routing_reference_unavailable');
      endpoint='login';body={agent:'codex',user:account.user};
    } else throw Error('routing_reference_unavailable');
    const response = await this.request(`/v1/magpie/admin/${endpoint}/${enabled ? 'on' : 'off'}`, {guard,admin:true,method:'POST',body});
    await response.body?.cancel();
    if (!response.ok) throw Error(`management_http_${response.status}`);
    return this.readRouting(key);
  }
}
