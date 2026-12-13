// 看板布局：哪些模块显示、顺序、宽窄、是否铺满窗口、「正在路由」是否显出账号原文。
// 页面（经典脚本 <script src>）与本机服务（server.mjs import）共用这一份：模块清单只有一处。
// 不用 import/export，两种加载方式都认；结果挂在 globalThis.BoardLayout。
(function (g) {
  // size: 's' 占一列，'w' 占满一行；fixed = 宽窄不可改。off = 默认隐藏（新模块，老用户的看板不变）
  const MODULES = [
    { id: 'kpis', size: 'w', fixed: true },
    { id: 'daily', size: 'w' },
    { id: 'models', size: 's' },
    { id: 'prov', size: 's' },
    { id: 'ttft', size: 's' },
    { id: 'acct', size: 's' },
    { id: 'cache24', size: 'w' },
    { id: 'flow', size: 's' },
    { id: 'heat', size: 's' },
    { id: 'quotas', size: 'w' },
    { id: 'recent', size: 'w' },
    { id: 'routing', size: 'w', off: true },
    { id: 'privacy', size: 's', off: true },
  ];
  const BY_ID = new Map(MODULES.map((m) => [m.id, m]));

  function defaults() {
    return { v: 1, order: MODULES.map((m) => m.id), hidden: MODULES.filter((m) => m.off).map((m) => m.id), size: {}, full: false, reveal: false };
  }

  // 任何来路的布局（磁盘、请求体、注入）都先过这里：未知 id、重复、坏类型一律丢掉。
  // 保存之后才加入的模块：按默认位置插回（跟在默认顺序里它前面那个模块后面），
  // 显隐取默认——用户没见过的模块不替用户决定显示。
  function normalize(x) {
    const d = defaults();
    if (!x || typeof x !== 'object' || Array.isArray(x)) return d;
    const savedOrder = Array.isArray(x.order) ? x.order : [];
    const order = [];
    for (const id of savedOrder) if (typeof id === 'string' && BY_ID.has(id) && !order.includes(id)) order.push(id);
    const seen = new Set(order);
    for (let i = 0; i < d.order.length; i++) {
      const id = d.order[i];
      if (seen.has(id)) continue;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) {
        const k = order.indexOf(d.order[j]);
        if (k >= 0) { at = k + 1; break; }
      }
      order.splice(at, 0, id);
    }
    const hidden = [];
    for (const id of Array.isArray(x.hidden) ? x.hidden : []) {
      if (typeof id === 'string' && BY_ID.has(id) && !hidden.includes(id)) hidden.push(id);
    }
    for (const id of d.hidden) if (!seen.has(id) && !hidden.includes(id)) hidden.push(id);
    const size = {};
    if (x.size && typeof x.size === 'object' && !Array.isArray(x.size)) {
      for (const [id, v] of Object.entries(x.size)) {
        const m = BY_ID.get(id);
        if (m && !m.fixed && (v === 's' || v === 'w') && v !== m.size) size[id] = v;
      }
    }
    return { v: 1, order, hidden: order.filter((id) => hidden.includes(id)), size, full: x.full === true, reveal: x.reveal === true };
  }

  const sizeOf = (l, id) => (l.size && l.size[id]) || (BY_ID.get(id) || {}).size || 's';
  const shown = (l, id) => !l.hidden.includes(id);

  // 以下都返回新布局（不改入参），再过一遍 normalize
  function move(l, id, delta) {
    const order = l.order.slice();
    const i = order.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return normalize(l);
    order.splice(i, 1);
    order.splice(j, 0, id);
    return normalize({ ...l, order });
  }
  // 把 id 放到 target 前面（after=true 则后面）
  function place(l, id, target, after) {
    if (id === target) return normalize(l);
    const order = l.order.filter((x) => x !== id);
    let at = order.indexOf(target);
    if (at < 0) return normalize(l);
    if (after) at++;
    order.splice(at, 0, id);
    return normalize({ ...l, order });
  }
  function toggle(l, id) {
    const hidden = shown(l, id) ? l.hidden.concat(id) : l.hidden.filter((x) => x !== id);
    return normalize({ ...l, hidden });
  }
  function resize(l, id) {
    const m = BY_ID.get(id);
    if (!m || m.fixed) return normalize(l);
    return normalize({ ...l, size: { ...l.size, [id]: sizeOf(l, id) === 'w' ? 's' : 'w' } });
  }
  function setFull(l, on) { return normalize({ ...l, full: !!on }); }
  function setReveal(l, on) { return normalize({ ...l, reveal: !!on }); }

  g.BoardLayout = { MODULES, defaults, normalize, sizeOf, shown, move, place, toggle, resize, setFull, setReveal };
})(typeof globalThis !== 'undefined' ? globalThis : window);
