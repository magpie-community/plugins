import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createBoundClient } from './bound-client.mjs';
const deviceId = 'bamboo_' + 'a'.repeat(12);
const deviceBearer = 'bd1_' + 'b'.repeat(32);
const instance = 'integration-magpie-' + 'c'.repeat(32);
async function server(t, fn) {
  const socket = http.createServer(fn);
  await new Promise(resolve => socket.listen(0,'127.0.0.1',resolve));
  t.after(() => socket.close());
  return 'http://127.0.0.1:' + socket.address().port;
}
function response(res,code,value) {
  res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(value));
}
test('bound client uses one recorded discovery and never retries on a replacement Host', async t => {
  const old = randomUUID();
  let current = old;
  const requests = [];
  const origin = await server(t,async (req,res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + deviceBearer);
    assert.equal(req.headers['x-device-id'], deviceId);
    assert.equal(req.headers.cookie, undefined);
    let data=''; for await (const chunk of req) data+=chunk;
    const payload = data ? JSON.parse(data) : undefined;
    requests.push({method:req.method,nonce:req.headers['bamboo-magpie-host-incarnation'],payload});
    if (req.method==='GET') return response(res,200,{version:1,host_incarnation:current,provider_revision:7});
    if (req.headers['bamboo-magpie-host-incarnation']!==current) {
      return response(res,409,{error:{code:'magpie_host_changed',message:'synthetic-gateway-key'}});
    }
    response(res,200,{revision:8,provider_instance_id:instance,chat_binding:'bound'});
  });
  const client=createBoundClient({origin,deviceId,deviceBearer});
  const capability=await client.discover();
  const receipt=await client.connect(capability,{gatewayOrigin:'http://127.0.0.1:3425',
    protocol:'chat',model:'gateway/alias',routing:'reported_native',gatewayKey:'synthetic-gateway-key'});
  assert.equal(receipt.provider_instance_id,instance);
  assert.equal(requests[1].payload.gateway_key,'synthetic-gateway-key');
  assert.equal(requests[1].payload.deviceBearer,undefined);
  assert.equal(JSON.stringify(receipt).includes('synthetic-gateway-key'),false);
  current=randomUUID();
  await assert.rejects(client.disconnect(capability,instance),e=>/magpie_host_changed/.test(e.message)&&!e.message.includes('synthetic-gateway-key'));
  assert.equal(requests.length,3);
  assert.equal(requests[2].nonce,old);
  assert.equal(requests[2].payload.expected_revision,7);
});
test('redirect target is never contacted and unavailable discovery never downgrades', async t => {
  let contacted=0;
  const target=await server(t,(_,res)=>{contacted++;response(res,200,{});});
  const origin=await server(t,(_,res)=>res.writeHead(307,{Location:target+'/other'}).end());
  const client=createBoundClient({origin,deviceId,deviceBearer});
  await assert.rejects(client.discover(),/HTTP 307/);
  assert.equal(contacted,0);
});
