const byId = id => document.getElementById(id);
const board = byId('board');
const groupList = byId('groups');
const lines = byId('lines');
const lineLabels = byId('line-labels');
const defaultSource = typeof routingMapDemo === 'undefined' ? null : {
  kind: 'demo',
  snapshot: routingMapDemo,
  captured: routingMapDemo.captured,
  bucketZone: ianaZone(routingMapDemo.usageZone),
};
const demoKeys = new Map([['key/editor-demo', 'demoEditor'], ['key/review-demo', 'demoReviewer']]);
const demoGroups = new Map([
  ['group/writing', ['demoWriting', 'demoWritingNote']],
  ['group/review', ['demoReview']],
]);
const view = {
  locale: supportedLocale(navigator.language),
  source: null,
  saved: false,
  fileFeedback: null,
  liveFeedback: null,
  zoneOverride: null,
  invalidZone: false,
  range: null,
  rangeFeedback: null,
};
const sandboxedPlugin = Boolean(window.magpie) && window !== window.parent;
let t, dateFormat, clockFormat, dateStamp, fullTimeFormat, countFormat, contextFormat, axisFormat;
let data, keys, direct, groupRows, usedModels;
let routingLabels, affinityLabels, billingLabels, keyStates;
const groups = new Map();
const models = new Map();
const nodes = new Map();
const providerCards = new Map();
const edges = [];
const periods = [...document.querySelectorAll('[data-period]')];
const metrics = [...document.querySelectorAll('[data-metric]')];
const axes = [...document.querySelectorAll('[data-axis]')];
const keySort = document.querySelector('#key-sort');
const rangeToggle = byId('custom-range');
const rangeDialog = byId('range-dialog');
const rangeControls = byId('range-controls');
const applyRange = byId('apply-range');
const rangeLabel = byId('range-label');
const rangeStart = byId('range-start');
const rangeEnd = byId('range-end');
const rangeError = byId('range-error');
const rangePrevious = byId('range-previous');
const rangeNext = byId('range-next');
const DAY_MS = 86_400_000;
let fetchRange;
let rangeRequest = 0;
let period = '7d';
let metric = 'tokens';
let focus = null;
let blockedColumns = new Set();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function component(id) {
  return document.getElementById(id).content.firstElementChild.cloneNode(true);
}

function chip(text, style) {
  const badge = component('routing-tag');
  if (style) badge.classList.add(style);
  badge.textContent = text;
  return badge;
}

function contextLabel(count) {
  if (!count) return '';
  if (count < 1_000_000) return `${contextFormat.format(count / 1024)}K`;
  const unit = count % 1_000_000 === 0 ? 1_000_000 : 1024 ** 2;
  return `${contextFormat.format(count / unit)}M`;
}

function groupMode(group) {
  return routingLabels[group.routing] || group.routing || '';
}

function modelBadges(record) {
  const tags = [];
  if (!record.published) tags.push([t('notListed'), 'absent', 'model.not_listed']);
  if (record.context) tags.push([contextLabel(record.context), '', 'model.context']);
  const billing = {
    subscription: [t('subscriptionFree'), '', 'model.subscription_free'],
    zero: [t('zeroPrice'), '', 'model.zero_price'],
    routing: [t('routingFree'), '', 'model.routing_free_hint'],
  };
  if (billing[record.billingSignal]) tags.push(billing[record.billingSignal]);
  if (record.images) tags.push([t('vision'), '', 'model.vision']);
  return tags;
}

function matches(text, ...fields) {
  return text.trim().toLowerCase().split(/\s+/)
    .every(word => fields.some(field => String(field || '').toLowerCase().includes(word)));
}

function activeKey(key) {
  return !key.state || key.state === 'active';
}

function groupBadges(group) {
  const billingKinds = new Set(group.members.map(member => models.get(member.model)?.billing).filter(kind => billingLabels[kind]));
  const billing = billingKinds.size > 1 ? 'mixed' : billingKinds.values().next().value;
  return [
    [groupMode(group), 'group', `routing.${group.routing}`],
    [group.ruleCount > 0 && t('ruleCount', group.ruleCount), '', 'group.rule_count'],
    [t(group.disabled ? 'disabled' : 'enabled'), group.disabled ? 'inactive' : '', group.disabled ? 'group.disabled' : 'group.enabled'],
    [affinityLabels[group.affinity],
      '', `affinity.${group.affinity}`],
    [group.id === data.vision && t('systemVision'), '', 'group.system_vision'],
    [billingLabels[billing], billing, 'group.member_billing'],
    [group.firstToken > 0 && t('firstContent', group.firstToken), '', 'group.first_content'],
    [group.levels?.length && t('effort', group.levels.join(' / ')), '', 'group.offered_efforts'],
  ].filter(([value]) => value);
}

function keyBadges(key) {
  const states = { active: 'key.active', disabled: 'key.disabled', expired: 'key.expired', 'issuer-disabled': 'key.issuer_unavailable' };
  const relationships = [t('relationships', key.groups.length, key.models.length), '', 'key.relationships'];
  return [
    activeKey(key) ? [t('keyActive'), '', states.active] : [keyStates[key.state], 'inactive', states[key.state]],
    relationships,
    [key.noWhitelist && t('noWhitelist'), '', 'key.no_model_list'],
    [key.maxConcurrency ? t('maxConcurrency', key.maxConcurrency) : t('noConcurrency'),
      '', key.maxConcurrency ? 'key.max_concurrency' : 'key.no_concurrency_cap'],
    [key.mcpDisabled && t('noMcp'), '', 'key.no_mcp'],
    ...key.accounts.map(account => [account, 'tier', account.startsWith('仅放行') ? 'key.account_allow' :
      account.startsWith('排除') ? 'key.account_exclude' : 'key.account_group']),
  ].filter(([value]) => value);
}

