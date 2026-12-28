// 带路页：把它自己（也就是 magpie 页面那个框架）导航到插件的服务。
//
// 这里必须"直接跳"，不能先探测：
//   页面的 CSP 是 connect-src 'none'，一切脚本级联网动作都被禁止 ——
//   「先探一下服务在不在」这条路走不通，只能整页跳转。
//
// 端口用插件选项里的 port（默认 3492），服务端（src/server.ts 经 src/plugin.ts）读同一个值。
//
// 跳到哪：magpie 把页面给浏览器时（`magpie web`，可能在另一台电脑上打开），
// 127.0.0.1 是看页面那台电脑自己，不是跑服务的机器。这时 bridge 会给出
// magpie.service：magpie web 在它自己的地址上替本服务转发的路径（package.json
// 的 magpie.page.service 声明了它）。有就跳那里；没有（桌面窗口，或旧版
// magpie）就照旧跳 127.0.0.1。
//
// 顺手把窗口的主题、界面语言和设计令牌一起带上（magpie 的 bridge 已经把它们算好了），
// 这样窗口预热页的配色跟窗口完全一致，连用户的自定义主题也算在内；语言跟随 magpie 本身，
// 页面不再有自己的语言设置。
//
// 跳不过去时不能一直停在「正在连接」上（#2127）：WebKit（macOS 的 magpie 窗口）里，
// 框架跳到一个没人听的地址会原地不动、也不报错。服务跑在插件宿主里，宿主换代的空档
// （插件更新、改选项、宿主反复重启）它就不在，这一跳落空，页面就永远停在这里。
// 跳成了，这一页连同它的定时器一起没了；几秒后还在，就是没跳成：说出来，给「重试」，
// 并隔一会（越隔越久，最长 15 秒）自己再跳一次。
(async () => {
  const DEFAULT_PORT = 3492;
  let port = DEFAULT_PORT;
  let theme = "";
  let tokens = null;
  let service = "";
  let lang = "";
  let wall = false;

  try {
    const t = await window.magpie?.ready;           // { dark, lang, tokens, wall }
    if (t) {
      if (typeof t.dark === "boolean") theme = t.dark ? "dark" : "light";
      if (t.tokens && typeof t.tokens === "object") tokens = t.tokens;
      if (typeof t.lang === "string" && t.lang) lang = t.lang;
      if (t.wall === true) wall = true;
    }
  } catch { /* 没有 bridge 就退回默认主题 */ }
  try {
    // 带路页自己的提示语也跟着 magpie 的语言走（认不出就保持中文默认）
    const said = document.getElementById("said");
    if (said) {
      const l = lang.toLowerCase();
      if (l.startsWith("en")) said.textContent = "Connecting to the local Window Warmup service…";
      else if (l === "zh-tw" || l === "zh-hk" || l === "zh-hant") said.textContent = "正在連線到本機視窗預熱服務…";
      else if (l.startsWith("ja")) said.textContent = "ローカルのウィンドウ予熱サービスに接続しています…";
    }
  } catch { /* 保持中文默认 */ }
  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && /^https?:\/\//.test(s)) service = s;
  } catch { /* 旧版 magpie 没有 service */ }
  try {
    const o = await window.magpie?.options?.get?.();
    if (o && Number.isFinite(Number(o.port)) && Number(o.port) > 0) port = Number(o.port);
  } catch { /* 没有 options 就用默认端口 */ }

  const q = new URLSearchParams();
  if (theme) q.set("theme", theme);
  if (lang) q.set("lang", lang);
  if (wall) q.set("wall", "1");
  {
    // 只留非空的令牌，压成一个短串；令牌本身就是 magpie 自己的 CSS 变量值。
    const slim = {};
    for (const [k, v] of Object.entries(tokens || {})) {
      const s = String(v ?? "").trim();
      if (s) slim[k] = s;
    }
    if (Object.keys(slim).length) {
      try { q.set("tokens", btoa(unescape(encodeURIComponent(JSON.stringify(slim))))); } catch { /* 编码不了就只带主题 */ }
    }
  }

  // magpie 给了 service 就走它：这是 magpie web 在自己地址上的转发，远程也能用。
  if (service) {
    go(service + "?" + q.toString(), "", lang);
    return;
  }

  const target = "http://127.0.0.1:" + port + "/?" + q.toString();

  // 服务只听本机的 127.0.0.1，跳过去的是「打开这个页面的浏览器」所在的机器。
  // magpie web 部署在服务器上、从别的电脑打开时，那台电脑的 127.0.0.1 上没有服务，
  // 直接跳只会得到「127.0.0.1 拒绝连接」。旧版 magpie 不给 service 时，先说明原因，
  // 给出 SSH 端口转发的做法，转好了再点「继续」。
  if (!isLoopback(location.hostname)) {
    showRemote(port, target);
    return;
  }
  go(target, "127.0.0.1:" + port, lang);
})();

/** 跳到服务；几秒后这一页还在 = 没跳成（WebKit 跳到没人听的地址会原地不动），
 * 就说清楚、给「重试」，并越隔越久地自己再跳 */
function go(target, where, lang) {
  location.replace(target);
  let wait = 3000;
  const again = () => {
    showDown(where, lang, () => location.replace(target));
    location.replace(target);
    wait = Math.min(wait * 2, 15000);
    setTimeout(again, wait);
  };
  setTimeout(again, wait);
}

function showDown(where, lang, retry) {
  const said = document.getElementById("said");
  if (!said || said.dataset?.down) return;
  if (said.dataset) said.dataset.down = "1";
  const l = String(lang || "").toLowerCase();
  const at = where ? "（" + where + "）" : "";
  let text = "窗口预热服务" + at + "还没有应答，正在重试…";
  let button = "重试";
  if (l.startsWith("en")) {
    text = "The Window Warmup service" + (where ? " (" + where + ")" : "") + " isn't answering yet. Trying again…";
    button = "Try again";
  } else if (l === "zh-tw" || l === "zh-hk" || l === "zh-hant") {
    text = "視窗預熱服務" + at + "還沒有回應，正在重試…";
    button = "重試";
  } else if (l.startsWith("ja")) {
    text = "ウィンドウ予熱サービス" + at + "がまだ応答していません。再試行しています…";
    button = "再試行";
  }
  said.textContent = "";
  const p = document.createElement("p");
  p.textContent = text;
  said.appendChild(p);
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = button;
  b.addEventListener("click", retry);
  said.appendChild(b);
}

function isLoopback(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return h === "" || h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h);
}

function showRemote(port, target) {
  const said = document.getElementById("said");
  if (!said) return;
  const host = location.hostname.replace(/^\[|\]$/g, "");
  said.textContent = "";
  const p = (text) => {
    const el = document.createElement("p");
    el.textContent = text;
    said.appendChild(el);
    return el;
  };
  p("窗口预热页的服务只在运行 magpie 的那台机器上监听 127.0.0.1:" + port + "，从这台电脑的浏览器连不到它。");
  p("在这台电脑上开一个 SSH 端口转发，然后点「继续」：");
  const code = p("ssh -N -L " + port + ":127.0.0.1:" + port + " <用户名>@" + host);
  code.style.fontFamily = "ui-monospace, Menlo, Consolas, monospace";
  code.style.userSelect = "all";
  const go = document.createElement("button");
  go.type = "button";
  go.textContent = "继续";
  go.addEventListener("click", () => location.replace(target));
  said.appendChild(go);
}
