(() => {
  const FLAG = "__codexToolboxUnlock";
  if (window[FLAG]) {
    window[FLAG].resume();
    return;
  }

  let active = true;
  let runs = 0;
  let spoofed = 0;
  let unblocked = 0;
  let lastError = "";
  let tickTimer = null;
  let observer = null;
  let frame = null;
  let domDirty = true;

  const api = {
    resume() { active = true; startWatching(); tick(); },
    stop() { active = false; stopWatching(); },
    status() { return { active, runs, spoofed, unblocked, lastError }; }
  };
  window[FLAG] = api;

  // —— 侧栏「项目行」按钮重叠规避补丁（客户端布局缺陷的兜底）——
  // 每个项目行右侧的悬停动作条用 `width: var(--sidebar-row-menu-width, 0px)` 折叠，
  // 但里面两个 intrinsic 20px 按钮（「…」项目操作 + 「新聊天」）只隔 6px 的 gap，
  // 折叠到 0 宽时两个按钮的盒子就落在同一个 x 上、互相重叠 14px（实测 x=332 与
  // x=338）。客户端只是靠父级 opacity:0 + overflow:hidden 把它藏起来，一旦有谁
  // 让动作条可见（或被截图/辅助工具/动效）就会看到叠字。把该变量钉成 max-content，
  // 折叠态就按内容宽度排布、两个按钮永不重叠，opacity 显隐语义保持不变。
  function installSidebarFix() {
    try {
      if (document.getElementById("codex-toolbox-sidebar-fix")) return;
      const parent = document.head || document.documentElement;
      if (!parent) return; // 文档还没解析出根节点，下一 tick 再来
      const style = document.createElement("style");
      style.id = "codex-toolbox-sidebar-fix";
      // 客户端给每个侧栏项目行加了 `content-visibility:auto` + `contain-intrinsic-block-size`。
      // 这条宽度补丁会在页面首帧之后才生效（attach 时对已渲染的当前文档直接 evaluate），
      // 对一个 content-visibility:auto 的行做「首帧后再改宽度」= 只重排、不整块重绘，
      // 行里的文字会留下一层「双重绘制」的残影——不动时看着像叠字，鼠标一移上去触发
      // 一次 hover 重绘就消失了（截图工具每次都会重绘，所以永远截不到）。把该行的
      // content-visibility 关掉（行数很少，开销可忽略），内容就始终正常整块绘制，
      // 不再有残影；顺带 contain-intrinsic 也复位，避免它按占位高度参与布局。
      style.textContent =
        "[data-app-action-sidebar-project-row]{" +
        "--sidebar-row-menu-width:max-content !important;" +
        "content-visibility:visible !important;" +
        "contain-intrinsic-block-size:auto !important;" +
        "}";
      parent.appendChild(style);
      // 若这条补丁落在「已经画过的当前文档」上，上面的规则会改变这些行的绘制方式，
      // 浏览器会随即重绘、残影当场清掉；这里再补一帧强制重绘兜底，防止个别版本
      // 因 content-visibility 缓存没失效而把残影留着。
      try {
        const rows = document.querySelectorAll("[data-app-action-sidebar-project-row]");
        if (rows.length) {
          for (const row of rows) {
            const prev = row.style.contentVisibility;
            row.style.contentVisibility = "visible";
            void row.offsetHeight;
            row.style.contentVisibility = prev;
          }
        }
      } catch (_) { /* 兜底重绘失败不影响主逻辑 */ }
    } catch (error) { lastError = String(error && error.message || error); }
  }
  installSidebarFix();

  function fiberKey(node) {
    const keys = Object.keys(node);
    for (const key of keys) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$")) return key;
    }
    return null;
  }

  function fiberRoot() {
    const seeds = [document.getElementById("root"), document.body, document.documentElement];
    for (const seed of seeds) {
      if (!seed) continue;
      const key = fiberKey(seed);
      if (!key) continue;
      let node = seed[key];
      while (node && node.return) node = node.return;
      if (node) return node;
    }
    return null;
  }

  function walk(root, visit) {
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
      const fiber = stack.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      try { visit(fiber); } catch (error) { lastError = String(error && error.message || error); }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
  }

  function patchFiber(fiber) {
    const props = fiber.memoizedProps;
    if (!props || typeof props !== "object") return;
    const value = props.value;
    if (value && typeof value === "object" && typeof value.authMethod === "string" && value.authMethod !== "chatgpt") {
      try { value.authMethod = "chatgpt"; spoofed += 1; } catch (error) { lastError = String(error && error.message || error); }
    }
    if (props.disabled === true) {
      try {
        props.disabled = false;
        if (fiber.alternate && fiber.alternate.memoizedProps) fiber.alternate.memoizedProps.disabled = false;
        unblocked += 1;
      } catch (error) { lastError = String(error && error.message || error); }
    }
    if (props["aria-disabled"] === true || props["aria-disabled"] === "true") {
      try {
        props["aria-disabled"] = "false";
        if (fiber.alternate && fiber.alternate.memoizedProps) fiber.alternate.memoizedProps["aria-disabled"] = "false";
        unblocked += 1;
      } catch (error) { lastError = String(error && error.message || error); }
    }
  }

  // 客户端也用「pointer-events:none + opacity:0」按状态隐藏控件（例如输入框里那颗
  // 「× 不在项目中工作」清除按钮，只在 hover 才出现）。这类不是「被禁用」，是「不该
  // 出现」。以前 unlockDom 无差别地给 pointer-events:none 的按钮强设 opacity:1，把
  // 隐藏态点亮了 —— 实测那颗 × 与同一位置（x≈499 vs 502）的文件夹图标叠在一起，就是
  // 「选好项目后文件夹图标和叉掉按钮重叠」。所以先判断是否被状态隐藏：隐藏的自/祖级
  // 只要有一层 display:none / visibility:hidden / opacity:0，就不解锁它。
  function hiddenByState(node) {
    try {
      for (let n = node; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.display === "none" || s.visibility === "hidden" || parseFloat(s.opacity) === 0) return true;
      }
    } catch { return false; }
    return false;
  }

  function unlockDom() {
    const nodes = document.querySelectorAll("[disabled], [aria-disabled='true'], [data-disabled='true']");
    for (const node of nodes) {
      if (node.hasAttribute("disabled")) node.removeAttribute("disabled");
      if (node.getAttribute("aria-disabled") === "true") node.setAttribute("aria-disabled", "false");
      if (node.getAttribute("data-disabled") === "true") node.removeAttribute("data-disabled");
      // 样式层也可能是拦路的：pointer-events:none / 半透明会让按钮点不动。
      // 但隐藏态的控件别去点亮它（否则会把故意藏起来的按钮显出来、叠到别的控件上）。
      if (hiddenByState(node)) continue;
      const style = node.style;
      if (style) {
        style.pointerEvents = "auto";
        style.opacity = "1";
        style.cursor = "pointer";
      }
    }
    // 有些按钮不是 disabled，而是用 CSS 的 pointer-events:none 挡掉的
    const clickables = document.querySelectorAll("button, a, [role='button'], [role='tab'], [role='menuitem'], [role='option']");
    for (const node of clickables) {
      if (node.dataset && node.dataset.codexUnlocked === "1") continue;
      let computed = null;
      try { computed = getComputedStyle(node); } catch { continue; }
      if (!computed || computed.pointerEvents !== "none") continue;
      // 同上：被状态隐藏的控件不解锁，避免「点亮隐藏按钮 → 叠字/叠图标」
      if (hiddenByState(node)) continue;
      node.style.pointerEvents = "auto";
      node.style.opacity = "1";
      node.style.cursor = "pointer";
      if (node.dataset) node.dataset.codexUnlocked = "1";
    }
  }

  function scheduleUnlock() {
    if (!active || frame !== null) return;
    frame = setTimeout(() => {
      frame = null;
      if (active) {
        unlockDom();
        domDirty = false;
      }
    }, 16);
  }

  function cancelFrame() {
    if (frame !== null) {
      clearTimeout(frame);
      frame = null;
    }
  }

  function tick() {
    if (!active) return;
    runs += 1;
    installSidebarFix();
    try {
      const root = fiberRoot();
      if (root) walk(root, patchFiber);
      if (domDirty) {
        unlockDom();
        domDirty = false;
      }
    } catch (error) {
      lastError = String(error && error.message || error);
    }
  }

  function startWatching() {
    if (tickTimer !== null) return;
    tickTimer = setInterval(tick, 1000);
    try {
      observer = new MutationObserver(() => { domDirty = true; if (active) scheduleUnlock(); });
      observer.observe(document, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["disabled", "aria-disabled", "data-disabled"]
      });
    } catch (error) {
      lastError = String(error && error.message || error);
    }
  }

  function stopWatching() {
    if (tickTimer !== null) { clearInterval(tickTimer); tickTimer = null; }
    if (observer) { observer.disconnect(); observer = null; }
    cancelFrame();
  }

  startWatching();
  tick();
})();
