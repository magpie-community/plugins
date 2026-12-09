import { MagpieHost } from '../src/host/magpie.mjs';
import { browserPath } from '../src/render/capture.mjs';
import { dataDirectory, credentialStore } from '../src/runtime/paths.mjs';
import { gatewayAccess } from '../src/runtime/gateway-key.mjs';

export async function inspectHost({host = new MagpieHost({key:gatewayAccess(credentialStore(dataDirectory())).key}), now = Date.now}={}) {
  const report={observedAt:new Date(now()).toISOString(),readOnly:true,capabilities:{},accountCount:null};
  try {
    const accounts=await host.listAccounts();
    report.accountCount=accounts.length;
    report.capabilities.listAccounts={status:'available',accountsWithModels:accounts.filter(account=>account.models.length).length};
    const snapshot=await host.quotaSnapshot(accounts);
    report.capabilities.quota={status:'limited',accountsWithBothWindows:[...snapshot.values()].filter(({quota})=>[quota.five,quota.week].every(window=>window.state!=='unknown')).length};
    if(accounts.length && report.capabilities.quota.accountsWithBothWindows===accounts.length) report.capabilities.quota.status='available';
  } catch {
    report.capabilities.listAccounts??={status:'unavailable',reason:'read_failed'};
    report.capabilities.quota={status:'unavailable',reason:'read_failed'};
  }
  report.capabilities.probe={status:'unverified',reason:'readonly_inspection',maxGatewayRequests:2,requestsSent:0,requiresReplyHeader:'x-codex-turn-state'};
  report.capabilities.event5xx={status:'limited',reason:'upstream_attribution_and_self_exclusion_unverified'};
  report.capabilities.oauth401={status:'limited',reason:'credential_epoch_not_exposed'};
  report.capabilities.routing={status:'unverified',reason:'readonly_inspection',writes:0};
  report.capabilities.html={status:browserPath()?'detected':'unavailable',reason:'browser_discovery'};
  return report;
}

if(import.meta.main){
  if(process.argv[2]!=='--readonly') throw Error('使用 --readonly 检查宿主能力');
  console.log(JSON.stringify(await inspectHost(),null,2));
}
