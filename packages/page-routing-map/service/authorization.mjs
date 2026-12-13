import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const hex = /^[0-9a-f]{64}$/;

export function snapshotAccess(key) {
  const challenges = new Map();
  const configured = typeof key === 'string' && hex.test(key) &&
    ![process.env.MAGPIE_WEB_KEY, process.env.MAGPIE_ROUTING_MAP_ADMIN_KEY].includes(key);

  function issue() {
    if (!configured) return null;
    if (challenges.size >= 256) challenges.delete(challenges.keys().next().value);
    const nonce = randomBytes(32).toString('hex');
    challenges.set(nonce, performance.now() + 30_000);
    return nonce;
  }

  function accept(method, path, proof) {
    if (!configured || !proof || proof.length !== 129) return false;
    const [nonce, signature] = proof.split('.');
    const deadline = challenges.get(nonce);
    if (!deadline || deadline <= performance.now() || !hex.test(signature)) return false;
    const expected = createHmac('sha256', key).update([method, path, nonce].join('\n')).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return false;
    challenges.delete(nonce);
    return true;
  }

  return { issue, accept };
}
