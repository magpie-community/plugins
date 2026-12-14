import { pairingLeft, remainingText } from './timing.mjs';

(() => {
  const token = document.querySelector('meta[name="service-token"]')?.getAttribute('content') || '';
  let current = null;
  // The saves go one after another. Two that travel at the same time would
  // each carry a list of its own, and the one that is answered last would be
  // the one that is kept: a tick that was undone would come back.
  let saveQueue = Promise.resolve();
  // The subscriptions the user has turned off. They are written down in the
// state file, so one that is hidden does not come back by itself, not even
// when the whole list of Magpie is followed. The list is one for the whole
// page: the rows are drawn again and again, and a second copy of it would
// be a second truth that the rows and the saves do not agree on.
  const hidden = new Set();
  // How many changes the user has made to that list. A response that comes
  // back after a newer change does not overwrite that newer change: the
  // next request in the queue carries it.
  let hiddenRevision = 0;
  // The list is taken from the service, which is the one that keeps it.
  const syncHidden = (list) => {
    hidden.clear();
    for (const id of list || []) hidden.add(id);
  };
  // Whether a subscription is shown on the phone, as the page understands
  // it: the choice of the user in the list, and the ones that were turned
  // off. The rows and the putting back of a refused tick both use this, so
  // that the page cannot show something the service does not keep.
  const shownOf = (subscription, display = {}) => {
    const id = subscription?.id;
    if (!id) return false;
    const family = subscription.provider || id;
    if (hidden.has(id) || hidden.has(family)) return false;
    const chosen = Array.isArray(display.subscriptions) ? display.subscriptions : [];
    if (chosen.includes('*')) return true;
    return chosen.includes(id) || chosen.includes(family);
  };
  // The order the rows are drawn in: the order the user gave, then the ones
  // that are shown, then the ones that are turned off. The order the user
  // gave is the whole order, and it is written down apart from the list of
  // the shown ones: a row that is turned off keeps its place even when the
  // list of the shown ones holds only the ones that are shown.
  const rowOrder = (display = {}) => {
    const seen = new Set();
    const out = [];
    const entries = [
      ...(Array.isArray(display.subscriptionOrder) ? display.subscriptionOrder : []),
      ...(Array.isArray(display.subscriptions) ? display.subscriptions : []).filter(entry => entry !== '*'),
      ...(Array.isArray(display.subscriptionHidden) ? display.subscriptionHidden : []),
    ];
    for (const entry of entries) {
      if (typeof entry !== 'string' || !entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
    return out;
  };
  // Whether the list of the subscriptions is not a new one: the gateway did
  // not name a subscription, or it named something that could not be read
  // into a list. The numbers of the cards may be old even when the list is a
  // new one: the gateway named the subscriptions again, and that is what was
  // asked for.
  const listIsOld = (reading = {}) => {
    if (reading.answered === undefined) return Boolean(reading.stale);
    if (reading.named === undefined) return Boolean(reading.stale);
    return !((reading.named && reading.read) || (reading.empty && !reading.count));
  };
  // A subscription that is turned on again leaves the list of the turned off
  // ones. A vendor that was turned off as a whole leaves it as well, and the
  // other accounts of that vendor stay off: the user turned this one on, not
  // the whole vendor.
  const turnOn = (id, family, subscriptions) => {
    hidden.delete(id);
    if (!family || !hidden.has(family)) return;
    hidden.delete(family);
    for (const other of subscriptions || []) {
      if ((other.provider || other.id) === family && other.id !== id) hidden.add(other.id);
    }
  };
  // The cards the phone is shown, as the page understands them. The service
  // says it after a reading; after a change it is worked out here, so that
  // the picker of the small widget does not offer a card that is not there.
  const refreshShown = (state) => {
    state.shown = (state.subscriptions || [])
      .filter(subscription => shownOf(subscription, state.display))
      .map(subscription => subscription.id);
  };
  // The words of an error are shown to the person at the keyboard. The ones
  // that carry an address or the name of a machine are not shown: they are
  // said in a way that says nothing.
  const safeError = (message, fallback) => {
    const text = String(message || '').trim();
    if (!text || text.length > 200) return fallback;
    if (/https?:\/\//i.test(text) || /@/.test(text) || /[\\/]/.test(text)) return fallback;
    return text;
  };
  const element = (id) => document.getElementById(id);
  const getButton = id => {
    const target = element(id);
    if (!(target instanceof HTMLButtonElement)) throw new Error(`缺少按钮 ${id}`);
    return target;
  };
  const getInput = id => {
    const target = element(id);
    if (!(target instanceof HTMLInputElement)) throw new Error(`缺少输入框 ${id}`);
    return target;
  };
  const text = (id, value) => {
    const node = element(id);
    if (node) node.textContent = value;
  };

  // Everything that comes from the outside is put into the page as text, never
  // as markup. The name of a peer in the tailnet is chosen by somebody else,
  // so it is treated as text.
  const node = (tag, className, content) => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (content !== undefined && content !== null) made.textContent = String(content);
    return made;
  };

  const mono = (value) => node('span', 'mono', value);

  // The page saves by itself, so the user has to be able to see that it did.
  // Every block that can be changed says what happened to the last change,
  // and when the change did not go through it offers to try again.
  let toastTimer;
  const toast = (message) => {
    clearTimeout(toastTimer);
    element('toast').replaceChildren(node('span', null, message));
    toastTimer = setTimeout(() => text('toast', ''), 2200);
  };

  const saveState = (id, tone, message, retry) => {
    const holder = element(id);
    if (!holder) return;
    holder.replaceChildren();
    if (tone === 'ok') {
      toast(message);
      return;
    }
    holder.append(node('span', 'state ' + tone, message));
    if (retry) {
      const again = node('button', 'quiet', '重试');
      again.type = 'button';
      again.addEventListener('click', retry);
      holder.append(again);
    }
  };

  const api = async (path, options = {}) => {
    const response = await fetch(path, {
      ...options,
      headers: {
        'x-token-widget-token': token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    if (!response.ok) {
      let message = `request failed: ${response.status}`;
      try {
        const body = await response.json();
        if (body && body.error) message = body.error;
      } catch {
        // The answer is not json; the number is all there is.
      }
      throw new Error(message);
    }
    return response.json();
  };

  const copy = async (value, label, targetId, noteId) => {
    if (!value) return;
    text(noteId, '');
    try {
      await navigator.clipboard.writeText(value);
      toast(`${label}已复制`);
    } catch {
      // The Magpie window runs this page in a sandboxed frame, and the
      // clipboard wants a focused document. The text is selected instead,
      // so the copy itself is one shortcut away.
      const target = element(targetId);
      if (target && window.getSelection) {
        const range = document.createRange();
        range.selectNodeContents(target);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        text(noteId, `已选中${label}，请按 Ctrl+C 或 ⌘C 复制。`);
      } else {
        text(noteId, `请手动选择并复制${label}。`);
      }
    }
  };

  // The Magpie window runs this page inside a sandboxed frame, and a sandbox
  // without "allow-modals" swallows window.confirm: the browser writes
  // "Ignored call to 'confirm()'" into the log and the call answers false,
  // so the button looks dead. The question is asked inside the row instead.
  const askInRow = (row, holder, question, yesLabel, run) => {
    const ask = node('span', 'ask');
    const yes = node('button', 'danger', yesLabel);
    yes.type = 'button';
    const no = node('button', 'quiet', '算了');
    no.type = 'button';
    const putBack = () => {
      // The row may have been drawn again while the question was open; then
      // there is nothing to put back.
      if (ask.parentNode === row) row.replaceChild(holder, ask);
    };
    yes.addEventListener('click', async () => {
      putBack();
      await run();
    });
    no.addEventListener('click', putBack);
    ask.append(node('span', 'ask-question', question), yes, no);
    row.replaceChild(ask, holder);
  };

  const KIND_LABEL = {
    tailscale: 'Tailscale',
    wifi: '无线',
    ethernet: '有线',
    virtual: '虚拟',
    loopback: '回环',
    other: '其他',
  };

  const PATH_LABEL = {
    direct: '直连（端到端加密）',
    relay: '经由尾网中继设备',
    derp: '经由 Tailscale 中继服务器',
    unknown: '还不知道',
    offline: '不在线',
  };

  const timeOf = (value) => {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('zh-CN', { hour12: false });
  };

  // A list of name and value. Both of them are text.
  const fillFacts = (target, rows) => {
    const list = element(target);
    if (!list) return;
    list.replaceChildren();
    for (const [name, value, cellId] of rows) {
      list.append(node('dt', null, name));
      const cell = node('dd');
      if (cellId) cell.id = cellId;
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
      list.append(cell);
    }
  };

  const setStatus = (id, tone, message) => {
    const target = element(id);
    target.dataset.tone = tone;
    target.textContent = message;
  };

  const gatewayStatus = (state) => {
    const reading = state.reading || {};
    if (state.upstreamError) return ['bad', '配置异常'];
    if (reading.failed || listIsOld(reading)) {
      if (reading.observedAt) return ['warn', '使用缓存'];
      if (reading.failed || reading.answered) return ['bad', '读取失败'];
    }
    if (!reading.observedAt) return ['neutral', '待读取'];
    if (reading.stale) return ['warn', '数据待更新'];
    return ['good', reading.empty ? '暂无订阅' : '读取正常'];
  };

  const renderFacts = (state) => {
    const tailnet = state.tailnet || {};
    const forward = state.forward || {};
    const external = state.external || {};
    const custom = external.mode && external.mode !== 'tailscale';
    text('connectionLabel', custom ? ({ https: '自定义 HTTPS', lan: '局域网' }[external.mode] || '自定义地址') : 'Tailscale');
    if (external.error || external.listenError) setStatus('connectionState', 'bad', '配置异常');
    else if (custom) setStatus('connectionState', 'neutral', '已配置');
    else if (!tailnet.connected) setStatus('connectionState', 'bad', tailnet.installed ? '未连接' : '未安装');
    else if (!forward.ready) setStatus('connectionState', 'warn', '转发未就绪');
    else setStatus('connectionState', 'good', '已就绪');
    const [gatewayTone, gatewayMessage] = gatewayStatus(state);
    setStatus('gatewayState', gatewayTone, gatewayMessage);
    const indicator = (tone, label) => {
      const badge = node('span', 'status', label);
      badge.dataset.tone = tone;
      return badge;
    };
    fillFacts('facts', [
      ['服务地址', mono(state.serviceURL || '—')],
      [
        'Tailscale',
        indicator(tailnet.connected ? 'good' : custom ? 'neutral' : 'bad', tailnet.installed
          ? tailnet.connected
            ? '已连接'
            : `未连接（${tailnet.backendState || '未知'}）`
          : '未安装'),
      ],
      ['尾网地址', mono(tailnet.tailnetIP || '—')],
      ['MagicDNS', mono(tailnet.dnsName || '—')],
      ['本机连接路径', PATH_LABEL[tailnet.path] || PATH_LABEL.unknown],
      [
        '尾网转发',
        custom ? indicator('neutral', '当前使用自定义地址')
          : forward.ready ? indicator('good', '已就绪') : indicator('warn', forward.error || '未就绪'),
      ],
      [
        '同一网络里的 iPhone',
        tailnet.ios?.length ? tailnet.ios.map((phone) => phone.name).join('、') : '没有看到',
      ],
      ['Magpie 网关', indicator(gatewayTone, `${gatewayMessage} · ${state.upstreamError || state.upstream || '—'}`)],
    ]);
  };

  // The user may have a network of his own: a Headscale of his own, a
  // server of his own, a tunnel of his own. The address the phone is told to
  // use is written down here, and the phone side may listen on an address of
  // this computer.
  const renderOwnNetwork = (state) => {
    const external = state.external || {};
    const field = getInput('external');
    if (field && document.activeElement !== field) field.value = external.url || '';
    const note = element('externalNote');
    if (note) {
      const mode = external.mode || 'tailscale';
      note.textContent = '留空使用 Tailscale。HTTP 仅支持内网、尾网和回环地址，域名请使用 HTTPS。';
      if (external.listenAddress) note.textContent += ` 当前监听 ${external.listenAddress}。`;
      text('networkWarning', [
        external.error || external.listenError,
        mode !== 'https' && mode !== 'tailscale' ? 'HTTP 会明文传输令牌，请仅在可信网络使用。' : '',
      ].filter(Boolean).join(' '));
    }
    const list = element('bindList');
    if (!list) return;
    list.replaceChildren();
    const candidates = external.candidates || [];
    text('bindSummary', `手机可以从这里连（${candidates.length} 个地址）`);
    if (!candidates.length) {
      list.append(node('p', 'note', '没有找到这台电脑上可以给手机用的地址。'));
      return;
    }
    for (const item of candidates) {
      const row = node('div', 'row');
      row.append(node('strong', null, item.name));
      row.append(node('span', 'tag', KIND_LABEL[item.kind] || KIND_LABEL.other));
      row.append(node('span', 'mono', item.address));
      const use = node('button', null, '手机从这里连');
      use.type = 'button';
      use.addEventListener('click', () => { void useOwnAddress(item.address, row, use); });
      row.append(use);
      list.append(row);
    }
  };

  // The phone is told to go to an address of this computer, and the phone
  // side starts listening there.
  const useOwnAddress = async (address, row, trigger) => {
    try {
      const port = current?.phonePort;
      const host = address.includes(':') ? `[${address}]` : address;
      const url = port ? `http://${host}:${port}` : '';
      const before = current?.external?.url || '';
      const write = async () => {
        // The question is answered later, outside this try, so the refusal of
        // the service has to be caught here.
        try {
          await saveOption({ listenAddress: address, externalURL: url });
          toast('监听地址已保存');
          await load();
        } catch (error) {
          text('externalNote', error.message || '这个地址没有用。');
        }
      };
      // The question is asked in the row: a window.confirm does not survive
      // the sandbox of the Magpie window.
      if (before && before !== url && row && trigger) {
        askInRow(row, trigger, `把手机换成 ${url}？原来填的地址会换掉。`, '换地址', write);
        return;
      }
      await write();
    } catch (error) {
      text('externalNote', error.message || '这个地址没有用。');
    }
  };

  const saveOwnAddress = async () => {
    const field = getInput('external');
    const button = getButton('saveExternal');
    button.disabled = true;
    try {
      await saveOption({ externalURL: field.value.trim() });
      toast('连接地址已保存');
      await load();
    } catch (error) {
      saveState('externalNote', 'bad', error.message || '地址保存失败。', saveOwnAddress);
    } finally {
      button.disabled = false;
    }
  };

  const renderNetwork = (state) => {
    const tailnet = state.tailnet || {};
    const peers = element('peers');
    if (peers) {
      peers.replaceChildren();
      const list = tailnet.ios || [];
      // The list of the phones of the tailnet is folded away; the number on
      // the lid says how many are in there.
      text('peersSummary', `尾网里的 iPhone（${list.length} 台）`);
      if (!list.length) {
        peers.append(node('p', 'note', '尾网里没有看到 iPhone。手机要和电脑在同一个 Tailscale 里。'));
      }
      for (const phone of list) {
        const row = node('div', 'row');
        row.append(node('strong', null, phone.name));
        row.append(node('span', 'mono', (phone.ips || []).join('、') || '没有地址'));
        row.append(node('span', 'tag', PATH_LABEL[phone.path] || PATH_LABEL.unknown));
        peers.append(row);
      }
    }

    const interfaces = element('interfaces');
    if (interfaces) {
      interfaces.replaceChildren();
      const list = tailnet.interfaces || [];
      // This list grows with the machine: a workstation has a dozen of them
      // and a phone has none. It stays folded until somebody asks for it.
      text('interfacesSummary', `这台电脑的网卡（${list.length} 张）`);
      if (!list.length) {
        interfaces.append(node('p', 'note', '没有读到这台电脑的网卡。'));
      }
      for (const item of list) {
        const row = node('div', 'row');
        const names = node('span', 'tag', KIND_LABEL[item.kind] || KIND_LABEL.other);
        row.append(node('strong', null, item.name), names);
        const addresses = [...(item.ipv4 || []), ...(item.ipv6 || [])].map(
          (address) => `${address.address}/${address.prefix}`
        );
        row.append(node('span', 'mono', addresses.join('、') || '没有地址'));
        interfaces.append(row);
      }
    }

    const lan = tailnet.lan || [];
    const lanNote = element('lanNote');
    if (lanNote) {
      lanNote.textContent = lan.length
        ? `内网地址（仅供诊断） ${lan
            .map((item) => `${item.name} ${(item.addresses || []).join('、')}`)
            .join('、')}`
        : '未找到内网地址。';
    }
  };

  const renderDevices = (state) => {
    const list = element('devices');
    if (!list) return;
    list.replaceChildren();
    const revoked = element('revoked');
    revoked.replaceChildren();
    // The phones that are gone are put at the end, so the ones that still
    // work are the first ones to be read.
    const devices = [...(state.devices || [])].sort(
      (one, other) => Number(Boolean(one.revokedAt)) - Number(Boolean(other.revokedAt))
    );
    const activeCount = devices.filter(device => !device.revokedAt).length;
    text('deviceCount', `${activeCount} 台`);
    element('revokedGroup').hidden = devices.length === activeCount;
    text('revokedSummary', `已撤销设备 · ${devices.length - activeCount}`);
    if (!activeCount) list.append(node('p', 'note', '暂无已授权设备，扫码即可添加。'));
    for (const device of devices) {
      const row = node('div', device.revokedAt ? 'row device gone' : 'row device');
      const name = node('input');
      name.type = 'text';
      name.value = device.name || '';
      name.setAttribute('aria-label', '设备名称');
      name.setAttribute('size', '12');
      name.className = 'device-name';
      const info = node('div', 'device-info');
      const title = node('strong', null, device.name || '未命名设备');
      title.title = title.textContent;
      name.hidden = true;
      info.append(title, name);
      row.append(info);
      const meta = node('span', 'note');
      // The row is one line, so the date is short: the year is the same for
      // every row and the second is of no use to anybody.
      const shortTime = value => timeOf(value).replace(/^\d{4}\//, '').replace(/:\d{2}$/, '');
      meta.textContent = [
        `配对 ${shortTime(device.createdAt)}`,
        device.lastAccessAt ? `最后 ${shortTime(device.lastAccessAt)}` : '还没用过',
        device.revokedAt ? `已撤销 ${shortTime(device.revokedAt)}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      info.append(meta);
      const actions = node('span', 'actions');
      const rename = node('button', 'quiet', '改名');
      rename.type = 'button';
      const cancel = node('button', 'quiet', '取消');
      cancel.hidden = true;
      const edit = (editing) => {
        title.hidden = editing;
        name.hidden = !editing;
        cancel.hidden = !editing;
        rename.textContent = editing ? '保存' : '改名';
        const destructive = actions.querySelector('button.danger');
        destructive.toggleAttribute('hidden', editing);
        if (editing) name.select();
        else name.value = device.name || '';
      };
      cancel.addEventListener('click', () => edit(false));
      name.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') edit(false);
        if (event.key === 'Enter') rename.click();
      });
      rename.addEventListener('click', async () => {
        if (name.hidden) return edit(true);
        rename.disabled = true;
        try {
          const result = await api('api/v1/console/device', {
            method: 'POST',
            body: JSON.stringify({ id: device.id, action: 'rename', name: name.value }),
          });
          if (current) current.devices = result.devices;
          saveState('deviceNote', 'ok', '设备名称已保存');
          renderDevices(current || {});
        } catch {
          saveState('deviceNote', 'bad', '改名失败，请重试。');
        } finally {
          rename.disabled = false;
        }
      });
      actions.append(rename, cancel);
      // Revoking stops the phone; the row stays, as a record of it.
      if (!device.revokedAt) {
        const revoke = node('button', 'danger', '撤销');
        revoke.type = 'button';
        revoke.addEventListener('click', () => {
          askInRow(
            row,
            actions,
            `撤销「${device.name}」的访问权限？记录将保留。`,
            '撤销',
            async () => {
              try {
                const result = await api('api/v1/console/device', {
                  method: 'POST',
                  body: JSON.stringify({ id: device.id, action: 'revoke' }),
                });
                if (current) current.devices = result.devices;
                saveState('deviceNote', 'ok', '已撤销设备');
                renderDevices(current || {});
              } catch {
                text('deviceNote', '没有撤销成功，请再试一次。');
              }
            }
          );
        });
        actions.append(revoke);
      } else {
        // A revoked phone can be taken off the list for good. The server
        // refuses to delete a phone that is still in use: revoking first is
        // what stops it.
        const remove = node('button', 'danger', '删除');
        remove.type = 'button';
        remove.addEventListener('click', () => {
          askInRow(
            row,
            actions,
            `删除「${device.name}」的撤销记录？`,
            '删除',
            async () => {
              try {
                const result = await api('api/v1/console/device', {
                  method: 'POST',
                  body: JSON.stringify({ id: device.id, action: 'delete' }),
                });
                if (current) current.devices = result.devices;
                saveState('deviceNote', 'ok', '已删除记录');
                renderDevices(current || {});
              } catch (error) {
                // The server says why it refused; the page says it in the
                // language of the page.
                const reason = String(error?.message || '');
                text('deviceNote', reason.includes('Revoke')
                  ? '这台手机还在用：先撤销它，再删。'
                  : reason.includes('Not found')
                    ? '这一行已经不在名单上了。'
                    : '没有删掉，请再试一次。');
              }
            }
          );
        });
        actions.append(remove);
      }
      row.append(actions);
      (device.revokedAt ? revoked : list).append(row);
    }
  };

  const saveOption = (patch) => {
    const send = () => api('api/v1/console/options', {
      method: 'POST', body: JSON.stringify(patch),
    });
    const result = saveQueue.then(send, send);
    saveQueue = result.catch(() => {});
    return result;
  };

  const renderRefresh = (state) => {
    const box = element('refresh');
    if (!box) return;
    box.replaceChildren();
    const chosen = state.refresh?.strategy || 'smart';
    const short = { smart: '智能', '1m': '1 分钟', '2m': '2 分钟', '5m': '5 分钟' };
    for (const option of state.refresh?.options || []) {
      const label = node('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'refresh-strategy';
      input.value = option.id;
      input.checked = option.id === chosen;
      const apply = async () => {
        saveState('refreshNote', 'busy', '保存中…');
        try {
          const result = await saveOption({ refreshStrategy: option.id });
          state.refresh = result.refresh;
          renderRefresh(state);
          saveState('refreshNote', 'ok', '更新频率已保存');
        } catch {
          renderRefresh(state);
          saveState('refreshNote', 'bad', '更新频率保存失败', apply);
        }
      };
      input.addEventListener('change', apply);
      label.append(input, node('span', null, short[option.id] || option.label));
      box.append(label);
    }
  };

  const renderAdvanced = (state) => {
    const forward = state.forward || {};
    fillFacts('advanced', [
      ['服务端口', mono(String(state.port ?? '—'))],
      ['手机端口', mono(String(state.phonePort ?? '—'))],
      ['Magpie 网关', mono(state.upstream || '—')],
      ['配对码剩余时间', remainingText(pairingLeft(state)), 'pairRemaining'],
      ['本插件的转发', forward.owned ? mono(`${forward.owned.publishedPort} → ${forward.owned.target}`) : '还没有记录'],
      ['配对记录', `${(state.paired || []).length} 条`],
    ]);
  };

  // The names the user gives to the subscriptions. They are kept here and not
  // only in the fields of the page, so that a name that is being written is
  // not lost when the rows are drawn again.
  const nameFields = new Map();

  const renderSubscriptions = (state) => {
    const list = element('subscriptions');
    if (!list) return;
    list.replaceChildren();
    const all = (state.display?.subscriptions || []).includes('*');
    const items = state.subscriptions || [];
    // The note says which of the two ways is in use, so that a subscription
    // that does not show up is not a mystery.
    const modeNote = following => {
      const mode = element('subMode');
      if (!mode) return;
      text('subCount', `${list.querySelectorAll('.sub-row input:checked').length} / ${items.length}`);
      mode.textContent = following
        ? '跟随 Magpie，刷新时自动同步新增和移除的订阅。'
        : '手动选择模式，新增订阅需要自行勾选。';
    };
    // Every account knows the vendor it belongs to. A vendor that is chosen
    // as a whole stands at the place of its first account.
    const familyOf = new Map(items.map(subscription => [subscription.id, subscription.provider || subscription.id]));
    // The order the user has given is the order of the cards on the phone and
    // in the widget, so the rows are drawn in that order and not in the order
    // the gateway happens to list them.
    const ordered = [];
    const seen = new Set();
    // The order of the rows is the order the phone follows. The whole order
    // is kept as it is: the rows that are turned off are written down after
    // the ones that are shown, but the order the user gave is the one that
    // is remembered, so a row that is turned off keeps its place even when
    // the list of the shown ones is written down again.
    const order = rowOrder(state.display || {});
    for (const entry of order) {
      for (const subscription of items) {
        const id = subscription.id;
        if (seen.has(id)) continue;
        if (entry === familyOf.get(id) || entry === id) {
          ordered.push(subscription);
          seen.add(id);
        }
      }
    }
    for (const subscription of items) if (!seen.has(subscription.id)) ordered.push(subscription);
    // A row is ticked when its subscription is shown on the phone. When the
    // whole list of Magpie is followed, everything is shown but the
    // subscriptions the user has turned off; in the other way, only the
    // ticked ones are shown.
    const isShown = subscription => shownOf(subscription, state.display);
    // The rows can be dragged into another order. The order is what the phone
    // and the widget follow, so it is written back with the selection.
    let dragging = null;
    // The rows are read in the order they are on the page, so a dragged row
    // is where it was put. Every row is written down as the account it is:
    // two accounts of one vendor can stand in any order the user gives them,
    // and a vendor written down as a vendor would put its accounts back in
    // the order the service happens to know them.
    const collect = () => {
      const checked = new Set(
        [...list.querySelectorAll('input')]
          // The first row is the whole list, not one of the subscriptions.
          .filter((input) => input.checked && !input.classList.contains('follow'))
          .map((input) => input.value)
      );
      const next = [];
      for (const row of list.querySelectorAll('label')) {
        const input = row.querySelector('input');
        if (!input || input.classList.contains('follow')) continue;
        const id = input.value;
        if (checked.has(id)) next.push(id);
      }
      return next;
    };
    // Every row of the list, in the order the page shows them, the ones
    // that are turned off among them. When the whole list of Magpie is
    // followed, this is the order that is written down: a row that is turned
    // off and then turned on again stands where the user put it, not at the
    // end of the list.
    const rows = () => {
      const next = [];
      for (const row of list.querySelectorAll('label')) {
        const input = row.querySelector('input');
        if (!input || input.classList.contains('follow')) continue;
        next.push(input.value);
      }
      return next;
    };
    // The names are sent one after another. Two names that travel at the
    // same time would each carry a map of its own, and the second one would
    // take the name of the first one with it: the service keeps the map it
    // is given, so a name that is not in it is gone. One name waits for the
    // one before it, and each one starts from what the last one was given.
    const sendName = (id, value) => {
      const send = async () => {
        const names = { ...(state.display?.names || {}) };
        if (value) names[id] = value;
        else delete names[id];
        const result = await api('api/v1/console/options', {
          method: 'POST',
          body: JSON.stringify({ names }),
        });
        state.display = result.display;
      };
      // The names go in the same line as the other changes, for the same
      // reason: the service reads its file and writes it back, and two
      // requests that overlap would each carry a list of their own.
      // The line itself must not break: a name that is refused does not stop
      // the names that come after it. The person at the keyboard has to hear
      // about the refusal, though, so the promise that goes back is the one
      // that carries it: the page says that the name was not saved and
      // keeps it in its field.
      const queued = saveQueue.then(send, send);
      saveQueue = queued.catch(() => {});
      return queued;
    };
    const save = async (input) => {
      const run = async () => {
        // The first row is the whole list: the subscriptions of Magpie are
        // followed, so one that is added shows up and one that is removed
        // goes away by itself. The rows below it are the ones that are picked.
        const follow = followInput;
        // The star says "and everything else", and the subscriptions that are
        // written down after it keep the order the user has given them. When
        // the whole list is followed, every row is written down, the ones
        // that are turned off among them: the order of the page is the order
        // that is kept, and a row that is turned off keeps its place.
        const next = follow && follow.checked ? ['*', ...rows()] : collect();
        // At least one subscription has to be left: the widgets would have
        // nothing to show. The row that was put back is not remembered as one
        // that was turned off. When there is no row at all — the list of the
        // gateway is not known yet — there is nothing to keep, and the choice
        // itself is written down.
        const boxes = [...list.querySelectorAll('input')]
          .filter(box => box.type === 'checkbox' && !box.classList.contains('follow'));
        const shown = boxes.filter(box => box.checked).length;
        if (boxes.length && !shown) {
          // Nothing would be left on the widget, so the last one is put back.
          if (input) input.checked = true;
          // A row that was put back is not remembered as one that was turned
          // off.
          if (input && !input.classList.contains('follow')) hidden.delete(input.value);
          saveState('subNote', 'bad', '至少要留一家订阅。');
          return;
        }
        saveState('subNote', 'busy', '保存中…');
        // The number of the change this request carries. A response that
        // comes back after a newer change was made does not overwrite that
        // newer change: the next request in the queue carries it.
        const revision = hiddenRevision;
        try {
          const result = await api('api/v1/console/options', {
            method: 'POST',
            // The subscriptions that were turned off go with it: they are
            // written down, so they do not come back by themselves.
            // The whole order of the rows goes with it as well: the list of
            // the shown ones only holds the ones that are shown, and a row
            // that is turned off would lose its place without it.
            body: JSON.stringify({
              subscriptions: next,
              subscriptionHidden: [...hidden],
              subscriptionOrder: rows(),
            }),
          });
          // A response that comes back after a newer change was made is
          // about an older state: it does not overwrite the newer change,
          // which is not yet written down and must not be lost. The next
          // request in the queue carries it.
          if (hiddenRevision === revision) {
            state.display = result.display;
            // The service may have refused a name it does not accept. What
            // it really keeps is what the page goes by from now on.
            syncHidden(result.display?.subscriptionHidden || []);
            // The rows are not drawn again: the order on the page is the
            // order that was sent, and drawing them again would take the
            // name that is being written out of its field. The ticks are
            // brought in line with what the service really keeps, by the
            // rule the rows are drawn by.
            for (const row of list.querySelectorAll('label.sub')) {
              const box = row.querySelector('input');
              if (!box || box.classList.contains('follow')) continue;
              const subscription = (state.subscriptions || [])
                .find(entry => entry.id === box.value);
              if (subscription) box.checked = shownOf(subscription, state.display);
            }
            if (follow) follow.checked = (state.display?.subscriptions || []).includes('*');
            // The cards the phone is shown are worked out again: the picker
            // of the small widget offers only the cards that are really
            // there. The service says which ones those are: it has the floor
            // under an empty choice, and the phone shows what the service
            // shows.
            if (Array.isArray(result.shown)) state.shown = result.shown;
            else refreshShown(state);
            renderWidgetCard(state);
            // The note says which of the two ways is in use. It is written
            // again here: the rows are not drawn again, so it would still
            // speak of the way that was left behind.
            modeNote(Boolean(follow && follow.checked));
          }
          text('subWarn', '');
          saveState('subNote', 'ok', '订阅已保存');
        } catch (error) {
          // Nothing was written. The rows are not drawn again: the tick that
          // was refused is put back the way the service really keeps it, and
          // the name that is being written stays in its field. A change that
          // was made after this request went out is not put back: it is not
          // this request that was refused, and it is still on its way.
          if (hiddenRevision === revision) {
            syncHidden(state.display?.subscriptionHidden || []);
            if (input && input.type === 'checkbox') {
              if (input.classList.contains('follow')) {
                input.checked = (state.display?.subscriptions || []).includes('*');
              } else {
                // The tick is put back the way the service really keeps it:
                // the rows and this put back go by one rule only.
                const subscription = (state.subscriptions || [])
                  .find(entry => entry.id === input.value);
                input.checked = subscription
                  ? shownOf(subscription, state.display)
                  : !hidden.has(input.value);
              }
            }
          }
          // The note says which of the two ways is in use. It is written
          // again here: the way that was refused is not the way that is in
          // use any more.
          modeNote(Boolean(follow && follow.checked));
          saveState('subNote', 'bad', safeError(error?.message, '订阅保存失败'), () => {
            if (input) {
              input.checked = !input.checked;
              input.dispatchEvent(new Event('change', { bubbles: true }));
            } else void save();
          });
        }
      };
      // The saves wait for one another, so that the one that is answered
      // last is the one that is kept.
      saveQueue = saveQueue.then(run, run).catch(() => {});
      return saveQueue;
    };
    // The first row: the whole list of Magpie, followed. It is the way the
    // plugin is meant to be used, so it is the first thing the user sees.
    const followRow = document.createElement('label');
    followRow.className = 'sub follow';
    const followInput = document.createElement('input');
    followInput.type = 'checkbox';
    followInput.className = 'follow';
    followInput.value = '*';
    followInput.checked = all;
    followRow.append(followInput, node('span', 'name', '全部订阅 · 跟随 Magpie'));
    list.append(followRow);
    if (!ordered.length) list.append(node('p', 'note', '暂无可显示的订阅，请刷新订阅。'));
    for (const subscription of ordered) {
      const row = document.createElement('div');
      row.className = 'sub-row';
      const label = document.createElement('label');
      label.className = 'sub';
      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'grip';
      grip.textContent = '⠿';
      // The order of the cards is the order the user has given, in both ways
      // of choosing. The handle is therefore always there.
      grip.title = '拖动或按 ↑ ↓ 排序';
      grip.setAttribute('aria-label', `调整 ${subscription.label || subscription.id} 顺序`);
      grip.draggable = true;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = subscription.id;
      input.checked = isShown(subscription);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = subscription.label || subscription.id;
      label.append(input, name);
      // A subscription that the gateway only just told about is marked, so
      // that the person at the keyboard sees that something is new.
      if (state.newSubscriptions?.has(subscription.id)) {
        label.append(node('span', 'tag new', '新'));
      }
      // The small widget is told which card to show with a parameter. The
      // names it understands are written here, so an old one (an account that
      // was renamed) can be seen and replaced.
      const names = [subscription.provider || subscription.id];
      if (subscription.account) names.push(subscription.id);
      const hint = document.createElement('span');
      hint.className = 'tag param';
      hint.textContent = names.join(' / ');
      hint.title = `组件参数：${hint.textContent}`;
      label.append(hint);
      // The drag lives on the little handle, so the row itself stays a row:
      // the checkbox keeps working and the text can still be picked. The
      // handle must not press the checkbox either, so the default of the
      // click is taken away.
      grip.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
      });
      grip.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const up = event.key === 'ArrowUp';
        const sibling = up ? row.previousElementSibling : row.nextElementSibling;
        if (!sibling?.classList.contains('sub-row')) return;
        if (up) sibling.before(row);
        else sibling.after(row);
        grip.focus();
        void save();
      });
      grip.addEventListener('dragstart', event => {
        dragging = row;
        row.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', '');
        event.dataTransfer.setDragImage(row, 12, 12);
      });
      grip.addEventListener('dragend', () => {
        dragging = null;
        row.classList.remove('dragging');
        for (const marked of list.querySelectorAll('.over')) marked.classList.remove('over');
      });
      row.addEventListener('dragover', event => {
        if (!dragging || dragging === row) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        row.classList.add('over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('over'));
      row.addEventListener('drop', event => {
        event.preventDefault();
        row.classList.remove('over');
        if (!dragging || dragging === row) return;
        const rows = [...list.querySelectorAll('.sub-row')];
        const from = rows.indexOf(dragging);
        const to = rows.indexOf(row);
        if (from < 0 || to < 0) return;
        // The dragged row goes where it was dropped: below the row it was
        // dropped on, or above it.
        if (to > from) rows[to].after(dragging);
        else rows[to].before(dragging);
        dragging.classList.remove('dragging');
        dragging = null;
        void save();
      });
      // The name of the subscription, the one the user gives it. It is saved
      // while it is written, so that the user sees at once that the name is
      // taken. It is the name the card carries on the phone and in the
      // widget.
      const stored = (state.display?.names || {})[subscription.id] || '';
      const field = nameFields.get(subscription.id) || { value: stored, saved: stored, timer: 0 };
      nameFields.set(subscription.id, field);
      if (!stored || stored !== subscription.label) field.original = subscription.label;
      const edit = node('button', 'quiet edit');
      edit.type = 'button';
      const pencil = element('pencil');
      if (pencil instanceof HTMLTemplateElement) edit.append(pencil.content.cloneNode(true));
      edit.title = `编辑名称 · ${subscription.id}`;
      edit.setAttribute('aria-label', edit.title);
      const rename = document.createElement('input');
      rename.type = 'text';
      rename.className = 'sub-name';
      rename.maxLength = 32;
      rename.placeholder = '留空恢复默认';
      rename.setAttribute('aria-label', `自定义名称 · ${subscription.id}`);
      rename.title = '手机上显示的名字，留空就用软件里的名字';
      rename.value = field.value;
      rename.hidden = true;
      const showName = () => {
        name.textContent = field.saved || field.original || subscription.id;
        name.title = `${name.textContent} · ${subscription.id}`;
      };
      showName();
      const editing = active => {
        rename.hidden = !active;
        row.classList.toggle('editing', active);
        if (active) rename.select();
      };
      edit.addEventListener('click', () => editing(rename.hidden));
      rename.addEventListener('blur', event => {
        if (event.relatedTarget !== edit) editing(false);
      });
      rename.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
          clearTimeout(field.timer);
          rename.value = field.value = field.pending ?? field.saved;
        }
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault();
          edit.focus();
          editing(false);
        }
      });
      const write = async (value) => {
        if (value === (field.pending ?? field.saved)) return;
        field.pending = value;
        saveState('subNote', 'busy', '保存中…');
        try {
          await sendName(subscription.id, value);
          field.saved = state.display.names?.[subscription.id] || '';
          if (!field.saved && !field.original) {
            const snapshot = await api('api/v1/console/state').catch(() => null);
            field.original = snapshot?.subscriptions?.find(item => item.id === subscription.id)?.label;
          }
          subscription.label = field.saved || field.original || subscription.id;
          showName();
          renderWidgetCard(state);
          saveState('subNote', 'ok', '名称已保存');
        } catch (error) {
          // The reason of the service is told as well: a name that carries the
          // separator of the label, or one that is too long, is refused with a
          // reason, and the person at the keyboard is the one who has to hear
          // it. A message that speaks of the network is not shown.
          saveState('subNote', 'bad', safeError(error?.message, '名称保存失败'), () => { void write(field.value.trim()); });
        } finally {
          if (field.pending === value) delete field.pending;
        }
      };
      // The wait is short enough not to be in the way and long enough not to
      // send a request for every letter.
      const schedule = event => {
        field.value = rename.value;
        clearTimeout(field.timer);
        if (event.isComposing) return;
        field.timer = setTimeout(() => {
          const value = String(field.value || '').trim();
          void write(value);
        }, 400);
      };
      rename.addEventListener('input', schedule);
      rename.addEventListener('compositionstart', () => clearTimeout(field.timer));
      rename.addEventListener('compositionend', schedule);
      // The field that is left is written out at once: the user does not have
      // to wait for the timer to say that the name is taken.
      rename.addEventListener('change', () => {
        clearTimeout(field.timer);
        field.value = rename.value;
        const value = String(field.value || '').trim();
        void write(value);
      });
      row.append(grip, label, rename, edit);
      list.append(row);
    }
    modeNote(all);
    // A subscription that the user turned off can be shown on the phone all
    // the same: the widgets need something to show, and that floor is under
    // the choice of the user. When it happens, the page says so: a card
    // that comes back without being asked for is not a mystery.
    const warning = element('subWarn');
    if (warning) {
      const onThePhone = new Set(Array.isArray(state.shown) ? state.shown : []);
      const back = (state.subscriptions || []).filter((subscription) => {
        const id = subscription?.id;
        if (!id || !onThePhone.has(id)) return false;
        return hidden.has(id) || hidden.has(subscription.provider || id);
      });
      warning.textContent = back.length
        ? `暂无其他可用订阅，组件暂时显示「${back.map(subscription => subscription.label || subscription.id).join('、')}」。`
        : '';
    }
    // The list of the subscriptions is read at a certain time. The page says
    // when, so that an old list is not passed for a new one.
    const reading = state.reading || {};
    const note = element('subsRefreshNote');
    if (note) {
      const stamp = reading.observedAt ? new Date(reading.observedAt) : null;
      const when = stamp && !Number.isNaN(stamp.getTime())
        ? stamp.toLocaleTimeString('zh-CN', { hour12: false })
        : '';
        // A gateway that answered and said that it has no subscription at
        // all is not a gateway that failed: the list is empty, and it is
        // said to be empty.
        const nothing = reading.answered && reading.empty && !reading.count;
        // A list that is not a new one is said to be an old one: an old list
        // is never passed for a new one.
        const old = listIsOld(reading);
      // A list that could not be read is an old one, and it is said so: an
      // old list is never passed for a new one. A list that was never read is
      // not an old one either: it is an unknown one.
        note.textContent = nothing
          ? `${when} · 暂无订阅`
          : !reading.observedAt
            ? '尚未更新'
            : old
              ? `缓存于 ${when || '未知时间'}`
              : `更新于 ${when}`;
    }
    list.onchange = (event) => {
      // The name of a subscription is saved by its own field.
      if (!(event.target instanceof HTMLInputElement) || event.target.type === 'text') return;
      const input = event.target;
      // A subscription that is not ticked is one the user has turned off. It
      // is written down, so it does not come back by itself, not even when
      // the whole list of Magpie is followed.
      if (input && input.type === 'checkbox' && !input.classList.contains('follow')) {
        const subscription = (state.subscriptions || [])
          .find(entry => entry.id === input.value);
        if (input.checked) {
          // It is turned on again: it leaves the list of the turned off ones.
          // A vendor that was turned off as a whole leaves it as well, and
          // the other accounts of that vendor stay off: the user turned this
          // one on, not the whole vendor.
          turnOn(input.value, subscription?.provider || subscription?.id, state.subscriptions);
        } else {
          hidden.add(input.value);
        }
        // The user has changed something: the answer of a request that is
        // on its way does not overwrite it.
      }
      hiddenRevision += 1;
      void save(input);
    };
  };

  // The direction of the numbers and the card of the small widget are chosen
  // here, on the plugin side. The Scriptable parameter may still say
  // otherwise, so one widget on the phone can differ from the others.
  // They are two blocks of their own: the direction is for every size of the
  // widget, and the card is for the small one only. One list of radios for
  // both of them could not be read: which of the two a choice belonged to
  // was not written anywhere.
  const renderWidgetMode = (state) => {
    const list = element('widgetMode');
    if (!list) return;
    list.replaceChildren();
    const display = state.display || {};
    const current = display.widgetMode || 'remaining';
    const choice = (value, label) => {
      const wrapper = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'widget-mode';
      input.value = value;
      input.checked = value === current;
      wrapper.append(input, node('span', 'name', label));
      list.append(wrapper);
    };
    choice('remaining', '剩余');
    choice('used', '已用');
    const apply = async (value) => {
      saveState('widgetModeNote', 'busy', '保存中…');
      try {
        const result = await saveOption({ widgetMode: value });
        state.display = result.display;
        // The rows are drawn again, so the radio stands where the service
        // really keeps it.
        renderWidgetMode(state);
        saveState('widgetModeNote', 'ok', '显示内容已保存');
      } catch {
        saveState('widgetModeNote', 'bad', '没有存上，请再试一次。', () => { void apply(value); });
        // Nothing was saved, so the radio is put back where it was.
        renderWidgetMode(state);
      }
    };
    list.onchange = (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== 'radio') return;
      void apply(input.value);
    };
  };

  // The list of the subscriptions is read again from the gateway, so that a
  // subscription that was added to Magpie shows up at once, and not with the
  // next reading of the numbers.
  const refreshSubscriptions = async () => {
    const button = element('refreshSubs');
    // The rows are held still while the gateway is read: a tick that is
    // made in between would be taken back by the drawing that follows.
    const list = element('subscriptions');
    const boxes = [...(list?.querySelectorAll('input') || []), ...(list?.querySelectorAll('button') || [])];
    for (const box of boxes) box.disabled = true;
    // The rows cannot be dragged either: an order that is given in between
    // would be taken back by the drawing that follows.
    const grips = [...(list?.querySelectorAll('button') || [])].filter(item => item.classList.contains('grip'));
    for (const grip of grips) grip.draggable = false;
    if (button) button.setAttribute('disabled', '');
    saveState('subsRefreshNote', 'busy', '正在读网关…');
    try {
      // A save that is on its way is waited for: the rows are drawn again
      // after the reading, and a tick that was not stored yet would be taken
      // back by the drawing.
      await saveQueue;
      // A name that is being written is waited for as well: it goes in the
      // same line as the other changes, and the drawing that follows would
      // take it out of its field.
      await saveQueue;
      const result = await api('api/v1/console/subscriptions/refresh', { method: 'POST', body: '{}' });
      if (current) {
        if (!result.ok) {
          // The reading failed: the list below is the one that was there.
          // It is not replaced by an empty one, and it is not passed for a
          // new one either.
          current.reading = { ...(current.reading || {}), stale: true, failed: true };
        } else {
          current.subscriptions = result.subscriptions || [];
          // The service says which cards the phone is shown. When it does
          // not say, the old way of finding them is kept.
          if (Array.isArray(result.shown)) current.shown = result.shown;
          current.reading = {
            observedAt: result.observedAt || null,
            stale: false,
            count: (result.subscriptions || []).length,
            // The service says whether the gateway answered, and whether it
            // said that it holds nothing at all.
            answered: result.answered !== false,
            named: result.named === true,
            read: result.read !== false,
            empty: result.empty === true,
          };
          // The service keeps the list of the turned off ones: a
          // subscription that was taken away in Magpie is taken off that
          // list as well.
          if (Array.isArray(result.hidden)) {
            syncHidden(result.hidden);
            current.display = { ...(current.display || {}), subscriptionHidden: result.hidden };
          }
          // What the gateway only just told about is marked in the list.
          current.newSubscriptions = new Set(result.added || []);
          // The rows are drawn again: a subscription that is new has to be
          // seen, and the order that was given is kept.
          renderSubscriptions(current);
          renderWidgetCard(current);
        }
        renderFacts(current);
      }
      const count = (result.subscriptions || []).length;
      const added = result.added || [];
      if (!result.ok) {
        saveState('subsRefreshNote', 'bad', safeError(result.error, '刷新失败，已保留原列表。'), () => { void refreshSubscriptions(); });
        return;
      }
      toast(added.length ? `新增 ${added.length} 项订阅` : `已刷新 ${count} 项订阅`);
    } catch {
      if (current) {
        current.reading = { ...current.reading, failed: true, stale: true };
        renderFacts(current);
      }
      saveState('subsRefreshNote', 'bad', '没有读到网关，请再试一次。', () => { void refreshSubscriptions(); });
    } finally {
      for (const box of boxes) box.disabled = false;
      for (const grip of grips) grip.draggable = true;
      if (button) button.removeAttribute('disabled');
    }
  };

  const renderWidgetCard = (state) => {
    const list = element('widgetCard');
    if (!list) return;
    list.replaceChildren();
    const display = state.display || {};
    // Only the cards that are really shown are offered: a card that is not
    // projected would leave the small widget saying "not found". The service
    // says which cards those are; when it does not, the list of the display
    // choices is used, the way it was before.
    const shown = Array.isArray(state.shown) ? state.shown : null;
    const wanted = new Set(shown || display.subscriptions || []);
    const items = (state.subscriptions || []).filter(subscription => {
      const id = subscription.id || subscription.provider;
      if (!id) return false;
      // The cards the phone is shown come first: the card the phone falls
      // back to is one of them, even when it is a card that was turned off.
      // The service says which cards those are, and what it says is the
      // truth about the phone.
      if (shown) return wanted.has(id);
      // A card that was turned off is not offered: it would leave the small
      // widget saying "not found".
      if (hidden.has(id) || hidden.has(subscription.provider || id)) return false;
      return !wanted.size || wanted.has('*') || wanted.has(id) || wanted.has(subscription.provider);
    });
    // The card the small widget shows has to be one of the cards that are
    // shown. When it is not, the phone falls back to the first card with a
    // number, and the person at the keyboard is told about it. The note is
    // cleared as well when there is nothing to say, so that an old warning
    // does not stay on the page.
    const picked = display.widgetCard || '';
    const selected = picked && (items.find(entry => entry.id === picked) || items.find(entry =>
      entry.provider === picked || String(entry.account || '').toLowerCase() === picked.toLowerCase()
    ));
    if (picked && !selected) {
      text('widgetCardWarn', `「${picked}」已隐藏或移除，暂时自动选择。`);
      const missing = node('option', null, `${picked} · 暂不可用`);
      missing.value = picked;
      missing.disabled = true;
      missing.selected = true;
      list.append(missing);
    } else {
      text('widgetCardWarn', '');
    }
    const choice = (value, label) => {
      const option = node('option', null, label);
      option.value = value;
      option.selected = value === (selected?.id || picked);
      list.append(option);
    };
    choice('', '自动 · 第一张有数据的卡片');
    for (const subscription of items) {
      const id = subscription.id || subscription.provider;
      if (!id) continue;
      // An account the gateway did not report today has no number to show;
      // the widget would only have a dash for it.
      const label = display.names?.[id] || subscription.label || id;
      const hint = subscription.hasToday === false ? ' · 今日无数据' : '';
      choice(id, label + (label === id ? '' : ` · ${id}`) + hint);
    }
    const apply = async (value) => {
      saveState('widgetCardNote', 'busy', '保存中…');
      try {
        const result = await saveOption({ widgetCard: value });
        state.display = result.display;
        renderWidgetCard(state);
        saveState('widgetCardNote', 'ok', '小号组件已保存');
      } catch {
        saveState('widgetCardNote', 'bad', '没有存上，请再试一次。', () => { void apply(value); });
        renderWidgetCard(state);
      }
    };
    list.onchange = () => {
      if (list instanceof HTMLSelectElement) void apply(list.value);
    };
  };

  const renderPairing = (state) => {
    const qr = element('qr');
    const usable = state.pairingURL && !state.pairingBlocked && pairingLeft(state) > 0;
    qr.hidden = !usable || !state.qr;
    if (qr.hidden) qr.removeAttribute('src');
    else qr.setAttribute('src', state.qr);
    element('qrPlaceholder').hidden = !qr.hidden;
    text('qrPlaceholder', state.pairingBlocked ? '配对暂停' : !state.pairingURL ? '暂无可用地址' : '配对码暂不可用');
    getButton('copyLink').disabled = !usable;
    const url = element('pairingURL');
    url.replaceChildren();
    if (usable) {
      const value = state.pairingURL;
      const cut = value.indexOf('/p/');
      url.append(node('span', null, cut > 0 ? value.slice(0, cut) : value));
      if (cut > 0) url.append(node('span', 'code', value.slice(cut)));
    }
    text('pairNote', state.pairingBlocked
      ? `尝试过多，约 ${Math.ceil(state.pairingBlocked / 60)} 分钟后恢复，或重新生成。`
      : !state.pairingURL ? '请连接 Tailscale 或设置自定义地址。' : '');
    tickCountdown();
  };

  const render = (state) => {
    current = state;
    // The service keeps the list of the turned off ones, and it is the one
    // that is written down: the page goes by it from now on.
    syncHidden(state.display?.subscriptionHidden || []);
    // The mark "new" is for one reading: the page is opened again, and the
    // subscriptions that were new are not new any more.
    state.newSubscriptions = new Set();
    renderPairing(state);
    renderFacts(state);
    renderNetwork(state);
    renderOwnNetwork(state);
    renderDevices(state);
    renderRefresh(state);
    renderAdvanced(state);
    renderSubscriptions(state);
    renderWidgetMode(state);
    renderWidgetCard(state);
  };

  // A pairing code that has run out is of no use to anybody. A new one is
  // made at once, so the first pairing after the install needs no extra click.
  const renewPairing = async (force = false) => {
    const button = getButton('rotate');
    if (!current || button.disabled || (!force && pairingLeft(current) > 0)) return;
    button.disabled = true;
    try {
      const result = await api('api/v1/console/pair', { method: 'POST', body: '{}' });
      updateConnection(result);
      if (force) toast('配对码已更新');
    } catch {
      text('pairNote', '生成失败，请稍后重试。');
    } finally {
      button.disabled = false;
    }
  };

  const updateConnection = (result) => {
    const changed = current.pairingURL !== result.pairingURL ||
      current.pairingExpiresAt !== result.pairingExpiresAt || current.pairingBlocked !== result.pairingBlocked;
    const devicesChanged = JSON.stringify(current.devices) !== JSON.stringify(result.devices);
    for (const key of ['pairingURL', 'pairingExpiresAt', 'pairingBlocked', 'qr', 'paired',
      'tailnet', 'external', 'forward', 'serviceURL', 'reading', 'upstreamError']) {
      current[key] = result[key];
    }
    if (changed) renderPairing(current);
    if (devicesChanged && !document.querySelector('.devices .ask, .device-name:not([hidden])')) {
      current.devices = result.devices;
      renderDevices(current);
    }
    renderFacts(current);
    renderAdvanced(current);
  };

  // The page opens itself. When the service is not ready yet, or when the
  // window lost it for a moment, the page tries again by itself: a person
  // should not have to close the window and open it again.
  let retryTimer = 0;
  let retryDelay = 3000;
  const load = async () => {
    try {
      render(await api('api/v1/console/state'));
      await renewPairing();
      clearTimeout(retryTimer);
      retryTimer = 0;
      retryDelay = 3000;
      element('serviceError').hidden = true;
    } catch (error) {
      const reason = error?.message ? `（${error.message}）` : '';
      text('serviceMessage', `本机服务未连接${reason}，正在自动重试。`);
      element('serviceError').hidden = false;
      setStatus('connectionState', 'bad', '服务未连接');
      setStatus('gatewayState', 'neutral', '未知');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { void load(); }, retryDelay);
      // The first tries are close together, later ones are further apart: a
      // service that is gone for good is not asked every second.
      retryDelay = Math.min(retryDelay * 2, 15000);
    }
  };

  // The page stays open, so the code is looked at now and then. When it has
  // run out, a new one is made without being asked for.
  setInterval(async () => {
    if (!current || document.hidden || retryTimer || getButton('rotate').disabled) return;
    const previous = current.pairingURL;
    try {
      const result = await api('api/v1/console/state');
      if (previous !== current.pairingURL || getButton('rotate').disabled) return;
      updateConnection(result);
      element('serviceError').hidden = true;
      await renewPairing();
    } catch {
      text('serviceMessage', '连接中断，正在自动重试。');
      element('serviceError').hidden = false;
      setStatus('connectionState', 'bad', '服务未连接');
      setStatus('gatewayState', 'neutral', '未知');
    }
  }, 30000);

  // The time left on the code is counted here, on the page, so the numbers
  // move while the page is open. Nothing is asked of the service, and the
  // note above is left alone.
  const tickCountdown = () => {
    if (document.hidden || !current) return;
    const left = pairingLeft(current);
    const digits = value => String(value).padStart(2, '0');
    const clock = `${digits(Math.floor(left / 60))}:${digits(left % 60)}`;
    text('pairCountdown', !current.pairingURL || current.pairingBlocked ? '' : left ? `单次有效 · ${clock}` : '已过期');
    element('pairCountdown').dataset.tone = left < 60 ? 'warn' : 'normal';
    if (!left && !getButton('copyLink').disabled) {
      getButton('copyLink').disabled = true;
      element('qr').hidden = true;
      element('qrPlaceholder').hidden = false;
      text('qrPlaceholder', '配对码已过期');
      text('pairingURL', '');
      void renewPairing();
    }
    const cell = element('pairRemaining');
    if (cell) cell.textContent = remainingText(left);
  };
  setInterval(tickCountdown, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tickCountdown();
  });

  element('networkLink').addEventListener('click', () => {
    const panel = element('network');
    panel.setAttribute('open', '');
    panel.querySelector('summary').focus();
    panel.scrollIntoView({ block: 'start' });
  });
  element('copyLink')?.addEventListener('click', () => copy(current?.pairingURL, '配对链接', 'pairingURL', 'pairNote'));
  element('reconnect')?.addEventListener('click', () => {
    clearTimeout(retryTimer);
    retryDelay = 3000;
    void load();
  });
  element('manualToken')?.addEventListener('click', async () => {
    const name = getInput('manualName').value.trim();
    getButton('manualToken').disabled = true;
    try {
      const result = await api('api/v1/console/device', {
        method: 'POST',
        body: JSON.stringify({ action: 'create', name }),
      });
      if (current) current.devices = result.devices;
      renderDevices(current || {});
      // The token is shown here and nowhere else. The service keeps only its
      // hash, so it cannot be shown a second time.
      text('manualValue', result.token);
      element('issued').hidden = false;
      await copy(result.token, '令牌', 'manualValue', 'manualNote');
    } catch {
      text('manualNote', '令牌生成失败，请重试。');
    } finally {
      getButton('manualToken').disabled = false;
    }
  });
  element('copyToken').addEventListener('click', () => copy(element('manualValue').textContent, '令牌', 'manualValue', 'manualNote'));
  element('dismissToken').addEventListener('click', () => {
    element('issued').hidden = true;
    text('manualValue', '');
    text('manualNote', '');
  });
  element('rotate').addEventListener('click', () => renewPairing(true));
  element('saveExternal')?.addEventListener('click', () => { void saveOwnAddress(); });
  element('restoreTailscale')?.addEventListener('click', async () => {
    const button = getButton('restoreTailscale');
    if (button) button.disabled = true;
    text('restoreNote', '正在恢复默认连接…');
    try {
      const result = await api('api/v1/console/network/reset', { method: 'POST', body: '{}' });
      await load();
      const mode = result?.network?.mode || 'tailscale';
      text(
        'restoreNote',
        mode === 'tailscale'
          ? '已恢复 Tailscale 并关闭自定义监听。'
          : '仅部分恢复，请检查连接方式。',
      );
    } catch (error) {
      text('restoreNote', error.message || '没有恢复成功，请再试一次。');
    } finally {
      if (button) button.disabled = false;
    }
  });
  element('diagnose')?.addEventListener('click', async () => {
    text('diagnoseNote', '正在诊断 Tailscale…');
    try {
      const result = await api('api/v1/console/diagnose', { method: 'POST', body: '{}' });
      if (current) current.tailnet = result.tailnet;
      renderFacts(current || {});
      renderNetwork(current || {});
      const ping = result.ping || {};
      text(
        'diagnoseNote',
        ping.ok
          ? `到 ${ping.target} 的路径：${PATH_LABEL[ping.path] || PATH_LABEL.unknown}。`
          : `诊断没有成功：${ping.error || '还不知道原因'}`
      );
    } catch {
      text('diagnoseNote', '诊断没有跑起来，请再试一次。');
    }
  });
  element('refreshSubs')?.addEventListener('click', () => { void refreshSubscriptions(); });

  load();
})();
