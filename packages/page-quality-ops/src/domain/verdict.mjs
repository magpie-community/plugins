export function admitsProbe(adapter) {
  if(adapter?.maxGatewayRequests===2 && adapter.accountBoundVerdict===true)return true;
  return Number.isInteger(adapter?.maxWire) && adapter.maxWire >= 0 && adapter.maxWire <= 2
    && adapter.coversHostRetries === true && adapter.accountBoundVerdict === true;
}

export function decideRound(before, items, outcomes, {direct = true} = {}) {
  if (!items.length || items.length !== outcomes.length || new Set(items).size !== items.length
    || !items.every(item => ['probe','candy'].includes(item))) throw Error('invalid_round');
  const evidence = items.map((item, index) => ({item, outcome:outcomes[index]}));
  const has = value => outcomes.includes(value);
  const failed = direct && has('fail');
  const limited = has('limit');
  const probe = evidence.find(sample => sample.item === 'probe');
  const unresolvedProbe = direct && probe && !['pass','fail','limit','not_sent','gate_closed'].includes(probe.outcome);
  const holdsToAdd = [];
  const holdsToRelease = [];
  let category = 'unknown';
  let afterQuality = before;
  if (failed) {
    category = 'fail';
    afterQuality = 'degraded';
    holdsToAdd.push('quality');
  } else if (limited) {
    category = 'limit';
  } else if (unresolvedProbe) {
    afterQuality = 'pending';
  } else if (direct && outcomes.every(value => value === 'pass')) {
    category = 'pass';
    afterQuality = 'healthy';
    holdsToRelease.push('quality','baseline');
  } else if (outcomes.every(value => ['model_unavailable','not_sent','gate_closed'].includes(value))) {
    category = 'skip';
  }
  if (unresolvedProbe && !failed) holdsToAdd.push('baseline');
  if (limited) holdsToAdd.push('limit');
  return {category, afterQuality, holdsToAdd, holdsToRelease, evidence};
}
