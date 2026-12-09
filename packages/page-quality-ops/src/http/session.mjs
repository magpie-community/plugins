import { randomBytes } from 'node:crypto';

export function sessions(now,pairWithGateway) {
  const tokens=new Map();
  let inProgress=false, attempts=0, windowStart=0;
  return {
    issue(){
      const time=now();
      for(const [key,end] of tokens)if(end<=time)tokens.delete(key);
      const token=randomBytes(32).toString('hex'),expiresAt=time+8*3600000;
      tokens.set(token,expiresAt);return {token,expiresAt};
    },
    has(token) {
      const expires=tokens.get(token);
      if(expires>now()) return true;
      tokens.delete(token);return false;
    },
    async pair(gatewayKey) {
      const time=now();
      if(time-windowStart>=60000){attempts=0;windowStart=time;}
      if(inProgress || ++attempts>10) throw Error('pair_limited');
      inProgress=true;
      try {
        await pairWithGateway(gatewayKey);
        return this.issue();
      } finally {inProgress=false;}
    },
  };
}
