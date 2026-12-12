const sharedSlot = 'shared-gateway';

export function parseGatewayKey(input) {
  const secret = typeof input === 'string' ? input.trim() : '';
  if (!/^[\x21-\x7e]{1,4096}$/.test(secret)) throw Error('invalid_gateway_key');
  return secret;
}

export function gatewayAccess(store) {
  async function readGateway() {
    try { return await store.get(sharedSlot) || await store.get('gateway') || ''; }
    catch { throw Error('credential_store_unavailable'); }
  }
  return {
    async key(role) {
      return await store.get(sharedSlot) || await store.get(role);
    },
    async status() {
      const length=(await readGateway()).length;
      return {configured:length>0,length};
    },
    reveal:readGateway,
    async save(input) {
      const secret = parseGatewayKey(input);
      try { await store.set(sharedSlot, secret); }
      catch { throw Error('credential_store_unavailable'); }
      return {configured:true};
    },
  };
}
