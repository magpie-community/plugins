import {randomUUID} from 'node:crypto';

const prefix='d37ec701-9ac0-';
const agent='Magpie-Quality-Ops-Check';

export function detectionHeaders(){
  const session=prefix+randomUUID().slice(prefix.length);
  return {session_id:session,'x-magpie-session':session,'user-agent':agent};
}

export function isDetectionRoute(route){
  return route.session.startsWith(prefix) || route.agent===agent;
}
