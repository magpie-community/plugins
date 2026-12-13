(() => {
  const here = new URL(location.href);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(here.hostname);
  const host = window.magpie;
  const servicePage = document.body.hasAttribute('data-routing-map-service');
  const update = byId('refresh-live-snapshot');
  const restore = byId('exit-local');
  const remove = byId('clear-live-snapshot');
  const confirm = byId('confirm-live-clear');
  const format = /^[0-9a-f]{64}$/;
  const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  const known = new Set(['accessDenied', 'accessUnconfigured', 'collectorUnconfigured', 'collectorUnavailable',
    'snapshotBusy', 'unauthorized', 'noHost']);
  let busy = false;
  let checking = false;
  let feedbackTimeout;

  function display(message, tone = 'working', retained = false) {
    clearTimeout(feedbackTimeout);
    view.liveFeedback = message ? { message, tone, retained } : null;
    renderSnapshotStatus();
    if (message && tone === 'success') feedbackTimeout = setTimeout(() => display(null), 4500);
  }

  function fail(error, action) {
    const fallback = { refresh: 'refreshFailed', clear: 'deleteFailed' }[action] || 'serviceUnavailable';
    const code = error?.message;
    const reason = action === 'refresh' && code === 'serviceUnavailable' ? 'collectorUnavailable' : code;
    const message = known.has(reason) ? reason : fallback;
    if (message === 'accessDenied' || message === 'accessUnconfigured') {
      view.saved = false;
      if (confirm.open) confirm.close();
      if (view.source?.saved) {
        if (settings.open) settings.close();
        useSource(null);
      }
    }
    display(message, 'error', action === 'refresh' || action === 'snapshot');
  }

  async function options() {
    try {
      const value = await host.options.get();
      if (!isRecord(value)) throw new Error();
      return value;
    } catch {
      throw new Error('accessDenied');
    }
  }

  async function credential() {
    const key = (await options()).routingMapSecret;
    if (typeof key !== 'string' || !format.test(key)) throw new Error('accessDenied');
    return key;
  }

  async function request(path, method = 'GET', headers = {}) {
    const response = await fetch(new URL('api/' + path, here), {
      method, headers, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (response.status === 204) return null;
    const body = await response.json();
    if (response.status === 404 && body.error === 'snapshotMissing') return null;
    if (!response.ok) throw new Error(body.error);
    return body;
  }

  async function call(path) {
    const method = path === 'snapshot' ? 'GET' : 'POST';
    const { nonce } = await request('challenge');
    if (!format.test(nonce)) throw new Error();
    const encode = text => new TextEncoder().encode(text);
    const key = await crypto.subtle.importKey('raw', encode(await credential()),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const bytes = await crypto.subtle.sign('HMAC', key, encode([method, '/api/' + path, nonce].join('\n')));
    return request(path, method, { 'X-Routing-Map-Proof': nonce + '.' + hex(new Uint8Array(bytes)) });
  }

  async function perform(action) {
    if (busy || view.fileFeedback?.tone === 'working') return;
    busy = true;
    view.fileFeedback = null;
    const controls = [update, restore, remove, byId('show-demo'), byId('open-snapshot')];
    const activeControl = controls.find(button => button === document.activeElement);
    for (const button of controls) button.disabled = true;
    let path = action === 'open' ? 'snapshot' : action;
    try {
      display({ snapshot: 'loadingSnapshot', refresh: 'refreshingSnapshot', clear: 'clearingSnapshot' }[path]);
      let response = await call(path);
      if (action === 'open' && !response) {
        display('refreshingSnapshot');
        path = 'refresh';
        response = await call(path);
      }
      const source = response && readSnapshotEnvelope(response);
      if (path === 'refresh' && !source) throw new Error();
      if (source) await credential();
      view.saved = Boolean(source);
      useSource(source ? { ...source, saved: true } : null);
      display({ clear: 'snapshotCleared', refresh: 'snapshotRefreshed' }[path], 'success');
    } catch (error) {
      fail(error, path);
    } finally {
      busy = false;
      for (const button of controls) button.disabled = false;
      if (activeControl && document.activeElement === document.body) {
        (activeControl === restore && restore.hidden ? moreToggle : activeControl).focus({ preventScroll: true });
      }
    }
  }

  async function checkLogin() {
    if (busy || checking || !view.saved) return;
    checking = true;
    try {
      await credential();
    } catch (error) {
      fail(error);
    } finally {
      checking = false;
    }
  }

  async function start() {
    byId('show-demo').addEventListener('click', () => display(null));
    byId('snapshot-file').addEventListener('change', () => {
      if (view.fileFeedback?.tone === 'working') display(null);
    });
    if (!host?.ready || !host.options?.get || !crypto.subtle ||
        !(here.protocol === 'https:' || (here.protocol === 'http:' && local))) throw new Error('noHost');
    display('signingIn');
    await host.ready;
    if (!servicePage) {
      if (host.service !== new URL('_magpie/service/', here).href) throw new Error('noHost');
      const current = await options();
      if (!Object.hasOwn(current, 'routingMapSecret')) {
        display('setupAccess');
        try {
          await host.options.set({ ...current, routingMapSecret: hex(crypto.getRandomValues(new Uint8Array(32))) });
        } catch {
          // Another tab may have initialized the same plugin concurrently.
          await credential();
        }
      }
      await credential();
      location.replace(host.service);
      return;
    }
    fetchRange = async period => {
      try {
        const source = readSnapshotEnvelope(await call('usage/' + period));
        await credential();
        return source;
      } catch (error) {
        if (['accessDenied', 'accessUnconfigured'].includes(error.message)) fail(error);
        throw error;
      }
    };
    update.hidden = false;
    update.addEventListener('click', () => perform('refresh'));
    restore.addEventListener('click', () => { if (view.saved) perform('snapshot'); });
    remove.addEventListener('click', () => confirm.showModal());
    confirm.addEventListener('close', () => {
      if (settings.open && view.source?.saved) remove.focus({ preventScroll: true });
    });
    byId('cancel-live-clear').addEventListener('click', () => confirm.close());
    byId('confirm-clear-snapshot').addEventListener('click', () => {
      confirm.close();
      settings.close();
      perform('clear');
    });
    host.onVisibility?.(visible => { if (visible) checkLogin(); });
    window.addEventListener('focus', checkLogin);
    document.addEventListener('visibilitychange', checkLogin);
    setInterval(checkLogin, 15000);
    await perform('open');
  }

  document.addEventListener('DOMContentLoaded', () => start().catch(fail), { once: true });
})();
