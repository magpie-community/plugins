import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { openStore } from '../db/open.mjs';
import { syncProviderRules } from '../db/catalog.mjs';
import { Engine } from '../runtime/engine.mjs';
import { credentialStore,dataDirectory } from '../runtime/paths.mjs';
import { gatewayAccess, parseGatewayKey } from '../runtime/gateway-key.mjs';
import { MagpieHost } from '../host/magpie.mjs';
import { sessions } from './session.mjs';
import { makeRenderer } from '../render/capture.mjs';

export function openApplication({directory=dataDirectory(),host,store,now=Date.now,render=makeRenderer()}={}) {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const guard=new Database(join(directory,'worker.lock.sqlite'),{create:true});
  let db;
  try {
    guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    db=openStore(join(directory,'quality.sqlite'));
    store??=credentialStore(directory);
    const credentials=gatewayAccess(store);
    host??=new MagpieHost({key:credentials.key});
    const engine=new Engine(db,host,{now,render,syncProviderPool:syncProviderRules});
    engine.start();
    const pageSessions=sessions(now,async input=>{
      const secret=parseGatewayKey(input);
      await host.verifyManagementKey(secret);
      await credentials.save(secret);
    });
    return {db,host,engine,now,credentials,sessions:pageSessions,async close(){
      await engine.stop(); db.close();guard.close();
    }};
  } catch(error) {db?.close();guard.close();throw error;}
}
