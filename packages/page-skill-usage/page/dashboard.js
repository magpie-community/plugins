(() => {
  const data = globalThis.skillUsageData;
  const parameters = new URLSearchParams(location.search);
  const theme = parameters.get('theme');
  const chinese = (parameters.get('lang') || navigator.language).toLowerCase().startsWith('zh');
  const localize = (zh, en) => chinese ? zh : en;
  if (!chinese) {
    document.documentElement.lang = 'en';
    for (const element of document.querySelectorAll('[data-en]')) element.textContent = element.dataset.en;
    for (const element of document.querySelectorAll('[data-en-placeholder]')) {
      element.placeholder = element.dataset.enPlaceholder;
      element.setAttribute('aria-label', element.dataset.enPlaceholder);
    }
    document.getElementById('refresh').setAttribute('aria-label', 'Refresh');
    document.getElementById('sources-close').setAttribute('aria-label', 'Close');
  }
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  if (parameters.get('wall') === '1') document.documentElement.setAttribute('data-magpie-wall', '');
  const colors = ['bg', 'fg', 'muted', 'card', 'card2', 'pane', 'line', 'accent', 'accentSoft', 'accentFg', 'segTrack', 'segThumb'];
  for (const [key, value] of new URLSearchParams(location.hash.slice(1))) {
    if (colors.includes(key) && CSS.supports('color', value)) document.documentElement.style.setProperty(`--magpie-${key}`, value);
    if (key === 'font' && CSS.supports('font-family', value)) document.documentElement.style.setProperty('--magpie-font', value);
  }
  if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
    const applyHostTheme = (d) => {
      if (!d || typeof d !== 'object') return;
      if (typeof d.dark === 'boolean') document.documentElement.dataset.theme = d.dark ? 'dark' : 'light';
      if (typeof d.wall === 'boolean') document.documentElement.toggleAttribute('data-magpie-wall', d.wall);
      if (d.tokens && typeof d.tokens === 'object') {
        for (const [k, v] of Object.entries(d.tokens)) {
          if (typeof v === 'string' && v.trim()) document.documentElement.style.setProperty(`--magpie-${k}`, v.trim());
        }
      }
    };
    window.addEventListener('message', (ev) => {
      if (ev.source !== window.parent) return;
      const m = ev.data;
      if (!m || m.magpie !== 1) return;
      if (m.event === 'theme') applyHostTheme(m.data);
      else if (m.id === 1 && m.result) applyHostTheme(m.result);
    });
    try { window.parent.postMessage({ magpie: 1, id: 1, method: 'theme' }, '*'); } catch {}
  }

  const get = (id) => document.getElementById(id);
  const create = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const agents = { codex: 'Codex', claude: 'Claude Code', pi: 'Pi', opencode: 'OpenCode', agy: 'Antigravity CLI',
    antigravity: localize('Antigravity 桌面端', 'Antigravity desktop') };
  const dateFmt = new Intl.DateTimeFormat(localize('zh-CN', 'en'), {
    timeZone: data.timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const integer = new Intl.NumberFormat(localize('zh-CN', 'en'));
  const percentage = new Intl.NumberFormat(localize('zh-CN', 'en'), { style: 'percent', maximumFractionDigits: 1 });
  const day = 86400000;
  let timeRange = 30;
  let selectedAgent = 'all';
  let chartDays = [];
  let chartValues = [];

  const zero = () => ({ explicit: 0, inferred: 0, last: null });
  const add = (target, value) => {
    target.explicit += value.explicit;
    target.inferred += value.inferred;
    target.last = Math.max(target.last ?? 0, value.last ?? 0);
  };

  function dates() {
    const locale = new Intl.DateTimeFormat('sv-SE', {
      timeZone: data.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    });
    const last = Date.parse(`${locale.format(data.generatedAt ?? Date.now())}T00:00:00Z`);
    return Array.from({ length: timeRange }, (_, i) => new Date(last - (timeRange - 1 - i) * day).toISOString().slice(0, 10));
  }

  function drawChart() {
    const canvas = get('trend-chart');
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 36 || !height || !chartDays.length) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    const computed = getComputedStyle(document.documentElement);
    const peak = Math.max(1, ...chartValues.map(({ explicit, inferred }) => explicit + inferred));
    const step = Math.ceil(peak / 3);
    const chartHeight = height - 10;
    const labelWidth = peak > 999 ? 33 : 25;
    ctx.strokeStyle = computed.getPropertyValue('--line');
    ctx.fillStyle = computed.getPropertyValue('--muted');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '10px system-ui';
    for (let i = 0; i <= 3; i++) {
      const y = height - 1 - chartHeight * i / 3;
      ctx.fillText(integer.format(i * step), labelWidth - 5, y);
      ctx.beginPath();
      ctx.moveTo(labelWidth, y - 0.5);
      ctx.lineTo(width, y - 0.5);
      ctx.stroke();
    }
    const pitch = (width - labelWidth) / chartDays.length;
    const bar = Math.max(1, Math.min(26, pitch * 0.61));
    for (const [i, value] of chartValues.entries()) {
      const x = labelWidth + i * pitch + (pitch - bar) / 2;
      const primary = chartHeight * value.explicit / (3 * step);
      const secondary = chartHeight * value.inferred / (3 * step);
      ctx.fillStyle = computed.getPropertyValue('--accent');
      ctx.fillRect(x, height - 1 - primary, bar, primary);
      ctx.fillStyle = computed.getPropertyValue('--inferred');
      ctx.fillRect(x, height - 1 - primary - secondary, bar, secondary);
    }
    canvas.dataset.labelWidth = labelWidth;
  }

  function renderAgents(totals, origin) {
    get('agent-all').setAttribute('aria-pressed', String(selectedAgent === 'all'));
    get('agent-list').replaceChildren(...Object.entries(agents).map(([id, label]) => {
      const source = data.coverage.find((item) => item.agent === id);
      const coverage = origin === 'all' ? source : source?.origins?.[origin];
      const stats = totals.get(id);
      const button = create('button');
      button.type = 'button';
      button.className = 'agent-row';
      button.disabled = !source?.enabled;
      button.setAttribute('aria-pressed', String(id === selectedAgent));
      const icon = create('span');
      icon.className = 'agent-dot';
      icon.dataset.agent = id;
      icon.setAttribute('aria-hidden', 'true');
      const count = source?.enabled ? integer.format((stats?.explicit ?? 0) + (stats?.inferred ?? 0)) : localize('未授权', 'Not allowed');
      const logCount = coverage?.files ?? 0;
      button.title = source?.enabled ? localize(`${integer.format(logCount)} 个本地日志或数据库`, `${integer.format(logCount)} logs or databases`)
        : localize('Magpie Sessions 未授权读取', 'Magpie Sessions access is disabled');
      button.append(icon, create('span', label), create('small', count));
      button.addEventListener('click', () => selectAgent(id));
      return button;
    }));
  }

  function selectAgent(agent) {
    selectedAgent = agent;
    render();
  }

  function addRow(row, totals, origin) {
    const selected = { name: row.name, agents: new Set(), ...zero() };
    for (const [i, date] of chartDays.entries()) {
      for (const [agent, daily] of Object.entries(row.days[date] ?? {})) {
        const counts = origin === 'all' ? daily : daily.origins?.[origin];
        if (!counts) continue;
        const value = { explicit: counts.manual + counts.invoked, inferred: counts.inferred, last: counts.last };
        if (!totals.has(agent)) totals.set(agent, zero());
        add(totals.get(agent), value);
        if (selectedAgent !== 'all' && agent !== selectedAgent) continue;
        add(selected, value);
        add(chartValues[i], value);
        selected.agents.add(agent);
      }
    }
    return selected;
  }

  function renderTopSkills(active, total) {
    const top = active.map(({ name, explicit, inferred }) => ({ name, count: explicit + inferred }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);
    get('top-skills').replaceChildren(...top.map(({ name, count }, index) => {
      const item = create('li');
      const heading = create('div');
      heading.className = 'top-item';
      const label = create('strong', name);
      label.title = name;
      const share = create('span', percentage.format(count / total));
      share.className = 'top-share';
      const uses = integer.format(count);
      const metrics = create('div');
      metrics.className = 'top-metrics';
      metrics.append(share, create('small', localize(`${uses} 次`, `${uses} ${count === 1 ? 'use' : 'uses'}`)));
      const meter = create('meter');
      meter.max = total;
      meter.value = count;
      meter.setAttribute('aria-hidden', 'true');
      heading.append(label, metrics, meter);
      const step = create('div', index + 1);
      step.className = 'top-step';
      step.setAttribute('aria-hidden', 'true');
      item.append(heading, step);
      return item;
    }));
    get('top-skills').hidden = !top.length;
    get('top-empty').hidden = top.length > 0;
  }

  function render() {
    chartDays = dates();
    chartValues = chartDays.map(zero);
    const origin = get('origin').value;
    const query = get('search').value.trim().toLowerCase();
    const totals = new Map();
    const rows = [];
    const includeUnused = get('show-unused').checked && (origin === 'all' || origin === 'local');
    for (const row of data.rows) {
      if (query && !row.name.toLowerCase().includes(query)) continue;
      const selected = addRow(row, totals, origin);
      const assigned = selectedAgent === 'all' ? row.assigned.length : row.assigned.includes(selectedAgent);
      if (selected.explicit || selected.inferred || (includeUnused && assigned)) rows.push(selected);
    }
    rows.sort((a, b) => b.explicit - a.explicit || b.inferred - a.inferred || a.name.localeCompare(b.name));
    renderAgents(totals, origin);
    const active = rows.filter((row) => row.explicit || row.inferred);
    const explicit = active.reduce((sum, row) => sum + row.explicit, 0);
    const inferred = active.reduce((sum, row) => sum + row.inferred, 0);
    get('explicit-count').textContent = integer.format(explicit);
    get('inferred-count').textContent = integer.format(inferred);
    get('active-count').textContent = integer.format(active.length);
    renderTopSkills(active, explicit + inferred);
    get('first-day').textContent = chartDays[0];
    get('last-day').textContent = chartDays.at(-1);
    get('ranking-filter').hidden = selectedAgent === 'all';
    get('ranking-filter').textContent = agents[selectedAgent] ?? '';
    get('trend-chart').setAttribute('aria-label', localize(`过去 ${timeRange} 天每日技能调用，显式 ${get('explicit-count').textContent} 次，读取推断 ${get('inferred-count').textContent} 次`,
      `Daily skill activity over ${timeRange} days: ${get('explicit-count').textContent} explicit and ${get('inferred-count').textContent} inferred`));
    get('ranking').replaceChildren(...rows.map((row) => {
      const tr = create('tr');
      const labels = Array.from(row.agents).map((id) => agents[id]).join(' · ') || '—';
      for (const value of [row.name, labels, integer.format(row.explicit), integer.format(row.inferred), row.last ? dateFmt.format(row.last) : '—']) {
        tr.append(create('td', value));
      }
      return tr;
    }));
    get('empty').hidden = rows.length > 0;
    drawChart();
  }

  async function changeSource(action) {
    const message = get('source-message');
    const formButton = get('source-add');
    message.textContent = localize('正在保存…', 'Saving…');
    formButton.disabled = true;
    try {
      const response = await fetch(new URL('api/sources', location.href), {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Skill-Usage-Token': globalThis.skillUsageToken },
        body: JSON.stringify(action),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(localize(result.message, result.messageEn ?? result.message));
      location.reload();
    } catch (err) {
      message.textContent = err instanceof Error ? err.message : localize('无法保存数据来源。', 'Could not save the directory.');
      formButton.disabled = false;
    }
  }

  function renderSources() {
    const custom = new Map(data.customDirectories.map((item) => [item.id, item]));
    for (const { id, label, unavailable, denied } of data.origins) {
      const name = id === 'local' ? localize(label, 'Default agent directories') : label;
      const option = create('option', name);
      option.value = id;
      get('origin').append(option);
      const row = create('div');
      row.className = 'source-row';
      const details = create('div');
      details.append(create('strong', ['openresearch', 'cindy'].includes(id) ? `${name} · ${localize('内置', 'Built in')}` : name));
      const counts = data.coverage.map((agent) => ({ name: agents[agent.agent], ...agent.origins?.[id] }));
      const files = counts.filter((agent) => agent.files).map((agent) => `${agent.name} ${agent.files}${localize(' 个', '')}`);
      const errors = counts.reduce((sum, agent) => sum + (agent.errors ?? 0) + (agent.skipped ?? 0), 0);
      const extra = errors ? localize(` · ${errors} 项未读取或解析`, ` · ${errors} skipped or unreadable`) : '';
      details.append(create('p', (files.join(' · ') || (denied ? localize('Magpie Sessions 未授权读取', 'Magpie Sessions access is disabled') : unavailable ? localize('目录无法读取', 'Directory unavailable') : localize('暂无会话文件', 'No session files'))) + extra));
      row.append(details);
      const customEntry = custom.get(id);
      if (customEntry) {
        details.append(create('p', customEntry.path));
        const remove = create('button', localize('移除', 'Remove'));
        remove.type = 'button';
        remove.className = 'ghost';
        remove.setAttribute('aria-label', `${localize('移除', 'Remove')} ${label}`);
        remove.addEventListener('click', () => changeSource({ type: 'remove', id }));
        row.append(remove);
      }
      get('source-list').append(row);
    }
  }

  for (const button of document.querySelectorAll('[data-days]')) {
    button.addEventListener('click', () => {
      timeRange = Number(button.dataset.days);
      for (const item of document.querySelectorAll('[data-days]')) item.setAttribute('aria-pressed', String(item === button));
      render();
    });
  }
  for (const id of ['origin', 'search', 'show-unused']) get(id).addEventListener('input', render);
  get('agent-all').addEventListener('click', () => selectAgent('all'));
  get('refresh').addEventListener('click', () => location.reload());
  get('sources-open').addEventListener('click', () => get('sources-dialog').showModal());
  get('sources-close').addEventListener('click', () => get('sources-dialog').close());
  const addSource = () => changeSource({ type: 'add', path: get('source-path').value });
  get('source-add').addEventListener('click', addSource);
  get('source-path').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !get('source-add').disabled) void addSource();
  });
  get('trend-chart').addEventListener('pointermove', (event) => {
    const chart = get('trend-chart');
    const labelWidth = Number(chart.dataset.labelWidth ?? 25);
    const index = Math.floor((event.offsetX - labelWidth) / (chart.clientWidth - labelWidth) * chartDays.length);
    if (!chartDays[index]) return;
    const value = chartValues[index];
    chart.title = `${chartDays[index]} · ${localize('显式', 'Explicit')} ${value.explicit} · ${localize('读取推断', 'Inferred')} ${value.inferred}`;
  });

  get('snapshot').textContent = data.error
    ? localize('无法读取本地会话，请确认 Magpie 可用后刷新。', 'Could not read local sessions. Check Magpie and refresh.')
    : `${localize('更新于', 'Updated')} ${dateFmt.format(data.generatedAt)}`;
  renderSources();
  render();
  new ResizeObserver(drawChart).observe(get('trend-chart'));
})();
