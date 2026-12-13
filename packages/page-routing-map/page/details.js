(() => {
  const { entries, sources } = routingMapLabels;
  const dialog = byId('panel-details');
  const panel = byId('panel-detail-content');
  document.querySelector('.detail-actions').prepend(byId('panel-detail-actions').content.cloneNode(true));
  const open = byId('panel-open-details');
  const extra = byId('detail-extra');
  const titles = { key: 'keyKind', group: 'groupKind', provider: 'providerKind', model: 'modelKind' };

  const explanation = element('div', 'panel-explanation');
  explanation.id = 'panel-label-explanation';
  explanation.setAttribute('popover', 'manual');
  document.body.append(explanation);
  let trigger;
  let current;
  let restoringFocus = false;

  function closeHelp(restore = false) {
    if (!trigger) return;
    const previous = trigger;
    trigger = null;
    explanation.hidePopover();
    previous.removeAttribute('aria-describedby');
    previous.setAttribute('aria-expanded', 'false');
    if (restore) {
      restoringFocus = true;
      previous.focus({ preventScroll: true });
      restoringFocus = false;
    }
  }

  function showHelp(target, expanded) {
    if (!expanded && explanation.dataset.mode === 'expanded' && trigger) return;
    closeHelp();
    const container = target.closest('dialog') || document.body;
    if (explanation.parentElement !== container) container.append(explanation);
    trigger = target;
    const entry = entries[target.dataset.term];
    explanation.dataset.mode = expanded ? 'expanded' : 'tooltip';
    explanation.setAttribute('role', expanded ? 'region' : 'tooltip');
    explanation.setAttribute('aria-label', target.textContent);
    explanation.replaceChildren(element('p', '', entry.tooltip));
    if (expanded) {
      const list = element('ul', '');
      for (const id of entry.sources) {
        const source = sources[id];
        const li = element('li', '');
        if (source.url && sandboxedPlugin) {
          const url = element('input', 'mp-input panel-source-url');
          url.type = 'url';
          url.readOnly = true;
          url.value = source.url;
          url.setAttribute('aria-label', source.title);
          url.addEventListener('focus', () => url.select());
          li.append(element('span', '', source.title), url);
        } else if (source.url) {
          const link = element('a', '', source.title);
          link.href = source.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          li.append(link);
        } else {
          li.append(element('span', '', source.title));
        }
        list.append(li);
      }
      explanation.append(list);
    }
    explanation.showPopover();
    target.setAttribute('aria-describedby', explanation.id);
    target.setAttribute('aria-expanded', String(expanded));
    const rect = target.getBoundingClientRect();
    const width = explanation.offsetWidth;
    const height = explanation.offsetHeight;
    explanation.style.left = `${Math.max(10, Math.min(rect.left, innerWidth - width - 10))}px`;
    explanation.style.top = `${rect.bottom + height + 8 <= innerHeight ? rect.bottom + 5 : Math.max(6, rect.top - height - 5)}px`;
    if (expanded) explanation.querySelector('a, input')?.focus({ preventScroll: true });
  }

  function badge(text, style, term) {
    const sample = chip(text, style);
    if (!entries[term]) return sample;
    const button = element('button', sample.className + ' panel-label', text);
    button.type = 'button';
    button.dataset.term = term;
    button.setAttribute('aria-controls', explanation.id);
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') showHelp(button, false);
    });
    button.addEventListener('pointerleave', () => {
      if (trigger === button && explanation.dataset.mode === 'tooltip' && document.activeElement !== button) closeHelp();
    });
    button.addEventListener('focus', () => {
      if (!restoringFocus && button.matches(':focus-visible')) showHelp(button, false);
    });
    button.addEventListener('blur', () => {
      if (trigger === button && explanation.dataset.mode === 'tooltip') closeHelp();
    });
    button.addEventListener('click', () => {
      if (trigger === button && explanation.dataset.mode === 'expanded') closeHelp();
      else showHelp(button, true);
    });
    return button;
  }

  document.addEventListener('pointerdown', event => {
    if (trigger && !trigger.contains(event.target) && !explanation.contains(event.target)) closeHelp();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !trigger) return;
    event.preventDefault();
    event.stopPropagation();
    closeHelp(explanation.dataset.mode === 'expanded');
  }, true);
  function closeHelpOnScroll(event) {
    if (!explanation.contains(event.target)) closeHelp();
  }
  document.addEventListener('scroll', closeHelpOnScroll, true);
  window.addEventListener('resize', () => closeHelp());

  function number(value) {
    return typeof value === 'number' && Number.isFinite(value) ? countFormat.format(value) : '';
  }

  function tokenCount(value) {
    return value > 0 ? `${number(value)} Token` : '';
  }

  function values(items) {
    return items?.length ? items.join('、') : '';
  }

  function heading(title) {
    const section = element('section', '');
    section.append(element('h3', '', title));
    panel.append(section);
    return section;
  }

  function facts(title, rows, parent) {
    const present = rows.filter(([, value]) => value !== undefined && value !== null && value !== '');
    if (!present.length) return;
    const list = element('dl', '');
    for (const [label, value] of present) {
      const row = element('div', 'panel-field');
      const dd = element('dd', '');
      dd.append(value instanceof Node ? value : String(value));
      row.append(element('dt', '', label), dd);
      list.append(row);
    }
    (parent || heading(title)).append(list);
  }

  function relation(item, label) {
    if (!item || item === current) return element('span', '', label || item?.title);
    const button = element('button', 'panel-relation', label || item.title);
    button.type = 'button';
    button.addEventListener('click', () => {
      dialog.close();
      select(item);
      if (item.button.hidden || item.card?.hidden) {
        byId('show-related').click();
      }
      item.button.focus();
      item.button.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    return button;
  }

  function asList(items, parent) {
    const list = element('ul', 'panel-list');
    for (const content of items) {
      const li = element('li', '');
      li.append(...(Array.isArray(content) ? content : [content]));
      list.append(li);
    }
    parent.append(list);
  }

  function related(title, items) {
    const unique = [...new Map(items.filter(Boolean).map(item => [item.ref, item])).values()];
    if (!unique.length) return;
    const section = heading(title);
    const links = unique.map(item => relation(item, item.kind === 'model' || item.kind === 'group' ? item.ref : item.title));
    asList(links.slice(0, 8), section);
    if (links.length > 8) {
      const rest = element('details', '');
      rest.append(element('summary', 'muted', t('remainingItems', links.length - 8)));
      asList(links.slice(8), rest);
      section.append(rest);
    }
  }

  function effectiveExpiry(node, detail) {
    const at = dateText(node.key.expires);
    if (!at) return '';
    const inherited = dateText(detail.issuer?.expires);
    return inherited && Date.parse(detail.issuer.expires) === Date.parse(node.key.expires)
      ? `${at} · 受签发方到期时间约束` : at;
  }

  function keyInfo(node, detail) {
    const parent = detail.issuer;
    facts('有效期与权限', [
      ['有效到期', effectiveExpiry(node, detail) || '未设到期时间'],
      ['本 Key 到期', dateText(detail.expires)],
      ['签发方', parent && relation(nodes.get(parent.ref), parent.name || parent.ref)],
      ['签发方到期', dateText(parent?.expires)],
      ['模型白名单', values(detail.models) || '未设置模型白名单'],
      ['账户规则', values(detail.accounts)],
      ['并发上限', detail.maxConcurrency > 0 ? number(detail.maxConcurrency) : '未对本 Key 设置'],
      ['MCP', node.key.mcpDisabled ? '无 MCP 服务器' : values(detail.mcp)],
      ['签发方模型白名单', values(parent?.models)],
      ['签发方账户规则', values(parent?.accounts)],
      ['签发方并发上限', parent?.maxConcurrency > 0 ? number(parent.maxConcurrency) : ''],
      ['签发方 MCP', parent?.mcp?.[0] === '-' ? '无 MCP 服务器' : values(parent?.mcp)],
    ]);
    const aliases = Object.entries(detail.aliases || {}).map(([name, target]) => [name, ' → ', relation(nodes.get(target), target)]);
    if (aliases.length) asList(aliases, heading('模型别名'));
    if (detail.budgets?.length) {
      const section = heading('用量预算');
      for (const { limit, used } of detail.budgets) {
        facts('', [
          ['周期', limit.hours ? `每 ${limit.hours} 小时` : limit.days ? `每 ${limit.days} 天` : limit.accountWindow || limit.period],
          ['Token 上限', tokenCount(limit.tokens)],
          ['已用 Token', Number.isFinite(used.tokens) ? `${number(used.tokens)} Token` : ''],
          ['费用上限', limit.cost ? `US$ ${number(limit.cost)}` : ''],
          ['已用费用', Number.isFinite(used.cost) ? `US$ ${number(used.cost)}` : ''],
          ['模型范围', values(limit.models)],
          ['窗口起点', dateText(used.start)],
          ['下次重置', dateText(used.reset)],
        ], section);
      }
    }
    related('路由组', node.key.groups.map(ref => nodes.get(ref)));
    related('直连模型', node.key.models.map(ref => nodes.get(ref)));
  }

  function waitSetting(detail) {
    const seconds = detail.firstToken || detail.defaults?.firstToken || 0;
    const value = seconds > 0 ? `${seconds} 秒` : '持续等待';
    return `${value} · ${detail.firstToken ? '本组设置' : '继承默认'}`;
  }

  function groupInfo(node, detail) {
    const group = groups.get(node.ref);
    const patience = detail.patience || detail.defaults?.patience || 60;
    const sink = detail.sink || (!detail.noSink && detail.defaults?.sink);
    facts('路由策略', [
      ['就绪', detail.ready === undefined ? '' : detail.ready ? '已就绪' : '未就绪'],
      ['路由模式', groupMode(group)],
      ['保持策略', affinityLabels[group.affinity] || entries[`affinity.${group.affinity}`]?.label || group.affinity],
      ['策略上次修改', dateText(detail.routedAt)],
      ['组类型', detail.template ? '模板组' : node.ref.startsWith('auto/') ? '自动发现' : '配置组'],
      ['选择器中隐藏', detail.hidden ? '是' : ''],
      ['自动匹配', values(detail.patterns)],
      ['首段等待', waitSetting(detail)],
      ['等待候选恢复', `${patience > 0 ? `${Math.min(patience, 240)} 秒` : '不等待'} · ${detail.patience ? '本组设置' : '继承默认'}`],
      ['受限账户移到末位', `${sink ? '开启' : '关闭'} · ${detail.sink || detail.noSink ? '本组设置' : '继承默认'}`],
      ['手选成员', detail.picked],
      ['规则时区', detail.zone],
    ]);
    if (detail.members?.length) {
      const members = detail.members.map((member, index) => {
        const state = [
          member.disabled && '已停用',
          member.providerOff && 'Provider 已停用',
          member.ready === false && '未就绪',
          member.weight !== null && member.weight !== undefined && `权重 ${member.weight}`,
        ].filter(Boolean);
        const items = [group.routing === 'order' ? `${index + 1}. ` : '',
          relation(nodes.get(member.ref), member.target)];
        if (state.length) items.push(` · ${state.join(' · ')}`);
        if (member.effort) items.push(' ', badge(member.effort === 'none' ? '关闭推理' : `固定推理 ${member.effort}`, '', 'group.fixed_effort'));
        return items;
      });
      asList(members, heading('组成员'));
    }
    if (group.rules?.length) {
      asList(group.rules.map(rule => [rule.action.startsWith('暂停 ')
        ? badge('暂停规则', '', 'group.pause_rule') : '',
      ` ${rule.action}`, rule.conditions ? ` · ${rule.conditions}` : '']), heading('条件规则'));
    }
    if (detail.nextPauses?.length) {
      facts('定时暂停', detail.nextPauses.map(rule => [rule.target, `下次开始 ${dateText(rule.at)}`]));
    }
    related('关联 Key', edges.filter(edge => edge.target === node && edge.source.kind === 'key').map(edge => edge.source));
  }

  function quotaSection(node, detail) {
    const billing = data.providerBilling?.[node.ref];
    const quotas = detail.quota || [];
    const rows = quotas.filter(q => billing !== 'payg' || q.balance || q.windows?.length || q.until);
    if (!rows.length) return;
    const section = heading('上游额度读数');
    for (const [index, quota] of rows.entries()) {
      const account = element('details', '');
      account.open = rows.length === 1;
      const summary = element('summary', '', `读数 ${index + 1}${quota.plan ? ` · ${quota.plan}` : ''}`);
      account.append(summary);
      facts('', [
        ['余额', quota.balance && badge(`余额 ${quota.balance}`, '', 'provider.balance')],
        ['套餐本期结束', dateText(quota.until)],
        ['续期', ({ auto: '自动续期', off: '到期结束' })[quota.renew]],
        ['已采集于', dateText(quota.asOf || quota.readAt)],
        ['读取状态', quota.hasError ? '读数更新失败' : quota.readDeferred ? '延后读取' : ''],
        ['最近服务', dateText(quota.lastServedAt)],
      ], account);
      if (quota.balanceParts?.length) {
        facts('', quota.balanceParts.map(part => [part.label || '余额分项',
          [part.text, dateText(part.expires) && `到期 ${dateText(part.expires)}`].filter(Boolean).join(' · ')]), account);
      }
      for (const window of quota.windows || []) {
        const row = element('div', 'panel-quota');
        const label = window.name || '额度窗口';
        if (window.unlimited || window.text || window.balance != null || !Number.isFinite(window.used)) {
          row.append(element('p', '', [label, window.unlimited ? '不限' : window.display || window.balance].filter(Boolean).join(' · ')));
        } else {
          const caption = element('p', '');
          const exhausted = window.used >= 100;
          caption.append(badge(`${label} 已用 ${number(window.used)}%`, exhausted ? 'quota' : '',
            exhausted ? 'provider.quota_exhausted' : 'provider.quota_window'));
          const meter = element('meter', '');
          meter.max = 100;
          meter.value = window.used;
          meter.setAttribute('aria-label', `${label}额度已用百分比`);
          row.append(caption, meter);
        }
        const resets = dateText(window.resetsAt);
        if (resets) row.append(element('p', 'muted', `重置 ${resets}`));
        const expires = dateText(window.runsOutAt);
        if (expires) row.append(element('p', 'muted', `部分额度到期 ${expires}`));
        account.append(row);
      }
      section.append(account);
    }
  }

  function providerInfo(node, detail) {
    const billing = data.providerBilling?.[node.ref];
    facts('Provider 设置', [
      ['开关', detail.off === undefined ? '' : detail.off ? '已停用' : '已启用'],
      ['就绪', detail.ready === undefined ? '' : detail.ready ? '已就绪' : '未就绪'],
      ['计费来源', billing ? (detail.billing && detail.billing !== 'auto' ? '维护者指定' : 'Magpie 识别') : ''],
      ['目录刷新', dateText(detail.fetched)],
      ['账户路由策略', routingLabels[detail.routing] || detail.routing],
      ['并发上限', detail.maxConcurrency > 0 ? number(detail.maxConcurrency) : ''],
    ]);
    quotaSection(node, detail);
    if (detail.accounts?.length) {
      const entries = detail.accounts.map((account, index) => [
        `账户 ${index + 1} · ${account.on === false ? '已停用' : '已启用'}`,
        account.weight ? ` · 权重 ${account.weight}` : '',
        account.rest?.why ? ` · ${({ credit: '余额耗尽', quota: '额度暂停', auth: '凭据异常', suspended: '上游暂停' })[account.rest.why] || '临时休息'}` : '',
        dateText(account.rest?.until) ? ` · 休息至 ${dateText(account.rest.until)}` : '',
      ]);
      asList(entries, heading('账户池'));
    }
    const providerEdges = edges.filter(edge => node.refs.includes(edge.target.ref));
    related('关联路由组', providerEdges.filter(edge => edge.source.kind === 'group').map(edge => edge.source));
    related('直连 Key', providerEdges.filter(edge => edge.source.kind === 'key').map(edge => edge.source));
    related('模型', node.refs.map(ref => nodes.get(ref)));
  }

  function modelInfo(node, detail) {
    const model = models.get(node.ref);
    facts('目录与能力', [
      ['Provider', relation(providerCards.get(model.provider), model.provider)],
      ['上游模型 ID', detail.vendor || node.ref.slice(model.provider.length + 1)],
      ['目录状态', detail.catalogued ? '列入当前目录' : badge('未列入当前目录', 'absent', 'model.not_listed')],
      ['上下文', tokenCount(detail.context || model.context)],
      ['目录默认上下文', tokenCount(detail.listed)],
      ['最大输出', tokenCount(detail.output)],
      ['识图', model.images ? '支持' : detail.images === false && !detail.imagesUnknown ? '未启用' : '未报告'],
      ['识图来源', detail.imageSet ? '维护者设置' : ''],
      ['其它输入', values(detail.inputs)],
      ['推理档位', values(detail.efforts || model.efforts)],
      ['保留档位', values(detail.kept)],
      ['检测到退役', dateText(detail.retiredObservedAt)],
    ]);
    for (const [source, label] of [['price', '维护者定价'], ['list', '目录报价']]) {
      const price = detail[source];
      if (!price) continue;
      const labels = { input: '输入', output: '输出', cache_read: '缓存读', cache_write: '缓存写', cache_write_1h: '1 小时缓存写' };
      facts(label, Object.entries(price).map(([id, value]) => [labels[id] || id, `US$ ${value} / 百万 Token`]));
    }
    const currentEdges = edges.filter(edge => edge.target === node);
    related('关联路由组', currentEdges.filter(edge => edge.source.kind === 'group').map(edge => edge.source));
    related('直连 Key', currentEdges.filter(edge => edge.source.kind === 'key').map(edge => edge.source));
  }

  function usageBadge(node) {
    const slot = byId('detail-usage');
    if (/^\d/.test(node?.usageLabel || '')) {
      closeHelp();
      slot.replaceChildren(badge(node.usageLabel, '', `usage.${metric}`));
    }
  }

  function updatePanel({ node, badges }) {
    closeHelp();
    current = node;
    open.hidden = !node;
    if (!node) {
      if (dialog.open) dialog.close();
      return;
    }
    const detail = data.details[node.kind]?.[node.ref] || {};
    const activity = data.activity?.[node.kind]?.[node.ref];
    const quickFacts = [
      node.kind === 'key' && t('expiresAt', effectiveExpiry(node, detail) || t('noExpiry')),
      node.kind === 'group' && dateText(detail.routedAt) && t('routingUpdated', dateText(detail.routedAt)),
      node.kind === 'provider' && node.reset,
      node.kind === 'model' && detail.output && t('maxOutput', tokenCount(detail.output)),
      dateText(activity?.success) && t('lastSuccess', dateText(activity.success)),
    ].filter(Boolean);
    extra.textContent = quickFacts.slice(0, 2).join(' · ');
    byId('detail-tags').replaceChildren(...badges.map(args => badge(...args)));
    byId('detail-rules').hidden = true;
    usageBadge(node);

    byId('panel-kind').textContent = t(titles[node.kind]);
    byId('panel-title').textContent = node.title;
    byId('panel-ref').textContent = node.kind !== 'key' && node.title !== node.ref ? node.ref : '';
    panel.replaceChildren();
    if (node.note) panel.append(element('p', 'detail-note', node.note));
    const tags = element('div', 'panel-tags');
    tags.append(...badges.map(args => badge(...args)));
    panel.append(tags);
    ({ key: keyInfo, group: groupInfo, provider: providerInfo, model: modelInfo })[node.kind](node, detail);
    facts('活动 · 近 30 天', [
      ['首次记录调用', dateText(activity?.first) || (data.activity?.available ? '无记录' : '读数不可用')],
      ['最近记录调用', dateText(activity?.last)],
      ['最近成功', dateText(activity?.success) || (activity?.first ? '无成功记录' : '')],
    ]);
  }

  open.addEventListener('click', () => {
    closeHelp();
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  byId('panel-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    closeHelp();
    if (!open.hidden && current?.button !== document.activeElement) open.focus({ preventScroll: true });
  });
  document.addEventListener('routing-map:selection', event => updatePanel(event.detail));
  document.addEventListener('routing-map:usage', event => usageBadge(event.detail));
})();
