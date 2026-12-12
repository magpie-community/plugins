import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { connect as tcpConnect } from 'node:net';
import { connect as tlsConnect, checkServerIdentity } from 'node:tls';

const path = '/api/v1/bamboo/settings/magpie/bound';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ownedId = /^integration-magpie-[0-9a-f]{32}$/;
const revision = n => Number.isSafeInteger(n) && n >= 0;
const protocolSet = new Set(['chat','responses','anthropic','gemini']);
const conflictCodes = new Set(['magpie_host_changed','config_revision_conflict']);
const chatStates = new Set(['bound','not_requested','restored','preserved_operator_change','not_owned']);

function loopback(value) {
  if (typeof value !== 'string' || !/^https?:\/\/(127\.0\.0\.1|\[::1\]):\d{1,5}\/?$/.test(value)) throw new Error('Expected a literal local Host and port.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Expected a literal local Host and port.'); }
  if (!url.port || +url.port === 0) throw new Error('Missing or invalid local port.');
  return url;
}
function capability(value) {
  if (value?.version !== 1 || !uuid.test(value.host_incarnation) || !revision(value.provider_revision)) {
    throw new Error('Unexpected Bamboo capability; stop without a write.');
  }
  return { version: 1, host_incarnation: value.host_incarnation, provider_revision: value.provider_revision };
}

export class BoundRequestError extends Error {}

function send(url, header, suffix, body) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = +url.port;
  const ssl = url.protocol === 'https:';
  const agent = ssl ? new HttpsAgent() : new HttpAgent();
  // Predictable direct connection to the selected literal peer. Avoid global
  // and environment proxy agents and never follow a redirect to another peer.
  agent.createConnection = () => ssl
    ? tlsConnect({ host, port, rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(host, cert) })
    : tcpConnect({ host, port });
  const wire = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      agent.destroy();
      fn(value);
    };
    const fail = (status, code) => finish(reject, new BoundRequestError(
      'Bound request stopped' + (status ? ' (HTTP ' + status + ')' : '') +
      (conflictCodes.has(code) ? ' ' + code : '') + '; do not rediscover or retry the write.'));
    const request = (ssl ? httpsRequest : httpRequest)(new URL(path + suffix,url), {
      agent, method: wire === undefined ? 'GET' : 'POST',
      headers: { ...header, ...(wire === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(wire) }) },
    }, res => {
      let size = 0;
      const chunks = [];
      res.on('aborted', () => fail());
      res.on('error', () => fail());
      res.on('data', part => {
        size += part.length;
        if (size > 65_536) fail();
        else if (!done) chunks.push(part);
      });
      res.on('end', () => {
        if (done) return;
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (res.statusCode !== 200 || !value) fail(res.statusCode,value?.error?.code);
        else finish(resolve,value);
      });
    });
    timer = setTimeout(() => { request.destroy(); fail(); },15_000);
    request.on('error', () => fail());
    request.end(wire);
  });
}

export function createBoundClient({origin, deviceId, deviceBearer}) {
  const url = loopback(origin);
  if (typeof deviceId !== 'string' || !/^bamboo_[a-f0-9]{12}$/.test(deviceId) ||
      typeof deviceBearer !== 'string' || !/^bd1_[a-f0-9]{32}$/.test(deviceBearer)) {
    throw new Error('An explicitly paired Bamboo device is required.');
  }
  const headers = { Authorization: 'Bearer ' + deviceBearer, 'X-Device-Id': deviceId };
  const mutate = async (suffix, pinnedCapability, body) => {
    const pin = capability(pinnedCapability);
    const outcome = await send(url, { ...headers,'Bamboo-Magpie-Host-Incarnation':pin.host_incarnation },
      suffix, { ...body,expected_revision:pin.provider_revision });
    if (!revision(outcome.revision) || !ownedId.test(outcome.provider_instance_id) || !chatStates.has(outcome.chat_binding)) {
      throw new Error('Unexpected write receipt. Stop without retrying.');
    }
    return { revision:outcome.revision,provider_instance_id:outcome.provider_instance_id,chat_binding:outcome.chat_binding,
      ...(suffix === '/disconnect' ? { provider_retained:outcome.provider_retained === true,
        credential_action:outcome.credential_action === 'unchanged' ? 'unchanged' : 'unknown',
        may_still_route:outcome.may_still_route !== false } : {}) };
  };
  return Object.freeze({
    discover: async () => capability(await send(url,headers,'')),
    connect: (pin, { gatewayOrigin,protocol,model,routing,maxOutputTokens,gatewayKey,useForChat=false }) => {
      const gateway = loopback(gatewayOrigin);
      if (!protocolSet.has(protocol) || typeof model !== 'string' || model.length > 512 ||
          !model.split('/').every(x => /^(?!\.{1,2}$)[A-Za-z0-9_.:+@-]+$/.test(x)) ||
          !['reported_native','allow_gateway_translation'].includes(routing) || typeof useForChat !== 'boolean') {
        throw new Error('Invalid explicit Magpie selection.');
      }
      if (protocol === 'anthropic' ? !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 4294967295 : maxOutputTokens !== undefined) {
        throw new Error('Only Anthropic requires a positive explicit output cap.');
      }
      if (gatewayKey !== undefined && (typeof gatewayKey !== 'string' || gatewayKey.length > 4096 || !/^\S+$/.test(gatewayKey))) {
        throw new Error('Invalid Magpie inference credential.');
      }
      return mutate('/connect',pin,{gateway_origin:gateway.origin,protocol,model,routing,use_for_chat:useForChat,
          ...(maxOutputTokens === undefined ? {} : {max_output_tokens:maxOutputTokens}),
          ...(gatewayKey === undefined ? {} : {gateway_key:gatewayKey}),
      });
    },
    disconnect: (pin, providerInstanceId) => {
      if (!ownedId.test(providerInstanceId)) throw new Error('Expected a Magpie setup provider ID.');
      return mutate('/disconnect',pin,{provider_instance_id:providerInstanceId});
    },
  });
}