function nodeFor(parent, kind, ref, title, badges, note, summaryTags = badges, extraClass = '') {
  const button = component('routing-node');
  button.classList.add(kind);
  if (extraClass) button.classList.add(extraClass);
  button.dataset.ref = ref;
  const label = element(kind === 'group' ? 'code' : 'span', 'label', kind === 'group' ? ref.split('/').slice(1).join('/') : title);
  const summary = element('span', 'tags');
  summary.append(...summaryTags.slice(0, 2).map(([text, style]) => chip(text, style)));
  button.append(label, summary);
  button.title = kind === 'key' || title === ref ? title : `${title} · ${ref}`;
  const node = { ref, kind, button, title, badges, note };
  node.tooltip = button.title;
  const fill = element('span', 'usage-fill');
  fill.setAttribute('aria-hidden', 'true');
  button.prepend(fill);
  button.addEventListener('click', () => selectNode(node));
  nodes.set(ref, node);
  parent.append(button);
  return node;
}

function resetLabel(reset) {
  if (!reset) return '';
  const minutes = Math.ceil((Date.parse(reset) - Date.parse(data.captured)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes <= 0) return t('awaitingReset');
  if (minutes < 60) return t('resetMinutes', minutes);
  if (minutes < 1440) return t('resetHours', Math.floor(minutes / 60));
  return t('resetDays', Math.floor(minutes / 1440));
}

function quotaWindows(accounts) {
  const rows = element('div', 'quota-windows');
  for (const [index, windows] of accounts.entries()) {
    for (const { name, used, resetsAt } of windows) {
      const row = element('div', 'quota-window');
      const usage = t('quotaUsed', name, contextFormat.format(used));
      row.title = [usage, dateText(resetsAt) && t('quotaReset', dateText(resetsAt))].filter(Boolean).join(' · ');
      const label = [accounts.length > 1 && t('accountNumber', index + 1), `${name} ${contextFormat.format(used)}%`, resetLabel(resetsAt)]
        .filter(Boolean).join(' · ');
      const track = element('span', 'quota-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = element('span', '');
      fill.style.width = `${used}%`;
      track.append(fill);
      row.append(element('p', 'quota-caption', label), track);
      rows.append(row);
    }
  }
  return rows;
}

function quotaBadge(state, allowance) {
  const accounts = allowance.accounts.filter(windows => windows.some(window => window.used >= 100));
  if (!accounts.length) return state?.state === 'quota'
    ? [t(state.label.includes('余额') ? 'creditExhausted' : 'quota'), 'quota',
      state.label.includes('余额') ? 'provider.credit_exhausted' : 'provider.quota_exhausted'] : null;
  if (accounts.length < allowance.accounts.length) return [t('someQuota'), 'quota', 'provider.quota_exhausted'];
  const window = accounts[0].find(item => item.used >= 100);
  const label = accounts.length === 1 ? `${window.name} · ${t('quota')}` : t('quota');
  return [label, 'quota', 'provider.quota_exhausted'];
}

function providerBadges(state, billingKind, allowance, quota) {
  const label = billingLabels[billingKind] || t('billingUnknown');
  const badges = [[label, billingKind || 'tier', billingLabels[billingKind] ? `provider.${billingKind}` : 'provider.billing_unknown']];
  for (const balance of allowance.balances) badges.push([t('balance', balance), '', 'provider.balance']);
  const inactive = state?.state === 'invalid' || state?.state === 'paused';
  if (inactive) {
    const labels = {
      已停用: ['off', 'provider.off'],
      上游暂停: ['upstreamPaused', 'provider.paused'],
      未就绪: ['notReady', 'provider.not_ready'],
      凭据失效: ['authFailed', 'provider.auth_failed'],
      'Key 已过期': ['expired', 'provider.auth_failed'],
    };
    const [label, term] = labels[state.label] || [state.state];
    badges.push([t(label), state.state, term]);
  }
  if (quota) badges.push(quota);
  if (['plan', 'mixed'].includes(billingKind) && !allowance.accounts.length && !inactive && !quota) {
    badges.push([t('quotaUnknown'), '', 'provider.quota_unknown']);
  }
  return badges;
}

function makeModels() {
  const byProvider = new Map(Object.keys(data.providers).map(provider => [provider, []]));
  for (const ref of usedModels) {
    if (groups.has(ref)) continue;
    const model = Object.hasOwn(data.models, ref) ? data.models[ref] : { provider: ref.includes('/') ? ref.split('/')[0] : t('unknownProvider') };
    models.set(ref, model);
    if (!byProvider.has(model.provider)) byProvider.set(model.provider, []);
    byProvider.get(model.provider).push(ref);
  }
  const root = document.querySelector('#providers');
  const ordered = [...byProvider].sort(([a, aa], [b, bb]) => aa.length - bb.length || a.localeCompare(b));
  for (const [provider, refs] of ordered) {
    const card = component('routing-provider');
    card.dataset.provider = provider;
    const summary = card.querySelector('.provider-summary');
    const button = summary.querySelector('.provider-picker');
    const title = Object.hasOwn(data.providers, provider) ? data.providers[provider] : provider;
    const label = element('span', 'provider-name', title);
    const state = data.providerStatus?.[provider];
    button.dataset.ref = provider;
    const billingKind = data.providerBilling?.[provider];
    const allowance = data.providerAllowances?.[provider] || { accounts: [], balances: [] };
    const quota = quotaBadge(state, allowance);
    const badges = providerBadges(state, billingKind, allowance, quota);
    const reset = dateText(state?.until) && t('quotaReset', dateText(state.until));
    button.append(label, ...badges.map(([text, style]) => chip(text, style)));
    const list = card.querySelector('.nodes');
    if (billingKind !== 'payg' && allowance.accounts.length) card.insertBefore(quotaWindows(allowance.accounts), list);
    for (const ref of refs.sort()) {
      const model = models.get(ref);
      const tags = modelBadges(model);
      const detailTags = quota ? [quota, ...tags] : [...tags];
      if (model.efforts?.length) detailTags.push([t('effort', model.efforts.join(' / ')), '', 'model.efforts']);
      if (data.details.model?.[ref]?.retiredObservedAt) detailTags.push([t('retired'), 'inactive', 'model.retired_observed']);
      nodeFor(list, 'model', ref, model.name || ref, detailTags, '', tags, model.published ? '' : 'absent');
    }
    const item = { kind: 'provider', ref: provider, title, button, card, refs, status: state, reset, badges };
    button.addEventListener('click', () => selectNode(item));
    root.append(card);
    providerCards.set(provider, item);
  }
}

function makeLeftColumns() {
  for (const key of keys) {
    const tags = keyBadges(key);
    const node = nodeFor(document.querySelector('#keys'), 'key', key.ref, key.name, tags, '',
      activeKey(key) ? tags.slice(1, 2) : tags.slice(0, 2), activeKey(key) ? '' : 'inactive');
    node.extra = dateText(key.expires) && t('expiresAt', dateText(key.expires));
    node.key = key;
  }
  for (const group of groupRows) {
    const tags = groupBadges(group);
    const summary = [
      [group.disabled ? t('disabled') : groupMode(group), group.disabled ? 'inactive' : 'group'],
      [group.ruleCount > 0 && t('ruleCount', group.ruleCount)],
    ].filter(([text]) => text);
    const node = nodeFor(groupList, 'group', group.id, group.name, tags, group.note, summary,
      group.disabled ? 'inactive' : group.id === data.vision ? 'system' : '');
    node.disabled = group.disabled;
    node.rules = [
      ...(group.rules || []),
      ...group.members.filter(member => member.effort).map(member => ({
        action: `${member.model} · ${member.effort === 'none' ? t('noEffort') : t('fixedEffort', member.effort)}`,
      })),
    ];
  }
}

function addEdge(from, to, kind, options = {}) {
  const source = nodes.get(from), target = nodes.get(to);
  if (!source || !target || (source.kind === 'group' && target.kind !== 'model')) return;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('class', `wire ${kind}`);
  path.dataset.from = from;
  path.dataset.to = to;
  const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  label.setAttribute('class', `wire-label ${kind}`);
  label.setAttribute('visibility', 'hidden');
  edges.push({ source, target, kind, path, label, ...options });
  lines.append(path);
  lineLabels.append(label);
}

function connect() {
  for (const [index, key] of keys.entries()) {
    for (const ref of key.groups) addEdge(key.ref, ref, 'group', { key });
    for (const ref of key.models) addEdge(key.ref, ref, 'direct', { key, lane: index % 6 });
  }
  for (const group of data.groups) {
    const kind = group.id === data.vision ? 'system' : 'group';
    group.members.forEach((member, index) => addEdge(group.id, member.model, kind, {
      rank: group.routing === 'order' ? index + 1 : null,
    }));
  }
}

function permits(key, model) {
  const provider = models.get(model)?.provider;
  return !provider || !key.providers.length || key.providers.includes(provider);
}

function activeGroupLink(edge, selectedModels) {
  if (!focus) return false;
  const { source, target, key } = edge;
  if (focus.kind === 'key') {
    const caller = focus.key;
    return key ? key === caller && (target.kind !== 'model' || permits(key, target.ref)) :
      caller.groups.includes(source.ref) && permits(caller, target.ref);
  }
  if (focus.kind === 'group') return source === focus || target === focus;
  if (selectedModels.has(target.ref)) return !key || permits(key, target.ref);
  return Boolean(key && target.kind === 'group' && groups.get(target.ref).members.some(member =>
    selectedModels.has(member.model) && permits(key, member.model)));
}

function locateEdges() {
  const origin = board.getBoundingClientRect();
  const middle = groupList.getBoundingClientRect();
  const coordinates = new Map();
  function coordinate(node) {
    if (!coordinates.has(node)) coordinates.set(node, node.button.getBoundingClientRect());
    return coordinates.get(node);
  }
  for (const { source, target, kind, path, label, lane } of edges) {
    if (path.hasAttribute('hidden')) continue;
    const a = coordinate(source), b = coordinate(target);
    const x = a.right - origin.x, y = (a.top + a.bottom) / 2 - origin.y;
    const tx = b.left - origin.x - 2, ty = (b.top + b.bottom) / 2 - origin.y;
    if (kind === 'direct') {
      const left = x + 13 + lane * 4, right = middle.right - origin.x + 14 + lane * 4;
      const bottom = middle.bottom - origin.y + 11 + lane * 6;
      path.setAttribute('d', `M${x} ${y}H${left}V${bottom}H${right}V${ty}H${tx}`);
    } else {
      const bend = (tx - x) * .54;
      path.setAttribute('d', `M${x} ${y}C${x + bend} ${y} ${tx - bend} ${ty} ${tx} ${ty}`);
    }
    const atSource = focus?.kind === 'model';
    label.setAttribute('x', String(atSource ? x + 8 : tx - 7));
    label.setAttribute('y', String((atSource ? y : ty) - 4));
    label.setAttribute('text-anchor', atSource ? 'start' : 'end');
  }
}

function select(node) {
  focus = node;
  const highlighted = new Set(node ? [node] : []);
  const modelRefs = new Set(node?.kind === 'provider' ? node.refs
    : node?.kind === 'model' ? [node.ref] : []);
  const selectedModels = new Set([...modelRefs].filter(ref => !nodes.get(ref).button.hidden));
  const hiddenRelations = new Set();
  const selectionHidden = node?.kind === 'provider' ? node.card.hidden : Boolean(node?.button.hidden);
  for (const ref of selectedModels) highlighted.add(nodes.get(ref));
  for (const edge of edges) {
    const historical = edge.key && !activeKey(edge.key);
    const disabledGroup = edge.source.disabled ? edge.source : edge.target.disabled ? edge.target : null;
    const hiddenEndpoints = [edge.source, edge.target].filter(item => item.button.hidden);
    const visible = !hiddenEndpoints.length;
    if (hiddenEndpoints.length && activeGroupLink(edge, modelRefs)) {
      for (const item of hiddenEndpoints) if (item !== node) hiddenRelations.add(item);
    }
    edge.path.toggleAttribute('hidden', !visible);
    const active = visible && activeGroupLink(edge, selectedModels);
    const inactive = historical || disabledGroup || (active && node?.key && !activeKey(node.key));
    edge.path.classList.toggle('active', active);
    edge.path.classList.toggle('inactive', Boolean(inactive));
    edge.label.classList.toggle('inactive', Boolean(inactive));
    if (active) {
      highlighted.add(edge.source).add(edge.target);
      lines.append(edge.path);
    }
    const text = active && focus.kind !== 'key' && edge.rank ? String(edge.rank) : '';
    edge.label.textContent = text;
    edge.label.setAttribute('visibility', text ? 'visible' : 'hidden');
  }
  for (const item of nodes.values()) {
    item.button.classList.toggle('active', highlighted.has(item));
    item.button.classList.toggle('focused', node === item);
    item.button.setAttribute('aria-pressed', String(node === item));
  }
  for (const provider of providerCards.values()) {
    provider.button.setAttribute('aria-pressed', String(node === provider));
    provider.button.classList.toggle('active', node === provider || provider.refs.some(ref => highlighted.has(nodes.get(ref))));
  }
  const hidden = document.querySelector('#detail-filter');
  hidden.hidden = !selectionHidden && !hiddenRelations.size;
  const hiddenCounts = { key: 0, group: 0, model: 0 };
  for (const item of hiddenRelations) hiddenCounts[item.kind]++;
  const hiddenCountsLabel = [
    hiddenCounts.key && t('keyCount', hiddenCounts.key),
    hiddenCounts.group && t('groupCount', hiddenCounts.group),
    hiddenCounts.model && t('modelCount', hiddenCounts.model),
  ].filter(Boolean).join(view.locale === 'zh-CN' ? '、' : ', ');
  document.querySelector('#hidden-relation').textContent = selectionHidden
    ? t('selectionHidden')
    : hiddenCountsLabel && t('filtersHide', hiddenCountsLabel);
  document.querySelector('#show-related').textContent = t(selectionHidden ? 'showSelected' : 'showRelated');
  blockedColumns = new Set([...hiddenRelations].map(item => item.kind));
  if (selectionHidden) blockedColumns.add(node.kind === 'provider' ? 'model' : node.kind);
  document.querySelector('.details').hidden = !node;
  let badges = node?.badges || [];
  if (node?.kind === 'provider') {
    const related = [...highlighted];
    const groupCount = related.filter(item => item.kind === 'group').length;
    const keyCount = related.filter(item => item.kind === 'key' && activeKey(item.key)).length;
    badges = [
      ...node.badges,
      [t('relatedGroups', groupCount)],
      [t('activeKeys', keyCount)],
    ];
  }
  document.querySelector('#detail-title').textContent = node?.title || '';
  document.querySelector('#detail-id').textContent = node && node.kind !== 'key' && node.title !== node.ref ? node.ref : '';
  const note = document.querySelector('#detail-note');
  note.textContent = node?.note || '';
  note.hidden = !node?.note;
  document.querySelector('#detail-tags').replaceChildren(...badges.map(([text, style]) => chip(text, style)));
  const rules = document.querySelector('#detail-rules');
  rules.replaceChildren(...(node?.rules || []).map(rule => {
    const item = element('li', '');
    item.append(element('strong', '', rule.action));
    if (rule.conditions) item.append(element('span', 'muted', ' · ' + rule.conditions));
    return item;
  }));
  rules.hidden = !rules.childElementCount;
  document.querySelector('#detail-extra').textContent = node?.reset || node?.extra || '';
  updateUsageDetail(node);
  locateEdges();
  document.dispatchEvent(new CustomEvent('routing-map:selection', { detail: { node, badges } }));
}

function revealNode(node) {
  const details = document.querySelector('.details').getBoundingClientRect();
  const box = node.button.getBoundingClientRect();
  if (box.top < details.bottom || box.bottom > innerHeight) {
    node.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function selectNode(node) {
  select(node);
  revealNode(node);
}

function usageLabel(value) {
  return t(metric === 'calls' ? 'usageCalls' : 'usageTokens', countFormat.format(value));
}

function updateUsageDetail(node) {
  const detail = document.querySelector('#detail-usage');
  detail.textContent = node?.usageLabel || '';
  detail.hidden = !node?.usageLabel;
  document.dispatchEvent(new CustomEvent('routing-map:usage', { detail: node }));
}

function axisStep(maximum) {
  if (maximum <= 4) return 1;
  const size = 10 ** Math.floor(Math.log10(maximum / 4));
  return [1, 2, 2.5, 5, 10].find(step => step * size * 4 >= maximum) * size;
}

function visibleSource() {
  return view.range?.source || view.source;
}

function visibleUsage() {
  return data.usage[view.range?.period || period];
}

function showUsage() {
  const usage = visibleUsage();
  const tables = { key: usage?.keys, group: usage?.groups, model: usage?.models };
  const largest = { key: 0, group: 0, model: 0 };
  for (const node of nodes.values()) {
    largest[node.kind] = Math.max(largest[node.kind], tables[node.kind]?.[node.ref]?.[metric] || 0);
  }
  const scale = {};
  for (const axis of axes) {
    const kind = axis.dataset.axis;
    const hasData = Boolean(tables[kind]);
    const step = axisStep(largest[kind]);
    scale[kind] = 4 * step;
    axis.classList.toggle('unavailable', !hasData);
    const unavailable = t(kind === 'group' ? 'groupUsageUnavailable' : 'usageUnavailable');
    axis.setAttribute('aria-label', hasData ? t(metric === 'calls' ? 'callsTo' : 'tokensTo', countFormat.format(scale[kind])) : unavailable);
    axis.replaceChildren(...(hasData
      ? Array.from({ length: 5 }, (_, index) => {
        const tick = element('span', '', axisFormat.format(index * step));
        tick.style.setProperty('--tick-x', `${index * 25}%`);
        return tick;
      })
      : [element('span', '', unavailable)]));
  }
  for (const node of nodes.values()) {
    const table = tables[node.kind];
    const value = table?.[node.ref]?.[metric] || 0;
    node.button.style.setProperty('--usage-width', `${100 * value / scale[node.kind]}%`);
    node.usageLabel = table ? usageLabel(value) : t('usageUnavailable');
    node.button.title = node.tooltip + '\n' + node.usageLabel;
  }
  updateUsageDetail(focus);
  const status = document.querySelector('#usage-status');
  const message = view.rangeFeedback || (view.range ? 'usageRangeLive' : !usage && 'usagePeriodUnavailable');
  status.hidden = !message;
  status.textContent = message ? t(message) : '';
  renderRangeControls();
  for (const button of periods) {
    button.setAttribute('aria-pressed', String(!view.range && button.dataset.period === period));
  }
  for (const button of metrics) {
    button.setAttribute('aria-pressed', String(button.dataset.metric === metric));
  }
  keySort.options[0].text = t(metric === 'calls' ? 'mostCalls' : 'mostTokens');
  keySort.options[1].text = t(metric === 'calls' ? 'fewestCalls' : 'fewestTokens');
  sortKeys();
}

function sortKeys() {
  const sort = keySort.value;
  const values = visibleUsage()?.keys || {};
  const factor = sort === 'desc' ? -1 : 1;
  const order = [...keys].sort((a, b) => {
    const gap = sort === 'name' ? 0 : factor * ((values[a.ref]?.[metric] || 0) - (values[b.ref]?.[metric] || 0));
    return gap || a.name.localeCompare(b.name, 'en', { numeric: true });
  });
  document.querySelector('#keys').append(...order.map(key => nodes.get(key.ref).button));
  locateEdges();
}

function selectedStatuses(id) {
  return new Set([...document.querySelectorAll(`#${id} input[value]:checked`)].map(choice => choice.value));
}

function syncStatusMenu(menu) {
  const choices = [...menu.querySelectorAll('input[value]')];
  const checked = choices.filter(choice => choice.checked);
  const all = menu.querySelector('[data-all]');
  all.checked = checked.length === choices.length;
  all.indeterminate = checked.length > 0 && !all.checked;
  menu.querySelector('summary').textContent = all.checked ? t('allStates') : checked.length === 1
    ? checked[0].parentElement.textContent.trim() : t('stateCount', checked.length, choices.length);
}

function resetColumnFilters(column, reveal = false) {
  column.querySelector('.filters input[type="search"]').value = '';
  for (const select of column.querySelectorAll('.filters select, #group-state')) select.selectedIndex = 0;
  if (reveal && column.dataset.column === 'group') column.querySelector('#group-state').value = 'all';
  const menu = column.querySelector('.statuses');
  if (menu) {
    for (const choice of menu.querySelectorAll('input[value]')) choice.checked = reveal || choice.defaultChecked;
    menu.open = false;
    syncStatusMenu(menu);
  }
}

function applyFilters(nextFocus) {
  const value = id => document.getElementById(id).value;
  const keyQuery = value('key-search');
  const keyStates = selectedStatuses('key-status');
  const keyRoute = value('key-route');
  let visibleKeys = 0;
  for (const key of keys) {
    const stateMatches = keyStates.has(key.state || 'active');
    const routeMatches = keyRoute === 'all' || Boolean(keyRoute === 'group' ? key.groups.length : key.models.length);
    const shown = stateMatches && routeMatches && matches(keyQuery, key.name);
    nodes.get(key.ref).button.hidden = !shown;
    if (shown) visibleKeys++;
  }

  const providerQuery = value('provider-search');
  const providerStates = selectedStatuses('provider-filter');
  const modelCapability = value('model-capability');
  let visibleProviders = 0;
  for (const item of providerCards.values()) {
    const stateMatches = providerStates.has(item.status?.state || 'unknown');
    let visibleModels = 0;
    for (const ref of item.refs) {
      const model = models.get(ref);
      const capabilityMatches = modelCapability === 'all' || (modelCapability === 'direct' ? direct.has(ref) : model[modelCapability]);
      const shown = stateMatches && capabilityMatches && matches(providerQuery, item.title, item.ref, model.name, ref);
      nodes.get(ref).button.hidden = !shown;
      if (shown) visibleModels++;
    }
    const configuredProvider = !item.refs.length && stateMatches && modelCapability === 'all' &&
      matches(providerQuery, item.title, item.ref);
    item.card.hidden = !visibleModels && !configuredProvider;
    if (!item.card.hidden) visibleProviders++;
  }

  const groupQuery = value('group-search');
  const groupRouting = value('group-routing');
  const groupState = value('group-state');
  const groupNote = value('group-note');
  let visibleGroups = 0;
  for (const group of groupRows) {
    const item = nodes.get(group.id);
    const routeMatches = groupRouting === 'all' || groupRouting === group.routing;
    const noteMatches = groupNote === 'all' || Boolean(group.note) === (groupNote === 'yes');
    const stateMatches = groupState === 'all' || (groupState === 'disabled') === Boolean(group.disabled);
    const shown = stateMatches && routeMatches && noteMatches && matches(groupQuery, group.id, group.name, group.note);
    item.button.hidden = !shown;
    if (shown) visibleGroups++;
  }
  document.getElementById('no-keys').hidden = Boolean(visibleKeys);
  document.getElementById('no-groups').hidden = Boolean(visibleGroups);
  document.getElementById('no-providers').hidden = Boolean(visibleProviders);
  const count = (visible, total) => visible === total ? countFormat.format(total) :
    `${countFormat.format(visible)}/${countFormat.format(total)}`;
  byId('counts').textContent = [
    t('keyCount', count(visibleKeys, keys.length)),
    t('groupCount', count(visibleGroups, groups.size)),
    t('providerCount', count(visibleProviders, providerCards.size)),
  ].join(' · ');
  select(nextFocus);
}

function dateText(value) {
  if (typeof value !== 'string' || value.startsWith('0001-')) return '';
  const at = Date.parse(value);
  return Number.isFinite(at) ? dateFormat.format(at) : '';
}

function localize() {
  document.documentElement.lang = view.locale;
  document.title = `Magpie ${t('title')}`;
  for (const [dataAttribute, attribute] of [['text', null], ['aria', 'aria-label'], ['title', 'title'], ['placeholder', 'placeholder']]) {
    for (const item of document.querySelectorAll(`[data-${dataAttribute}]`)) {
      const text = t(item.dataset[dataAttribute]);
      if (attribute) item.setAttribute(attribute, text);
      else item.textContent = text;
    }
  }
  for (const menu of document.querySelectorAll('.statuses')) syncStatusMenu(menu);
}

function renderSnapshotStatus() {
  const { fileFeedback, liveFeedback, invalidZone } = view;
  const source = visibleSource();
  const now = Date.now();
  const temporary = Boolean(source && !source.saved);
  const hasGraph = Boolean(source && hasTopology(source.snapshot));
  const inProgress = liveFeedback?.tone === 'working' || fileFeedback?.tone === 'working';
  const messages = [];
  if (temporary) {
    messages.push(source === defaultSource ? 'demo' : source.kind === 'demo' ? 'importedDemo' : 'imported');
  }
  const stale = source && source.kind !== 'demo' && now - Date.parse(source.captured) > SNAPSHOT_MAX_AGE;
  if (stale) messages.push(source.saved ? 'stale' : 'staleFile');
  if (source && !hasGraph) messages.push('empty');
  if (fileFeedback) {
    messages.push(fileFeedback.message);
    if (fileFeedback.tone === 'error' && hasGraph) messages.push('previousSnapshot');
  }
  if (!source && !liveFeedback && !fileFeedback) messages.push('missing');
  const updateStatus = (id, text, tone) => {
    const status = byId(id);
    if (status.textContent !== text) status.textContent = text;
    status.dataset.tone = tone;
  };
  updateStatus('snapshot-status', messages.map(key => t(key)).join(' '), fileFeedback?.tone || (stale ? 'warning' : ''));
  const liveMessages = liveFeedback ? [liveFeedback.message] : [];
  if (liveFeedback?.retained && hasGraph) liveMessages.push('previousSnapshot');
  updateStatus('live-snapshot-status', liveMessages.map(key => t(key)).join(' '), liveFeedback?.tone || '');

  byId('collector-setup').hidden = !['collectorUnconfigured', 'collectorUnavailable', 'unauthorized']
    .includes(liveFeedback?.message);
  byId('snapshot-feedback').hidden = !messages.length && !liveFeedback;
  byId('empty-actions').hidden = hasGraph || temporary || inProgress || !defaultSource;
  const exit = byId('exit-local');
  exit.hidden = !temporary;
  exit.textContent = temporary ? t(view.saved ? 'returnLive' : 'exitPreview') : '';
  byId('clear-live-snapshot').parentElement.hidden = !source?.saved;

  const collected = byId('snapshot-collected');
  const time = byId('snapshot-time');
  time.hidden = !source;
  if (!source) time.open = false;
  collected.dateTime = source?.captured || '';
  const captured = Date.parse(source?.captured);
  const sameDay = source && dateStamp.format(captured) === dateStamp.format(now);
  collected.textContent = source ? (sameDay ? clockFormat : dateFormat).format(captured) : '';
  const zone = fullTimeFormat.resolvedOptions().timeZone;
  const reason = view.zoneOverride ? 'zoneOverride' : 'zoneSystem';
  const fullTime = source ? `${fullTimeFormat.format(captured)} · ${zone}` : '';
  const fullTimeText = byId('snapshot-collected-full');
  if (fullTimeText.textContent !== fullTime) fullTimeText.textContent = fullTime;
  time.querySelector('summary').title = fullTime;
  byId('display-zone').textContent = `${zone} · ${t(reason)}`;
  byId('bucket-zone').textContent = source?.bucketZone ? t('bucketZoneHint', source.bucketZone) : t('bucketZoneUnknown');
  const zoneError = byId('timezone-error');
  zoneError.hidden = !invalidZone;
  zoneError.textContent = invalidZone ? t('invalidZone') : '';
  byId('display-timezone').setAttribute('aria-invalid', String(invalidZone));
  byId('snapshot-graph').hidden = !hasGraph;
}

function renderSnapshot(resetFilters = false, changedUsageSource = false) {
  const selectionKind = resetFilters ? null : focus?.kind;
  let selectionRef = focus?.ref;
  const selectedKeyName = changedUsageSource && focus?.kind === 'key' &&
    keys.filter(key => key.name === focus.title).length === 1 ? focus.title : null;
  const activeElement = document.activeElement;
  const focusedRef = activeElement.dataset.ref;
  const restoreButton = activeElement.classList.contains('provider-picker') ? providerCards : nodes;
  const roleLabels = keysAndLabels => Object.fromEntries(keysAndLabels.map(key => [key, t(key)]));
  t = routingTranslator(view.locale);
  const timeZone = view.zoneOverride ?? undefined;
  dateFormat = new Intl.DateTimeFormat(view.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone });
  clockFormat = new Intl.DateTimeFormat(view.locale, { timeStyle: 'short', timeZone });
  dateStamp = new Intl.DateTimeFormat(view.locale, { dateStyle: 'short', timeZone });
  fullTimeFormat = new Intl.DateTimeFormat(view.locale, { dateStyle: 'medium', timeStyle: 'medium', timeZone });
  countFormat = new Intl.NumberFormat(view.locale);
  contextFormat = new Intl.NumberFormat(view.locale, { maximumFractionDigits: 1, useGrouping: false });
  axisFormat = new Intl.NumberFormat(view.locale, { notation: 'compact', maximumFractionDigits: 1 });
  routingLabels = roleLabels(['order', 'rotate', 'weight', 'fast', 'manual']);
  affinityLabels = { ...roleLabels(['turn', 'session']), off: t('noAffinity'), auto: t('autoAffinity'), strict: t('strictAffinity') };
  billingLabels = roleLabels(['plan', 'payg', 'mixed']);
  keyStates = { active: t('keyActive'), expired: t('expired'), disabled: t('disabled'), 'issuer-disabled': t('issuerDisabled') };
  localize();
  renderSnapshotStatus();

  const source = visibleSource();
  data = source?.snapshot;
  const routingOptions = byId('group-routing');
  const previousRouting = routingOptions.value;
  routingOptions.length = 1;
  focus = null;
  blockedColumns.clear();
  edges.length = 0;
  for (const map of [models, groups, nodes, providerCards]) map.clear();
  for (const slot of [byId('keys'), groupList, byId('providers'), lines, lineLabels]) slot.replaceChildren();
  if (!data || byId('snapshot-graph').hidden) {
    select(null);
    return;
  }
  keys = data.keys.flatMap(key => key.names.map((name, index) => {
    const ref = key.refs[index];
    const demoName = source === defaultSource && demoKeys.get(ref);
    const lifecycle = data.keyDetails[ref] || {};
    const { state, expires, maxConcurrency, mcpDisabled, allModels, noWhitelist } = lifecycle;
    return { ...key, name: demoName ? t(demoName) : name, ref, state, expires, maxConcurrency, mcpDisabled, allModels, noWhitelist };
  }));
  groupRows = data.groups.map(group => {
    const demoLabels = source === defaultSource && demoGroups.get(group.id);
    return demoLabels ? { ...group, name: t(demoLabels[0]), note: demoLabels[1] && t(demoLabels[1]) } : group;
  }).sort((a, b) => a.id.localeCompare(b.id, view.locale, { numeric: true }));
  for (const group of groupRows) groups.set(group.id, group);
  direct = new Set(keys.filter(activeKey).flatMap(key => key.models));
  usedModels = new Set([
    ...Object.keys(data.models),
    ...direct,
    ...keys.filter(key => !activeKey(key) && !key.allModels).flatMap(key => key.models),
    ...data.groups.flatMap(group => group.members.map(member => member.model)),
  ]);

  makeModels();
  makeLeftColumns();
  connect();
  for (const routing of new Set(data.groups.map(group => group.routing).filter(Boolean))) {
    routingOptions.add(new Option(routingLabels[routing] || routing, routing));
  }
  routingOptions.value = [...routingOptions.options].some(option => option.value === previousRouting) ? previousRouting : 'all';
  if (resetFilters) {
    for (const column of document.querySelectorAll('[data-column]')) resetColumnFilters(column);
    board.parentElement.scrollLeft = 0;
  }
  showUsage();
  if (changedUsageSource && selectionKind === 'key') {
    const matches = keys.filter(key => key.name === selectedKeyName);
    selectionRef = matches.length === 1 ? matches[0].ref : null;
  }
  const selection = selectionKind === 'provider' ? providerCards.get(selectionRef) : selectionKind && nodes.get(selectionRef);
  applyFilters(selection || null);
  if (!resetFilters && focusedRef) {
    (changedUsageSource && activeElement.classList.contains('key')
      ? selection?.button : restoreButton.get(focusedRef)?.button)?.focus({ preventScroll: true });
  }
}

new ResizeObserver(locateEdges).observe(board);
document.fonts.ready.then(locateEdges);
byId('clear').addEventListener('click', () => {
  const previous = focus;
  select(null);
  if (previous && !previous.button.hidden && !previous.card?.hidden) previous.button.focus({ preventScroll: true });
  else board.parentElement.focus({ preventScroll: true });
});
for (const button of document.querySelectorAll('[data-reset-filters]')) {
  button.addEventListener('click', () => {
    const column = button.closest('.column');
    resetColumnFilters(column);
    applyFilters(focus);
    column.querySelector('.filters input[type="search"]').focus({ preventScroll: true });
  });
}
document.querySelector('#show-related').addEventListener('click', () => {
  for (const column of document.querySelectorAll('[data-column]')) {
    if (blockedColumns.has(column.dataset.column)) resetColumnFilters(column, true);
  }
  applyFilters(focus);
  if (focus) {
    focus.button.focus({ preventScroll: true });
    revealNode(focus);
  }
});
for (const control of document.querySelectorAll('.filters :is(input[type="search"], select)')) {
  control.addEventListener(control.tagName === 'INPUT' ? 'input' : 'change', () => applyFilters(focus));
}
keySort.addEventListener('change', sortKeys);
document.querySelector('#group-state').addEventListener('change', () => applyFilters(focus));
for (const button of periods) button.addEventListener('click', () => {
  period = button.dataset.period;
  const hadRange = Boolean(view.range);
  resetRange();
  if (hadRange) renderSnapshot(false, true);
  else showUsage();
});
for (const button of metrics) button.addEventListener('click', () => {
  metric = button.dataset.metric;
  showUsage();
});
for (const menu of document.querySelectorAll('.statuses')) {
  const choices = [...menu.querySelectorAll('input[value]')];
  const all = menu.querySelector('[data-all]');
  menu.addEventListener('change', event => {
    if (event.target === all) for (const choice of choices) choice.checked = all.checked;
    syncStatusMenu(menu);
    applyFilters(focus);
  });
}

function usageToday() {
  const zone = visibleSource()?.bucketZone;
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(Date.now());
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function calendarDate(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

function renderRangeControls() {
  const range = view.range;
  const loading = view.rangeFeedback === 'loadingUsageRange';
  applyRange.disabled = loading;
  rangePrevious.hidden = rangeNext.hidden = !range;
  rangeToggle.setAttribute('aria-pressed', String(Boolean(range)));
  if (!range) {
    rangeToggle.removeAttribute('aria-label');
    rangeLabel.textContent = t('customRange');
    return;
  }
  const dates = new Intl.DateTimeFormat(view.locale, { dateStyle: 'medium', timeZone: 'UTC' })
    .formatRange(new Date(range.start), new Date(range.end));
  rangeLabel.textContent = dates;
  rangeToggle.setAttribute('aria-label', t('customRangeSelected', dates));
  const windowLength = Date.parse(range.end) - Date.parse(range.start) + DAY_MS;
  const canGoBack = Date.parse(range.start) - windowLength >= Date.parse('0001-01-01');
  rangePrevious.setAttribute('aria-disabled', String(loading || !canGoBack));
  rangeNext.setAttribute('aria-disabled', String(loading || range.end >= usageToday()));
}

async function loadRange(start, end) {
  const request = ++rangeRequest;
  const period = start + '..' + end;
  view.rangeFeedback = 'loadingUsageRange';
  showUsage();
  try {
    const source = await fetchRange(period);
    if (request !== rangeRequest) return;
    if (!hasTopology(source.snapshot) || !source.snapshot.usage[period]) throw new Error('usageRangeFailed');
    view.range = { start, end, period, source: { ...source, saved: true } };
    view.rangeFeedback = null;
    renderSnapshot(false, true);
  } catch (error) {
    if (request !== rangeRequest) return;
    view.rangeFeedback = ['usageRangeUnsupported', 'snapshotBusy', 'unauthorized'].includes(error.message)
      ? error.message : 'usageRangeFailed';
    showUsage();
  }
}

function resetRange() {
  rangeRequest++;
  view.range = null;
  view.rangeFeedback = null;
  if (rangeDialog.open) rangeDialog.close();
}

rangeToggle.addEventListener('click', () => {
  const available = Boolean(view.source?.saved && fetchRange);
  rangeControls.hidden = !available;
  rangeError.hidden = true;
  const zone = visibleSource().bucketZone;
  byId('range-help').textContent = available
    ? t(zone ? 'rangeHelp' : 'rangeHelpUnknown', zone) : t('rangeOffline');
  if (available) {
    const today = usageToday();
    rangeStart.max = rangeEnd.max = today;
    rangeEnd.value = view.range?.end || today;
    rangeStart.value = view.range?.start || calendarDate(Date.parse(today) - (period === '7d' ? 6 : period === '30d' ? 29 : 0) * DAY_MS);
  }
  rangeDialog.showModal();
  if (available) rangeStart.focus();
});
byId('close-range').addEventListener('click', () => rangeDialog.close());
applyRange.addEventListener('click', () => {
  if (!rangeStart.reportValidity() || !rangeEnd.reportValidity()) return;
  const start = rangeStart.value;
  const end = rangeEnd.value;
  if (start > end) {
    rangeError.textContent = t('invalidUsageRange');
    rangeError.hidden = false;
    rangeEnd.focus();
    return;
  }
  rangeDialog.close();
  loadRange(start, end);
});
for (const field of [rangeStart, rangeEnd]) {
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyRange.click();
    }
  });
}
for (const [button, direction] of [[rangePrevious, -1], [rangeNext, 1]]) {
  button.addEventListener('click', () => {
    if (!view.range || button.getAttribute('aria-disabled') === 'true') return;
    const start = Date.parse(view.range.start);
    const end = Date.parse(view.range.end);
    const offset = direction * (end - start + DAY_MS);
    const shiftedEnd = Math.min(end + offset, Date.parse(usageToday()));
    loadRange(calendarDate(shiftedEnd - (end - start)), calendarDate(shiftedEnd));
  });
}

let loadRequest = 0;
function useSource(source) {
  loadRequest++;
  resetRange();
  view.source = source;
  view.fileFeedback = null;
  renderSnapshot(true);
}

const more = byId('more-actions');
const moreToggle = byId('more-toggle');
const settings = byId('settings-dialog');

for (const disclosure of document.querySelectorAll('.statuses, .header-disclosure')) {
  const summary = disclosure.querySelector('summary');
  disclosure.addEventListener('keydown', event => {
    if (event.key === 'Escape' && disclosure.open) {
      event.stopPropagation();
      disclosure.open = false;
      summary.focus({ preventScroll: true });
    }
  });
  document.addEventListener('click', event => {
    if (!disclosure.contains(event.target)) disclosure.open = false;
  });
}

byId('open-settings').addEventListener('click', () => {
  more.open = false;
  moreToggle.focus({ preventScroll: true });
  settings.showModal();
});
byId('close-settings').addEventListener('click', () => settings.close());

byId('open-snapshot').addEventListener('click', () => {
  more.open = false;
  moreToggle.focus({ preventScroll: true });
  byId('snapshot-file').click();
});
byId('snapshot-file').addEventListener('change', async event => {
  const file = event.currentTarget.files[0];
  event.currentTarget.value = '';
  if (!file || view.liveFeedback?.tone === 'working') return;

  const request = ++loadRequest;
  view.fileFeedback = { message: 'readingFile', tone: 'working' };
  renderSnapshotStatus();
  try {
    const source = readSnapshotEnvelope(JSON.parse(await file.text()));
    if (request !== loadRequest) return;
    if (!source) throw new Error('unavailable');
    useSource(source);
  } catch (error) {
    if (request !== loadRequest) return;
    const reason = { unauthorized: 'fileUnauthorized', unavailable: 'fileUnavailable' }[error.message];
    view.fileFeedback = { message: reason || 'invalidSnapshot', tone: 'error' };
    renderSnapshotStatus();
  }
});

byId('show-demo').addEventListener('click', () => {
  useSource(defaultSource);
  byId('exit-local').focus({ preventScroll: true });
});
byId('exit-local').addEventListener('click', () => {
  if (view.saved) return;
  useSource(null);
  moreToggle.focus({ preventScroll: true });
});

function applyTimezone() {
  const field = byId('display-timezone');
  const zone = ianaZone(field.value);
  view.invalidZone = !zone;
  if (!zone) {
    renderSnapshotStatus();
    field.focus();
    return;
  }
  field.value = zone;
  view.zoneOverride = zone;
  renderSnapshot();
}
byId('apply-timezone').addEventListener('click', applyTimezone);
byId('display-timezone').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    applyTimezone();
  }
});
byId('reset-timezone').addEventListener('click', () => {
  view.zoneOverride = null;
  view.invalidZone = false;
  byId('display-timezone').value = '';
  renderSnapshot();
});

document.addEventListener('DOMContentLoaded', () => {
  renderSnapshot();
  const host = window.magpie;
  const useLanguage = theme => {
    const locale = supportedLocale(theme?.lang || navigator.language);
    if (locale !== view.locale) {
      view.locale = locale;
      renderSnapshot();
    } else {
      document.documentElement.lang = locale;
    }
  };
  if (host?.ready && typeof host.onTheme === 'function') {
    host.onTheme(useLanguage);
    host.ready.then(useLanguage).catch(() => {});
  }
  setInterval(renderSnapshotStatus, 60000);
}, { once: true });
