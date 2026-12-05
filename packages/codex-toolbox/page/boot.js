// 带路页：把 magpie 的 page 框架导航到本插件的本地服务。
//
// 页面跑在 sandbox 里，CSP 是 connect-src 'none'，唯一允许的联网动作就是把自己导航走，
// 所以这里不探测、只跳转。端口读插件选项（package.json 的 magpie.page.service.option 是 "port"），
// 服务端 index.mjs 的 resolvePort() 读的是同一个值，两边不会漂。
(async () => {
  const DEFAULT_PORT = 4399;
  let port = DEFAULT_PORT;
  let service = "";

  // magpie web 从别的机器打开时，bridge 会给出 magpie 在本机地址上替本服务转发的路径。
  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && /^https?:\/\//.test(s)) service = s;
  } catch { /* 旧版 magpie 没有 service */ }

  try {
    const o = await window.magpie?.options?.get?.();
    const p = Number(o && o.port);
    if (Number.isFinite(p) && p > 0 && p < 65536) port = p;
  } catch { /* 没有 bridge/options 就用默认端口 */ }

  // 目标不可达时 location.replace 不会报错，页面会一直停在「正在连接…」，给个兜底提示。
  setTimeout(() => {
    const msg = document.getElementById("msg");
    if (!msg) return;
    msg.textContent = "本地服务没有响应（127.0.0.1:" + port + "），确认 codex工具箱 服务已启动后重试。";
  }, 8000);

  const query = new URLSearchParams({ _t: String(Date.now()) });

  if (service) {
    location.replace(service + "?" + query.toString());
    return;
  }
  location.replace("http://127.0.0.1:" + port + "/?" + query.toString());
})();