/**
 * Vibe AStock × magpie 页面脚本。
 *
 * 只做三件事：跟随 magpie 的语言、把文案填进页面、复制输入框里的值。
 * 不读任何 magpie 数据（permissions 为空），不发任何请求（CSP connect-src 'none' 也不允许）。
 */
(async () => {
  const TEXT = globalThis.VibeAStockText;
  const ZH = (lang) => String(lang ?? "").toLowerCase().startsWith("zh");
  let lang = "en";
  const t = (key) => TEXT[lang]?.[key] ?? TEXT.en[key] ?? "";

  function paint() {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    for (const node of document.querySelectorAll("[data-i18n]")) {
      const value = t(node.dataset.i18n);
      if (value) node.textContent = value;
    }
  }

  // 语言与主题都来自 magpie；单独打开 HTML 时退回浏览器语言
  if (typeof magpie !== "undefined" && magpie?.ready) {
    try {
      const theme = await magpie.ready;
      lang = ZH(theme?.lang) ? "zh" : "en";
      paint();
      magpie.onTheme?.((next) => {
        lang = ZH(next?.lang) ? "zh" : "en";
        paint();
      });
    } catch {
      lang = ZH(navigator.language) ? "zh" : "en";
      paint();
    }
  } else {
    lang = ZH(navigator.language) ? "zh" : "en";
    paint();
  }

  /** 按钮短暂显示一条提示 */
  function flash(button, text) {
    const old = button.textContent;
    button.textContent = text;
    setTimeout(() => {
      button.textContent = old;
    }, 1600);
  }

  /**
   * 复制。magpie 的页面跑在 sandbox="allow-scripts" 的框里，Chromium（Windows 上的 webview）
   * 会拒绝 navigator.clipboard，所以失败时把文字选中并说明按键，而不是静默无反应。
   */
  async function copy(input, button) {
    input.focus();
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      flash(button, t("copied"));
    } catch {
      flash(button, t("manual"));
    }
  }

  for (const input of document.querySelectorAll("input[readonly]")) {
    const select = () => {
      input.focus();
      input.select();
    };
    input.addEventListener("focus", select);
    input.addEventListener("click", select);
  }

  for (const button of document.querySelectorAll("[data-copy]")) {
    const input = document.getElementById(button.dataset.copy);
    if (!input) continue;
    button.addEventListener("click", () => copy(input, button));
  }
})();
