let token='';
const pageAccess=new URLSearchParams(location.hash.slice(1)).get('access');
if(pageAccess)try{history.replaceState(null,'',location.pathname+location.search);}catch{}
let connecting;
const messages={invalid_group_name:'请输入其他分组名称，最多 64 个字符。',group_name_conflict:'分组名称已存在。',invalid_group:'分组已变化，请刷新。',
  pair_limited:'尝试次数过多，请在一分钟后重试。',
  pair_required:'请重新配对。',revision_conflict:'设置已发生变化，请刷新后重试。',
  gateway_key_rejected:'Magpie 拒绝了这把密钥。请从网关密钥列表复制当前有效的密钥。',
  gateway_management_required:'这把密钥缺少本机管理权限。若看不到「高级」，请到「网关 → 网关密钥 → 添加网关密钥」新建一把，再点新密钥右侧的「… → 高级 → 管理 API → 来自本机」。复制新密钥后重试。',
  gateway_verification_unavailable:'无法向本机 Magpie 验证密钥，请确认网关正在运行。',
  quota_reference_unavailable:'Magpie 缺少该账号的额度卡标识。',quota_refresh_failed:'Magpie 刷新额度失败，请稍后重试。',
  plugin_paused:'质量检测已暂停。',
  group_paused:'该分组已关闭检测。',
  ticket_config_location:'无法确认当前 Magpie 实例的配置目录。请检查便携版或自定义配置目录。',
  ticket_config_format:'供应商配置格式无法安全更新。请检查本机 providers.json。',
  ticket_config_write_failed:'无法写入本机供应商配置。请检查配置目录权限后重试。',
  ticket_config_conflict:'供应商配置刚刚发生变化，请重试。',ticket_status_unknown:'无法确认本机 Codex 供应商，请检查网关密钥的管理权限。',
  invalid_gateway_key:'密钥格式有误，请重新粘贴完整的网关密钥。',credential_store_unavailable:'无法访问系统凭据库，请重试。',
  invalid_account_concurrency:'请输入有效的整数并发上限，或留空继承供应商设置。',account_concurrency_unavailable:'当前 Magpie 不支持设置单账号并发。',
  account_concurrency_failed:'Magpie 未确认并发设置，请刷新账号列表后核对。',routing_reference_unavailable:'无法唯一确认该 Magpie 账号。',
  selection_conflict:'所选记录已变化，请刷新。',undo_expired:'撤回时间已过。',invalid_selection:'请先选择适用账号。',invalid_methods:'所选账号的分组均未勾选检测项目。',
  account_unavailable:'账号已不可用。',management_unauthorized:'尚未配置本机管理网关键。',quota_reset_http_401:'网关密钥无权使用重置卡。',quota_reset_http_403:'网关密钥无权使用重置卡。',quota_reset_unauthorized:'网关密钥无权使用重置卡。',quota_reset_uncertain:'重置结果无法确认，请到 Magpie 额度页核对后再操作。',quota_reset_conflict:'该账号已有重置操作进行中，请稍后核对额度。',no_credit:'该账号没有可用重置卡。',nothing_to_reset:'当前没有需要重置的额度。',quota_reset_unavailable:'当前 Magpie 不支持使用重置卡。',service_unavailable:'暂时无法连接后台。'};
async function request(path,method,body,binary=false) {
  const session=token;
  if(self.origin==='null') {
    const response=await fetch('api/page-call',{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
      body:JSON.stringify({path,method,body,session:token}),credentials:'omit',referrerPolicy:'no-referrer'});
    return decode(response,binary,session,path);
  }
  const headers={};
  if(token) headers['X-Quality-Session']=token;
  if(body) headers['Content-Type']='application/json';
  const response=await fetch(`api/${path}`,{method,headers,body:body ? JSON.stringify(body):undefined,cache:'no-store'});
  return decode(response,binary,session,path);
}

async function decode(response,binary,session,path) {
  if(!response.ok) {
    const data=await response.json().catch(()=>null);
    const code=data?.error?.code ?? `HTTP ${response.status}`;
    if(code==='pair_required' && path!=='connect'){
      if(session!==token) throw Error('');
      token='';window.dispatchEvent(new Event('quality-pair-required'));
    }
    const error=Error(messages[code] ?? code);error.code=code;throw error;
  }
  return binary ? response.blob():response.json();
}
function reconnect(){
  if(!/^[0-9a-f]{64}$/.test(pageAccess??''))return Promise.resolve(false);
  connecting??=(async()=>{
    for(const delay of [0,500,1500]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      try {
        const result=await request('connect','POST',{pageAccess});
        token=result.token;return true;
      }catch(error){
        if(error.code && error.code!=='gateway_verification_unavailable' && error.code!=='service_unavailable' && error.code!=='HTTP 502')return false;
      }
    }
    return false;
  })().finally(()=>{connecting=null;});
  return connecting;
}
export const api={get:path=>request(path,'GET'),image:(id,animated=false)=>request(`pictures/${id}${animated?'?animation=1':''}`,'GET',null,true),
  write:(path,method,body)=>request(path,method,{requestId:crypto.randomUUID(),...body}),
  async pair(gatewayKey){const result=await request('pair','POST',{gatewayKey}); token=result.token;}, reconnect,get connected(){return !!token;}};
