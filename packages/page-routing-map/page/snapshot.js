const SNAPSHOT_MAX_AGE = 24 * 60 * 60 * 1000;

function ianaZone(value) {
  if (typeof value !== 'string' || !value.trim() || /^[+-]/.test(value.trim())) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value.trim() }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const textList = value => Array.isArray(value) && value.every(isText);

const recordOf = (value, validate) => isRecord(value) && Object.values(value).every(validate);
const listOf = (value, validate) => Array.isArray(value) && value.every(validate);
const optionalList = (value, validate) => value == null || listOf(value, validate);
const optionalStrings = (...values) => values.every(value => value == null || textList(value));

function keyDetail(detail) {
  return isRecord(detail) && optionalStrings(detail.models, detail.accounts, detail.mcp) &&
    (detail.issuer == null || isRecord(detail.issuer) &&
      optionalStrings(detail.issuer.models, detail.issuer.accounts, detail.issuer.mcp)) &&
    (detail.aliases == null || recordOf(detail.aliases, isText)) &&
    optionalList(detail.budgets, row => isRecord(row) && isRecord(row.limit) && isRecord(row.used) &&
      optionalStrings(row.limit.models));
}

function groupDetail(detail) {
  return isRecord(detail) && optionalStrings(detail.patterns) &&
    optionalList(detail.members, isRecord) &&
    optionalList(detail.nextPauses, isRecord);
}

function providerDetail(detail) {
  return isRecord(detail) && optionalList(detail.accounts, isRecord) &&
    optionalList(detail.quota, quota => isRecord(quota) &&
      optionalList(quota.windows, isRecord) && optionalList(quota.balanceParts, isRecord));
}

function modelDetail(detail) {
  return isRecord(detail) && optionalStrings(detail.inputs, detail.efforts, detail.kept) &&
    (detail.price == null || isRecord(detail.price)) && (detail.list == null || isRecord(detail.list));
}

function usageBucket(bucket) {
  return isRecord(bucket) && ['keys', 'groups', 'models'].every(kind => bucket[kind] == null ||
    recordOf(bucket[kind], row => isRecord(row) &&
      [row.calls, row.tokens].every(value => Number.isFinite(value) && value >= 0)));
}

function providerAllowance(allowance) {
  return isRecord(allowance) && textList(allowance.balances) &&
    listOf(allowance.accounts, windows => listOf(windows, window =>
      isRecord(window) && isText(window.name) && Number.isFinite(window.used)));
}

function graphSnapshot(snapshot) {
  if (!isRecord(snapshot) || !isRecord(snapshot.models) || !isRecord(snapshot.providers) ||
      !isRecord(snapshot.details) || !recordOf(snapshot.keyDetails, isRecord) ||
      !recordOf(snapshot.details.key, keyDetail) ||
      !recordOf(snapshot.details.group, groupDetail) ||
      !recordOf(snapshot.details.provider, providerDetail) ||
      !recordOf(snapshot.details.model, modelDetail) ||
      !recordOf(snapshot.usage, usageBucket) ||
      (snapshot.providerStatus != null && !recordOf(snapshot.providerStatus, status => isRecord(status) &&
        ['valid', 'paused', 'invalid', 'quota', 'unknown'].includes(status.state) && isText(status.label))) ||
      (snapshot.providerBilling != null && !recordOf(snapshot.providerBilling, isText)) ||
      (snapshot.providerAllowances != null && !recordOf(snapshot.providerAllowances, providerAllowance)) ||
      !Array.isArray(snapshot.keys) || !Array.isArray(snapshot.groups) ||
      !snapshot.keys.every(key => isRecord(key) &&
        ['names', 'refs', 'groups', 'models', 'providers', 'accounts'].every(field => textList(key[field])) &&
        key.names.length === key.refs.length) ||
      !snapshot.groups.every(group => isRecord(group) && isText(group.id) && isText(group.name) &&
        Array.isArray(group.members) && group.members.every(member => isRecord(member) && isText(member.model)) &&
        Array.isArray(group.rules) && group.rules.every(rule => isRecord(rule) && isText(rule.action)) &&
        textList(group.levels)) ||
      !Object.values(snapshot.models).every(model => isRecord(model) && isText(model.provider) && textList(model.efforts)) ||
      !Object.values(snapshot.providers).every(isText)) {
    throw new Error('invalidSnapshot');
  }
  const nodeRefs = [...snapshot.keys.flatMap(key => key.refs),
    ...snapshot.groups.map(group => group.id), ...Object.keys(snapshot.models)];
  if (new Set(nodeRefs).size !== nodeRefs.length) throw new Error('invalidSnapshot');
  return snapshot;
}

function readSnapshotEnvelope(envelope) {
  if (!isRecord(envelope) || envelope.schemaVersion !== 1 ||
      !isRecord(envelope.source) || !['demo', 'magpie'].includes(envelope.source.kind) ||
      envelope.capabilities?.topology?.status !== envelope.status) {
    throw new Error('invalidSnapshot');
  }
  if (envelope.status === 'unconfigured' && envelope.snapshot === null) return null;
  if (['unauthorized', 'unavailable'].includes(envelope.status) && envelope.snapshot === null) {
    throw new Error(envelope.status);
  }
  if (!['ok', 'empty'].includes(envelope.status)) throw new Error('invalidSnapshot');
  const snapshot = graphSnapshot(envelope.snapshot);
  if (!isText(envelope.source.collectedAt) || !Number.isFinite(Date.parse(envelope.source.collectedAt)) ||
      Date.parse(envelope.source.collectedAt) !== Date.parse(snapshot.captured)) {
    throw new Error('invalidSnapshot');
  }
  return {
    kind: envelope.source.kind,
    captured: envelope.source.collectedAt,
    bucketZone: ianaZone(envelope.source.timezone) ? envelope.source.timezone : null,
    snapshot,
  };
}

function hasTopology(snapshot) {
  return snapshot.keys.some(key => key.names.length) || snapshot.groups.length > 0 ||
    Object.keys(snapshot.providers).length > 0 || Object.keys(snapshot.models).length > 0;
}

if (typeof module === 'object' && module.exports) {
  module.exports = readSnapshotEnvelope;
}
