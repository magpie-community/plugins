// The service document stays in the same Magpie-owned frame after the entry
// page navigates. Use the documented page postMessage bridge there as well.
(() => {
  const pending = new Map();
  const visibility = [];
  let sequence = 0;
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error("Magpie 没有回应，请从 Magpie 侧栏打开管理页")); }, 12000);
      pending.set(id, { resolve, reject, timeout });
      parent.postMessage({ magpie: 1, id, method, params }, "*");
    });
  }
  function paint(theme) {
    document.documentElement.dataset.theme = theme.dark ? "dark" : "light";
    document.documentElement.style.colorScheme = theme.dark ? "dark" : "light";
    for (const [key, value] of Object.entries(theme.tokens || {})) document.documentElement.style.setProperty(`--magpie-${key}`, value);
  }
  addEventListener("message", e => {
    if (e.source !== parent || e.data?.magpie !== 1) return;
    const message = e.data;
    if (message.event === "theme") { paint(message.data); return; }
    if (message.event === "visibility") {
      window.host.visible = message.data.visible;
      for (const fn of visibility) fn(message.data.visible);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timeout);
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error)); else waiter.resolve(message.result);
  });
  window.host = {
    visible: true,
    ready: call("hello").then(theme => {
      // In this navigated document the relative service address from the
      // entry-page bridge already is our current folder.
      if (theme.service) theme.service = new URL("./", location.href).href;
      paint(theme); window.host.visible = theme.visible !== false; return theme;
    }),
    options: { get: () => call("options.get"), set: options => call("options.set", { options }) },
    onVisibility: fn => visibility.push(fn),
  };
})();
