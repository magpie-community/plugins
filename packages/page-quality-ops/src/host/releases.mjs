import { readFileSync } from 'node:fs';

const manifest=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));
const identifier=/^[A-Za-z0-9][\w.-]{0,99}$/;
export function projectSlug(value) {
  if(typeof value!=='string')return null;
  const parts=value.trim().replace(/^https:\/\/github\.com\//,'').replace(/\/$/,'').replace(/\.git$/,'').split('/');
  return parts.length===2 && parts.every(part=>identifier.test(part)) ? parts.join('/'):null;
}

function parseVersion(input){
  const match=/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(input);
  return match && {core:match.slice(1,4).map(Number),pre:match[4]?.split('.')};
}
function newer(latest,current){
  for(let index=0;index<3;index++)if(latest.core[index]!==current.core[index])return latest.core[index]>current.core[index];
  if(!latest.pre || !current.pre)return !latest.pre && !!current.pre;
  for(let index=0;index<Math.max(latest.pre.length,current.pre.length);index++){
    const left=latest.pre[index],right=current.pre[index];
    if(left===right)continue;
    if(left===undefined || right===undefined)return right===undefined;
    const leftNumber=/^\d+$/.test(left),rightNumber=/^\d+$/.test(right);
    if(leftNumber && rightNumber)return Number(left)>Number(right);
    if(leftNumber!==rightNumber)return rightNumber;
    return left>right;
  }
  return false;
}

export async function checkUpdate(repository, fetcher=fetch) {
  const slug=projectSlug(repository);
  if(!slug)throw Error('invalid_repository');
  const response=await fetcher(`https://api.github.com/repos/${slug}/releases/latest`,{redirect:'error',headers:{accept:'application/vnd.github+json','user-agent':'magpie-quality-ops'},signal:AbortSignal.timeout(8000)});
  if(response.status===404)return {status:'no_release',installed:manifest.version};
  if(!response.ok)throw Error('release_unavailable');
  const {tag_name:tag}=await response.json();
  const latest=parseVersion(tag);
  if(!latest)throw Error('invalid_release_version');
  return {status:newer(latest,parseVersion(manifest.version))?'update_available':'up_to_date',installed:manifest.version,latest:tag,
    releaseUrl:`https://github.com/${slug}/releases/tag/${encodeURIComponent(tag)}`};
}
