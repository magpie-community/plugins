import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (relative) => fs.readFileSync(new URL(relative, root), "utf8");

test("Magpie boot page uses classic scripts and navigates without sandbox-blocked requests", () => {
  const html = read("page/index.html");
  const boot = read("page/boot.js");
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((match) => match[1]);
  assert.equal(scripts.length, 2);
  assert.match(scripts[0], /src="_magpie\/bridge\.js"/);
  assert.match(scripts[1], /src="boot\.js"/);
  assert.doesNotMatch(html, /type=["']module["']/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(boot, /\bfetch\s*\(/);
  assert.doesNotMatch(boot, /XMLHttpRequest/);
  assert.doesNotMatch(boot, /_health/);
  assert.match(boot, /new URL\("app\.html", base\)/);
  assert.match(boot, /magpie\?\.service/);
  assert.match(boot, /options\?\.get\?\.\(\)/);
  assert.match(boot, /options\.port/);
  assert.match(boot, /location\.replace\(target\.href\)/);
  assert.match(boot, /boot-retry/);
  assert.match(boot, /connect-src 'none'/);
});

test("service page uses same-origin APIs and an injected page key", () => {
  const html = read("page/app.html");
  const app = read("page/app.js");
  assert.match(html, /href="icon\.svg"/);
  assert.match(html, /href="style\.css"/);
  assert.match(html, /src="app\.js"/);
  assert.match(html, /id="searchInput"[^>]*aria-label="[^"]+"/);
  assert.doesNotMatch(read("page/index.html"), /http-equiv=["']refresh["']/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /target=["']_blank["']/i);
  assert.match(app, /api\("api\/data"/);
  assert.match(app, /x-magpie-key/);
  assert.match(app, /window\.__PAGE_KEY__/);
  assert.match(app, /magpie\.onTheme/);
  assert.doesNotMatch(app, /location\.reload\s*\(/);
  assert.doesNotMatch(app, /https?:\/\//);
});

test("manifest declares the local page service and assets exist", () => {
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.magpie.page.file, "page/index.html");
  assert.equal(manifest.magpie.page.service.port, 8793);
  assert.equal(manifest.magpie.page.service.option, "port");
  assert.equal(manifest.magpie.options.port, 8793);
  for (const relative of [manifest.magpie.page.icon, "page/app.html", "page/app.js", "page/channel-logos.js", "page/style.css", "src/service.js"]) {
    assert.ok(fs.existsSync(new URL(relative, root)), relative);
  }
});

test("page service runs in-process and binds the host-assigned port", () => {
  const entry = read("index.js");
  assert.match(entry, /export default \{/);
  assert.match(entry, /server: async \(_input = \{\}, options = \{\}\)/);
  assert.match(entry, /Number\(options\.port\)/);
  assert.match(entry, /startFeesService\(/);
  assert.match(entry, /SERVICE_BUILD/);
  assert.doesNotMatch(entry, /node:child_process|detached|schtasks|setInterval|process\.kill/);
  for (const obsolete of ["src/service-child.js", "scripts/task-launch.mjs", "test/service-lifetime.test.mjs"]) {
    assert.equal(fs.existsSync(new URL(obsolete, root)), false, obsolete);
  }
});

test("channel marks are bundled locally with a graceful initials fallback", () => {
  const html = read("page/app.html");
  const app = read("page/app.js");
  const logos = read("page/channel-logos.js");
  const css = read("page/style.css");
  assert.match(html, /<script src="channel-logos\.js"><\/script>/);
  assert.match(app, /globalThis\.CHANNEL_LOGOS/);
  assert.match(app, /channel\.icon \|\| globalThis\.CHANNEL_LOGOS/);
  assert.doesNotMatch(app, /https?:\/\/[^"']+\.(?:png|svg|webp)/i);
  assert.match(app, /channel-avatar-fallback/);
  assert.match(app, /addEventListener\("error", handleLogoError, true\)/);
  assert.match(css, /\.channel-avatar > img/);
  assert.match(css, /\.channel-avatar\.has-logo\.plate-light/);
  assert.match(css, /\.channel-avatar\.has-logo\.plate-dark/);
  assert.match(css, /\.change-search\[hidden\] \{ display: none; \}/);
  let depth = 0;
  for (const char of css) {
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    assert.ok(depth >= 0, "CSS must not contain unmatched closing braces");
  }
  assert.equal(depth, 0, "CSS braces must be balanced");
  const context = { window: {} };
  vm.runInNewContext(logos, context);
  const entries = context.window.CHANNEL_LOGOS;
  for (const channel of ["zcode", "doubao-work", "workbuddy", "workbuddy-ai", "qoder", "qoder-cn", "qoder-team", "qwenwork", "qwenwork-enterprise", "wps-lingxi", "codearts", "officeace", "loomy", "trae-cn", "trae-global", "autoclaw", "autoclaw-cn", "dumate", "kuku", "minimax-code", "minimax-code-global", "baizhi", "monkeycode", "monkeycodeintl", "raccoon", "cline", "opencode-zen", "opencode-zen-free", "stepcode", "stepfun", "pkulaw", "siliconflow", "tokenrhythm", "deepseek"]) {
    assert.match(entries[channel]?.src || "", /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/, channel);
    assert.ok(Buffer.from(entries[channel].src.split(",", 2)[1], "base64").length > 100, channel);
    assert.ok(["light", "dark"].includes(entries[channel].plate), channel);
  }
});

test("visual system uses flat fills, accessible icons and polished responsive surfaces", () => {
  const html = read("page/app.html");
  const css = read("page/style.css");
  const boot = read("page/index.html");
  assert.match(html, /<symbol id="i-search"/);
  assert.match(html, /<symbol id="i-refresh"/);
  assert.match(html, /class="metric-icon purple" aria-hidden="true"/);
  assert.match(css, /backdrop-filter: blur\(18px\)/);
  assert.doesNotMatch(css, /gradient\(/);
  assert.doesNotMatch(boot, /gradient\(/);
  assert.match(boot, /#boot-retry \{/);
  assert.doesNotMatch(boot, /#bootRetry/);
  assert.match(css, /\.metric:hover \{ transform: translateY\(-2px\)/);
  assert.match(css, /\.capability-image/);
  assert.match(css, /scroll-snap-type: x proximity/);
  assert.match(css, /@media \(max-width: 640px\)/);
});

test("gateway fallback is reported honestly in the sidebar", () => {
  const app = read("page/app.js");
  assert.match(app, /const gatewayOffline = meta\.gateway === "config";/);
  assert.match(app, /Magpie 网关未读取 · 使用本地配置/);
});

test("layout includes the left channel navigation and model actions", () => {
  assert.match(read("page/app.html"), /id="channelNav"/);
  assert.match(read("page/app.html"), /id="channelList"/);
  assert.match(read("page/app.js"), /data-action="hide"/);
  assert.match(read("page/app.js"), /data-pool=/);
  assert.match(read("page/style.css"), /\.sidebar\s*\{/);
});

test("unexposed badge explains why Magpie does not serve the model", () => {
  const app = read("page/app.js");
  assert.match(app, /function exposureHint\(model\)/);
  assert.match(app, /渠道未添加/);
  assert.match(app, /网关未提供/);
  assert.match(app, /exposureHint\(model\)/);
});

test("model catalog changes are rendered above the pricing metrics", () => {
  const html = read("page/app.html");
  const app = read("page/app.js");
  assert.match(html, /id="changeFeed"/);
  assert.match(html, /id="addedPanel"/);
  assert.match(html, /id="removedPanel"/);
  assert.match(html, /渠道新增模型/);
  assert.match(html, /渠道下架模型/);
  assert.match(html, /id="addedSearch"/);
  assert.match(html, /id="removedSearch"/);
  assert.match(app, /const rows = channel\.models;/);
  assert.doesNotMatch(app, /channel\.models\.slice\(0, COLLAPSED_ROWS\)/);
  assert.match(app, /function renderChanges\(\)/);
  assert.match(app, /dismiss-changes/);
  assert.ok(html.indexOf('id="changeFeed"') < html.indexOf('class="metrics"'));
});

test("the page trusts Magpie's free flag instead of treating every zero rate as free", () => {
  assert.doesNotMatch(read("page/app.js"), /model\.free\s*\|\|\s*model\.rate\s*===\s*0/);
  assert.match(read("src/magpie.js"), /typeof source\?\.free === "boolean" \? source\.free : rate === 0/);
});

test("filter and density state round-trip through the URL hash with safe defaults", () => {
  const app = read("page/app.js");
  for (const key of ["channel", "q", "rate", "sort", "hidden", "density", "img", "reason", "tools"]) {
    assert.match(app, new RegExp(`params\\.set\\("${key}"`), key);
  }
  assert.match(app, /VALID_RATES\.has\(rate\) \? rate : "all"/);
  assert.match(app, /VALID_SORTS\.has\(sort\) \? sort : "recommended"/);
  assert.match(app, /const hidden = params\.get\("hidden"\)/);
  assert.match(app, /hidden === "1" \|\| hidden === "true" \|\| hidden === "only"/);
  assert.match(app, /params\.set\("hidden", "only"\)/);
  assert.match(app, /params\.get\("density"\) === "compact"/);
  assert.match(app, /history\.replaceState/);
  assert.match(app, /window\.addEventListener\("hashchange"/);
  assert.match(app, /function validateChannel\(/);
});

test("capability filters combine supported and undeclared states with AND semantics", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  for (const id of ["capImages", "capReasoning", "capTools"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /<option value="yes">支持<\/option>/);
  assert.match(html, /<option value="no">未声明<\/option>/);
  assert.match(app, /function capabilityMatches\(model\)/);
  assert.match(app, /return checks\.every\(/);
  assert.match(app, /declared === true : declared !== true/);
  assert.match(app, /if \(!capabilityMatches\(model\)\) return false/);
  assert.match(app, /readCapability\(params\.get\("img"\)\)/);
  assert.match(app, /readCapability\(params\.get\("reason"\)\)/);
  assert.match(app, /readCapability\(params\.get\("tools"\)\)/);
  assert.match(html, /id="capabilityReset"/);
  assert.match(app, /\$\("capabilityReset"\)\.addEventListener\("click"/);
});

test("large catalogs debounce search and coalesce renders while keeping channel quick-filter", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  assert.match(app, /SEARCH_DEBOUNCE_MS = 160/);
  assert.match(app, /function scheduleSearchRender\(/);
  assert.match(app, /requestAnimationFrame\(/);
  assert.match(app, /cancelAnimationFrame\(/);
  assert.match(app, /function scheduleRender\(/);
  assert.match(html, /id="channelSearch"/);
  assert.match(app, /\$\("channelSearch"\)\.addEventListener\("input"/);
  assert.match(app, /CHANGE_PREVIEW_ROWS = 5/);
  assert.match(app, /data-action="toggle-changes"/);
});

test("change panels group channels and keep model previews bounded", () => {
  const app = read("page/app.js");
  const start = app.indexOf("  function renderChangePanel(");
  const end = app.indexOf("  function renderChanges(", start);
  assert.ok(start >= 0 && end > start, "change panel source range exists");
  const nodes = new Map();
  const node = (id) => {
    if (nodes.has(id)) return nodes.get(id);
    const value = { id, hidden: false, innerHTML: "", textContent: "", value: "", classList: { toggle() {} }, querySelector: () => ({ hidden: false }) };
    nodes.set(id, value);
    return value;
  };
  const state = { data: { meta: {} }, dismissedChanges: new Set(), expandedChanges: new Set(), closedChangeChannels: new Set(), changeViewClosures: { added: new Set(), removed: new Set() }, changeViewKeys: { added: "", removed: "" }, expandedChangeModels: new Set(), changeQueries: { added: "", removed: "" } };
  const rows = Array.from({ length: 5 }, (_, channel) => ({
    channelId: `c${channel}`,
    channelName: `Channel ${channel}`,
    models: Array.from({ length: 30 + channel }, (_, model) => ({ id: `model-${channel}-${model}` })),
  }));
  const context = { state, $: node, CHANGE_PREVIEW_ROWS: 5, CHANGE_SEARCH_ROWS: 20, esc: String, channelAvatar: () => "", changeKey: (kind, value) => kind + JSON.stringify(value) };
  vm.runInNewContext(`${app.slice(start, end)}\nglobalThis.render = renderChangePanel;`, context);
  const changes = { added: rows, addedCount: 160, addedChannels: 5, baselineReady: true };
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/<details/g) || []).length, 3);
  assert.equal((node("addedList").innerHTML.match(/model-pill/g) || []).length, 15);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 3, "preview channels are open");
  assert.match(node("addedList").innerHTML, /展开全部 2 个渠道/);
  state.changeQueries.added = "Channel 0";
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/model-pill/g) || []).length, 20);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 1, "search opens its matching channel");
  assert.match(node("addedList").innerHTML, /展开其余 10 个/);
  state.changeQueries.added = "";
  state.expandedChangeModels.add("added:c0:all");
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/model-pill/g) || []).length, 40);
  assert.match(node("addedList").innerHTML, /收起模型/, "expanded models can be collapsed again");
  state.expandedChangeModels.clear();
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/model-pill/g) || []).length, 15);
  state.closedChangeChannels.add("added:c0");
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 2, "a manually closed preview stays closed");
  state.expandedChanges.add("added");
  context.render("added", changes);
  state.changeViewClosures.added.add("c1");
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 4, "expanded-view closures survive a same-view render");
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 4, "expanded-view closures survive refresh");
  state.expandedChanges.clear();
  context.render("added", changes);
  assert.equal((node("addedList").innerHTML.match(/<details[^>]* open>/g) || []).length, 2, "leaving the expanded view clears its local closures");
  assert.doesNotMatch(app, /state\.expanded\.clear|focusExpandButton/);
});

test("hidden shortcut opens a URL-addressable recovery view with an honest zero-hidden state", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  assert.match(html, /id="hiddenShortcut"[^>]*aria-controls="results"[^>]*aria-pressed="false"/);
  assert.match(app, /state\.hiddenOnly = true;/);
  assert.match(app, /\$\("hiddenShortcut"\)\.addEventListener\("click", \(\) => \{\n\s*clearTimeout\(searchTimer\);\n\s*searchTimer = 0;\n\s*pendingSearchAnnouncement = false;/);
  assert.match(app, /state\.channel = "\*";\n\s*state\.query = "";\n\s*state\.rate = "all";\n\s*state\.sort = "recommended";\n\s*state\.capabilities = \{ images: "any", reasoning: "any", tools: "any" \};\n\s*state\.channelQuery = "";\n\s*syncControls\(\);/);
  assert.match(app, /state\.hiddenOnly \? "已隐藏模型"/);
  assert.match(app, /暂无隐藏模型/);
  assert.match(app, /返回全部模型/);
  assert.match(app, /显示 \$\{visibleModels\} \/ \$\{totalModels\} 隐藏模型/);
  assert.match(app, /state\.hiddenOnly = false;\n\s*state\.showHidden = false;/);
});

test("search Escape clears the focused query and debounced results are announced once", () => {
  const app = read("page/app.js");
  assert.match(app, /event\.key === "Escape" && event\.target === \$\("searchInput"\) && state\.query/);
  assert.match(app, /state\.query = "";\n\s*\$\("searchInput"\)\.value = "";\n\s*scheduleSearchRender\(\);/);
  assert.match(app, /pendingSearchAnnouncement = true;/);
  assert.match(app, /if \(pendingSearchAnnouncement\) \{\n\s*pendingSearchAnnouncement = false;/);
  assert.match(app, /找到 \$\{visibleModels\} 个模型/);
  assert.match(app, /没有匹配的模型。/);
});

test("loading, stale, offline and retry states keep old data and announce concise status", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  assert.match(html, /class="skeleton-card"/);
  assert.match(html, /id="liveStatus"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.doesNotMatch(html, /id="results"[^>]*aria-live=/);
  assert.match(app, /function renderSkeleton\(/);
  assert.match(app, /state\.refreshError/);
  assert.match(app, /window\.addEventListener\("offline"/);
  assert.match(app, /window\.addEventListener\("online"/);
  assert.match(app, /state\.lastSyncAt/);
  assert.match(app, /MAX_RETRIES = 5/);
  assert.match(app, /function scheduleRetry\(/);
  assert.match(app, /刷新失败，继续显示上次数据/);
});

test("modal and keyboard contracts trap focus, restore it and respect editable targets", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  assert.match(html, /id="poolModal"/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /aria-describedby="poolModalDesc"/);
  assert.match(app, /function trapFocus\(/);
  assert.match(app, /event\.key === "Escape"/);
  assert.match(app, /state\.poolReturnFocus/);
  assert.match(app, /function openPool\(name, trigger = document\.activeElement\)/);
  assert.match(app, /openPool\(pool\.dataset\.pool, pool\)/);
  assert.match(app, /focusTarget\.focus\(\{ preventScroll: true \}\)/);
  assert.match(app, /shell\.inert = true/);
  assert.match(app, /shell\.inert = false/);
  assert.match(app, /function isEditableTarget\(/);
  assert.match(app, /!isEditableTarget\(event\.target\)/);
});

test("skip link moves focus into results and the modal is capped to its narrow viewport", () => {
  const html = read("page/app.html");
  const app = read("page/app.js");
  assert.match(html, /<section id="results"[^>]*tabindex="-1"/);
  assert.match(html, /<section class="modal"[^>]*style="width:\s*min\(560px,\s*calc\(100vw - 48px\)\);"/);
  assert.match(app, /function handleSkipLinkClick\(event\)/);
  assert.match(app, /document\.querySelector\("\.skip-link"\)\?\.addEventListener\("click", handleSkipLinkClick\)/);

  const calls = [];
  const target = {
    focus: () => calls.push(["focus"]),
    scrollIntoView: (options) => calls.push(["scrollIntoView", options]),
  };
  const event = {
    currentTarget: { getAttribute: () => "#results" },
    preventDefault: () => calls.push(["preventDefault"]),
  };
  const start = app.indexOf("  function handleSkipLinkClick(");
  const end = app.indexOf("  function focusChannelButton(");
  assert.ok(start >= 0 && end > start, "skip link helper source range exists");
  const context = { $: (id) => id === "results" ? target : null };
  vm.runInNewContext(`${app.slice(start, end)}\nglobalThis.helpers = { handleSkipLinkClick };`, context);
  context.helpers.handleSkipLinkClick(event);
  assert.deepEqual(calls.slice(0, 2), [["preventDefault"], ["focus"]]);
  assert.equal(calls[2][0], "scrollIntoView");
  assert.equal(calls[2][1].block, "start");
});

test("hide and restore are optimistic, serialized, reversible and rolled back on failure", () => {
  const app = read("page/app.js");
  assert.match(app, /state\.hiddenOps/);
  assert.match(app, /state\.pending/);
  assert.match(app, /hiddenQueue = hiddenQueue\.then\(run, run\)/);
  assert.match(app, /applyHiddenLocally\(channel, model, hidden\)/);
  assert.match(app, /label: "撤销"/);
  assert.match(app, /setModelHidden\(channel, model, !hidden\)/);
  assert.match(app, /applyHiddenLocally\(channel, model, previousHidden\)/);
  assert.match(app, /操作失败，已回滚/);
  const hiddenStart = app.indexOf("  function setModelHidden(");
  const successStart = app.indexOf('state.refreshError = "";', hiddenStart);
  const successEnd = app.indexOf('toast(hidden ?', successStart);
  assert.ok(successStart >= 0 && successEnd > successStart, "successful hide source range exists");
  assert.match(app.slice(successStart, successEnd), /renderModelState\(\);\n\s*renderNotice\(\);/);
});

test("mobile density, table semantics, copy fallback and reduced motion are present", () => {
  const app = read("page/app.js");
  const html = read("page/app.html");
  const css = read("page/style.css");
  assert.match(html, /id="densityToggle"/);
  assert.match(app, /document\.documentElement\.dataset\.density/);
  assert.match(css, /html\[data-density="compact"\]/);
  assert.match(app, /role="region" aria-label="\$\{label\}模型表格，可横向滚动"/);
  assert.match(app, /<caption class="sr-only">/);
  assert.match(app, /scope="col"/);
  assert.match(app, /class="table-scroll-hint"/);
  assert.match(app, /navigator\.clipboard\?\.writeText/);
  assert.match(app, /document\.execCommand\("copy"\)/);
  assert.match(app, /复制失败，请手动选择内容/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /animation-duration: \.01ms !important/);
  assert.match(css, /\.copy-id, \.pool-chip \{[^}]*min-width: (?:40|44)px/);
  assert.match(css, /\.row-action \{ min-width: 72px;/);
  assert.match(css, /\.button \{ min-height: (?:40|44)px;/);
  assert.match(css, /\.capability-panel select, \.capability-reset[^}]*min-height: (?:40|44)px/);
});

test("empty catalogs and explicit empty channels have distinct honest states", () => {
  const app = read("page/app.js");
  assert.match(app, /channel\.empty === true/);
  assert.match(app, /暂无可用渠道/);
  assert.match(app, /目录为空/);
  assert.match(app, /该渠道已添加，但 Magpie 当前没有返回可显示的模型/);
  assert.match(app, /实际选择顺序以 Magpie 运行时为准/);
  assert.doesNotMatch(app, /pools\.slice\(0, 3\)/);
});

function loadFilterHelpers(data) {
  const app = read("page/app.js");
  const start = app.indexOf("  function compareChannelNames(");
  const end = app.indexOf("  function readCapability(");
  assert.ok(start >= 0 && end > start, "filter helper source range exists");
  const context = {
    state: {
      channel: "*",
      query: "",
      rate: "all",
      sort: "recommended",
      showHidden: false,
      hiddenOnly: false,
      capabilities: { images: "any", reasoning: "any", tools: "any" },
      data,
    },
    searchTextCache: new WeakMap(),
    channelSearchTextCache: new WeakMap(),
    channelStatsCache: new WeakMap(),
  };
  vm.runInNewContext(`${app.slice(start, end)}\nglobalThis.helpers = { filteredChannels, compareRates, lowestRateOf };`, context);
  return { state: context.state, ...context.helpers };
}

function loadHiddenHelpers(data) {
  const app = read("page/app.js");
  const start = app.indexOf("  function sameHiddenEntry(");
  const end = app.indexOf("  function applyHiddenLocally(");
  assert.ok(start >= 0 && end > start, "hidden helper source range exists");
  const context = { data };
  vm.runInNewContext(`${app.slice(start, end)}\nglobalThis.helpers = { withHidden };`, context);
  return context.helpers;
}

function loadPoolFocusHelpers() {
  const app = read("page/app.js");
  const start = app.indexOf("  function poolReturnFocusRef(");
  const end = app.indexOf("  function focusableInModal(");
  assert.ok(start >= 0 && end > start, "pool focus helper source range exists");
  const context = {};
  vm.runInNewContext(`${app.slice(start, end)}\nglobalThis.helpers = { poolReturnFocusRef, resolvePoolTrigger };`, context);
  return context.helpers;
}

test("default and name sorts order channels alphabetically in both directions", () => {
  const data = {
    channels: [
      { id: "z", label: "ZCode", models: [{ model: "z" }] },
      { id: "a", label: "Alpha", models: [{ model: "a" }] },
      { id: "b", label: "Beta", models: [{ model: "b" }] },
    ],
  };
  const helpers = loadFilterHelpers(data);
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a", "b", "z"]);
  helpers.state.sort = "name";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["z", "b", "a"]);
});

test("name sorting keeps Latin names first and orders Chinese ties deterministically", () => {
  const data = {
    channels: [
      { id: "z", label: "ZCode", models: [{ model: "z" }] },
      { id: "chinese-b", label: "百度", models: [{ model: "b" }] },
      { id: "a", label: "Alpha", models: [{ model: "a" }] },
      { id: "chinese-a", label: "阿里", models: [{ model: "c" }] },
      { id: "b", label: "Beta", models: [{ model: "d" }] },
    ],
  };
  const helpers = loadFilterHelpers(data);
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a", "b", "z", "chinese-a", "chinese-b"]);
  helpers.state.sort = "name";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["chinese-b", "chinese-a", "z", "b", "a"]);
});

test("rate sorting orders both channels and rows while unknown rates stay last", () => {
  const data = {
    channels: [
      { id: "a", name: "Alpha", label: "Alpha", models: [{ model: "a5", rate: 5 }, { model: "a0", rate: null }, { model: "a1", rate: 1 }] },
      { id: "b", name: "Beta", label: "Beta", models: [{ model: "b3", rate: 3 }, { model: "b2", rate: 2 }] },
    ],
  };
  const helpers = loadFilterHelpers(data);
  helpers.state.sort = "rate-asc";
  let channels = helpers.filteredChannels();
  assert.deepEqual(channels.map((channel) => channel.id), ["a", "b"]);
  assert.deepEqual(channels[0].models.map((model) => model.model), ["a1", "a5", "a0"]);
  assert.deepEqual(channels[1].models.map((model) => model.model), ["b2", "b3"]);
  helpers.state.sort = "rate-desc";
  channels = helpers.filteredChannels();
  assert.deepEqual(channels.map((channel) => channel.id), ["b", "a"]);
  assert.deepEqual(channels[0].models.map((model) => model.model), ["b3", "b2"]);
  assert.deepEqual(channels[1].models.map((model) => model.model), ["a5", "a1", "a0"]);
});

test("active filters suppress unrelated empty channels but the unfiltered catalog keeps them", () => {
  const data = {
    channels: [
      { id: "a", name: "Alpha", label: "Alpha", models: [{ model: "needle-model", displayName: "Needle" }] },
      { id: "b", name: "Beta", label: "Beta", models: [{ model: "other-model", displayName: "Other" }] },
      { id: "empty", name: "Empty", label: "Empty", models: [], empty: true },
      { id: "missing", name: "Missing", label: "Missing", models: [], catalogMissing: true },
    ],
  };
  const helpers = loadFilterHelpers(data);
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a", "b", "empty", "missing"]);
  helpers.state.query = "needle";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a"]);
  helpers.state.query = "not-present";
  assert.deepEqual(helpers.filteredChannels(), []);
});

test("hidden-only recovery view excludes visible models and keeps the legacy show-hidden toggle", () => {
  const data = {
    channels: [
      {
        id: "a",
        name: "Alpha",
        label: "Alpha",
        models: [
          { model: "visible", displayName: "Visible" },
          { model: "Hidden", displayName: "Hidden", hidden: true },
          { model: "hidden", displayName: "Lowercase", hidden: true },
        ],
      },
      { id: "empty", name: "Empty", label: "Empty", models: [], empty: true },
    ],
  };
  const helpers = loadFilterHelpers(data);
  assert.deepEqual(helpers.filteredChannels()[0].models.map((model) => model.model), ["visible"]);

  helpers.state.showHidden = true;
  assert.deepEqual(helpers.filteredChannels()[0].models.map((model) => model.model), ["visible", "Hidden", "hidden"]);

  helpers.state.hiddenOnly = true;
  helpers.state.showHidden = false;
  const hiddenChannels = helpers.filteredChannels();
  assert.deepEqual(hiddenChannels.map((channel) => channel.id), ["a"]);
  assert.deepEqual(hiddenChannels[0].models.map((model) => model.model), ["Hidden", "hidden"]);

  helpers.state.query = "lowercase";
  assert.deepEqual(helpers.filteredChannels()[0].models.map((model) => model.model), ["hidden"]);
  helpers.state.query = "visible";
  assert.deepEqual(helpers.filteredChannels(), []);
});

test("optimistic hidden entries match provider case-insensitively and model IDs exactly", () => {
  const data = {
    channels: [{ id: "Provider", models: [{ model: "Model" }, { model: "model" }] }],
    hiddenModels: ["provider/Model", "Provider/model", "Provider/Other"],
  };
  const { withHidden } = loadHiddenHelpers(data);
  const result = withHidden(data, "provider", "Model", true);
  assert.deepEqual(new Set(result.hiddenModels), new Set(["Provider/Model", "Provider/model", "Provider/Other"]));
  assert.equal(result.channels[0].models[0].hidden, true);
  assert.equal(result.channels[0].models[1].hidden, undefined);
  assert.doesNotMatch(read("page/app.js"), /toLowerCase\(\) !== lowerId/);
});

test("hiding preserves an ambiguous legacy bare entry instead of deleting its global meaning", () => {
  const data = {
    channels: [
      { id: "Provider", models: [{ model: "model" }] },
      { id: "Other", models: [{ model: "provider/model" }] },
    ],
    hiddenModels: ["provider/model"],
  };
  const { withHidden } = loadHiddenHelpers(data);
  const result = withHidden(data, "Provider", "model", true);
  assert.deepEqual(new Set(result.hiddenModels), new Set(["provider/model", "Provider/model"]));
});

test("restoring a legacy bare rule migrates other channels and keeps model case variants", () => {
  const bareData = {
    channels: [
      { id: "a", models: [{ model: "Shared", hidden: true }] },
      { id: "b", models: [{ model: "Shared", hidden: true }] },
    ],
    hiddenModels: ["Shared"],
  };
  const bareResult = loadHiddenHelpers(bareData).withHidden(bareData, "a", "Shared", false);
  assert.deepEqual(Array.from(bareResult.hiddenModels), ["b/Shared"]);
  assert.equal(bareResult.channels[0].models[0].hidden, false);
  assert.equal(bareResult.channels[1].models[0].hidden, true);

  const caseData = {
    channels: [{ id: "a", models: [{ model: "Model", hidden: true }, { model: "model", hidden: true }] }],
    hiddenModels: ["a/Model", "a/model"],
  };
  const caseResult = loadHiddenHelpers(caseData).withHidden(caseData, "a", "Model", false);
  assert.deepEqual(Array.from(caseResult.hiddenModels), ["a/model"]);
  assert.equal(caseResult.channels[0].models[0].hidden, false);
  assert.equal(caseResult.channels[0].models[1].hidden, true);
});

test("legacy bare restore builds the 20k-model bare id index once for all migrations", () => {
  const app = read("page/app.js");
  assert.match(app, /function safeFullId\(data, channel, model, excluded = "", bareModelIds = null\)/);
  assert.match(app, /const ids = bareModelIds \|\| new Set/);

  const channels = Array.from({ length: 500 }, (_, channelIndex) => {
    const id = `c${channelIndex}`;
    const models = [
      { model: "Shared", hidden: true },
      ...Array.from({ length: 39 }, (_, modelIndex) => ({ model: `${id}-m${modelIndex}` })),
    ];
    return { id, models };
  });
  let flatMapCalls = 0;
  channels.flatMap = function countedFlatMap(...args) {
    flatMapCalls += 1;
    return Array.prototype.flatMap.apply(this, args);
  };
  const data = { channels, hiddenModels: ["Shared"] };
  const result = loadHiddenHelpers(data).withHidden(data, "c0", "Shared", false);

  assert.equal(flatMapCalls, 1);
  assert.equal(result.hiddenModels.length, 499);
  assert.ok(result.hiddenModels.includes("c1/Shared"));
  assert.ok(result.hiddenModels.includes("c499/Shared"));
  assert.equal(result.channels[0].models[0].hidden, false);
  assert.equal(result.channels[1].models[0].hidden, true);
});

test("restoring a full entry preserves a slash-containing bare model on another channel", () => {
  const data = {
    channels: [
      { id: "A", models: [{ model: "model", hidden: true }] },
      { id: "B", models: [{ model: "A/model", hidden: true }] },
    ],
    hiddenModels: ["A/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "model", false);
  assert.deepEqual(Array.from(result.hiddenModels), ["B/A/model"]);
  assert.equal(result.channels[0].models[0].hidden, false);
  assert.equal(result.channels[1].models[0].hidden, true);
});

test("optimistic hiding uses a provider-case variant when the canonical full id collides with a bare model", () => {
  const data = {
    channels: [
      { id: "A", models: [{ model: "model" }] },
      { id: "B", models: [{ model: "A/model" }] },
    ],
    hiddenModels: [],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "model", true);
  assert.deepEqual(Array.from(result.hiddenModels), ["a/model"]);
  assert.equal(result.channels[0].models[0].hidden, true);
  assert.equal(result.channels[1].models[0].hidden, undefined);
});

test("safe full ids prefer lowercase then uppercase before a single-letter case flip", () => {
  const data = {
    channels: [
      { id: "Demo", models: [{ model: "model" }] },
      { id: "B", models: [{ model: "Demo/model" }, { model: "demo/model" }] },
    ],
    hiddenModels: [],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "Demo", "model", true);
  assert.deepEqual(Array.from(result.hiddenModels), ["DEMO/model"]);
});

test("optimistic updates return the original data when every full-id candidate collides", () => {
  const data = {
    channels: [
      { id: "123", models: [{ model: "model" }] },
      { id: "B", models: [{ model: "123/model" }] },
    ],
    hiddenModels: [],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "123", "model", true);
  assert.strictEqual(result, data);
});

test("restoring a full entry migrates slash-bearing siblings with collision-safe ids", () => {
  const data = {
    channels: [
      { id: "A", models: [{ model: "model", hidden: true }] },
      { id: "B", models: [{ model: "A/model", hidden: true }] },
      { id: "C", models: [{ model: "B/A/model" }] },
    ],
    hiddenModels: ["A/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "model", false);
  assert.deepEqual(Array.from(result.hiddenModels), ["b/A/model"]);
  assert.equal(result.channels[0].models[0].hidden, false);
  assert.equal(result.channels[1].models[0].hidden, true);
  assert.equal(result.channels[2].models[0].hidden, undefined);
});

test("restoring a legacy bare rule migrates other channels with collision-safe ids", () => {
  const data = {
    channels: [
      { id: "A", models: [{ model: "Shared", hidden: true }] },
      { id: "B", models: [{ model: "Shared", hidden: true }] },
      { id: "C", models: [{ model: "B/Shared" }] },
    ],
    hiddenModels: ["Shared"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "Shared", false);
  assert.deepEqual(Array.from(result.hiddenModels), ["b/Shared"]);
  assert.equal(result.channels[0].models[0].hidden, false);
  assert.equal(result.channels[1].models[0].hidden, true);
  assert.equal(result.channels[2].models[0].hidden, undefined);
});

test("restoring a full entry does not migrate a bare collision on the target channel", () => {
  const data = {
    channels: [{ id: "A", models: [{ model: "model", hidden: true }, { model: "A/model", hidden: true }] }],
    hiddenModels: ["A/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "model", false);
  assert.deepEqual(Array.from(result.hiddenModels), []);
  assert.equal(result.channels[0].models[0].hidden, false);
});

test("restoring a target does not require a safe full id when no migration needs one", () => {
  const data = {
    channels: [{ id: "123", models: [{ model: "model", hidden: true }, { model: "123/model", hidden: true }] }],
    hiddenModels: ["123/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "123", "model", false);
  assert.notStrictEqual(result, data);
  assert.deepEqual(Array.from(result.hiddenModels), []);
  assert.equal(result.channels[0].models[0].hidden, false);
});

test("restoring a full entry returns the original data when a sibling migration has no safe id", () => {
  const data = {
    channels: [
      { id: "A", models: [{ model: "model", hidden: true }] },
      { id: "123", models: [{ model: "A/model", hidden: true }] },
      { id: "C", models: [{ model: "123/A/model" }] },
    ],
    hiddenModels: ["A/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "A", "model", false);
  assert.strictEqual(result, data);
});

test("restoring an ambiguous legacy entry returns the original data when no preserved id is safe", () => {
  const data = {
    channels: [{ id: "123", models: [{ model: "model", hidden: true }, { model: "123/model", hidden: true }] }],
    hiddenModels: ["123/model"],
  };
  const result = loadHiddenHelpers(data).withHidden(data, "123", "123/model", false);
  assert.strictEqual(result, data);
});

test("pool modal focus survives refresh by semantic trigger identity", () => {
  const app = read("page/app.js");
  assert.match(app, /data-pool="\$\{esc\(pool\.name\)\}" data-channel="\$\{esc\(channel\.id\)\}" data-model="\$\{esc\(model\.model\)\}"/);
  assert.match(app, /state\.poolReturnFocusRef = poolReturnFocusRef\(trigger\)/);
  assert.match(app, /renderRefreshState\(\);\n\s*refreshPoolReturnFocus\(\);/);
  assert.match(app, /resolvePoolTrigger\(candidates, returnFocusRef\) \|\| \$\("searchInput"\)/);
  const refreshSource = app.slice(app.indexOf("  function refreshPoolReturnFocus("), app.indexOf("  function focusableInModal("));
  assert.doesNotMatch(refreshSource, /\.focus\(/);

  const { poolReturnFocusRef, resolvePoolTrigger } = loadPoolFocusHelpers();
  const trigger = {
    classList: { contains: (name) => name === "pool-chip" },
    dataset: { pool: "pool-a", channel: "provider", model: "Model" },
  };
  const ref = poolReturnFocusRef(trigger);
  const exact = { dataset: { pool: "pool-a", channel: "provider", model: "Model" } };
  const samePool = { dataset: { pool: "pool-a", channel: "other", model: "Other" } };
  const unrelated = { dataset: { pool: "pool-b", channel: "provider", model: "Model" } };
  assert.equal(resolvePoolTrigger([unrelated, samePool, exact], ref), exact);
  assert.equal(resolvePoolTrigger([unrelated, samePool], ref), samePool);
  assert.equal(resolvePoolTrigger([unrelated], ref), null);
  assert.equal(resolvePoolTrigger([exact], null), null);
});

test("cached search text does not leak channel names when model objects are shared", () => {
  const shared = { model: "shared-model", displayName: "Shared", routePools: [{ name: "pool" }] };
  const data = {
    channels: [
      { id: "a", name: "Alpha", label: "Alpha", models: [shared] },
      { id: "b", name: "Beta", label: "Beta", models: [shared] },
    ],
  };
  const helpers = loadFilterHelpers(data);
  helpers.state.query = "alpha";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a"]);
  helpers.state.query = "beta";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["b"]);
  helpers.state.query = "pool";
  assert.deepEqual(helpers.filteredChannels().map((channel) => channel.id), ["a", "b"]);
});

test("large catalogs reuse channel statistics and cached model search text", () => {
  const app = read("page/app.js");
  assert.match(app, /const searchTextCache = new WeakMap\(\)/);
  assert.match(app, /const channelStatsCache = new WeakMap\(\)/);
  assert.match(app, /function channelStats\(channel\)/);
  assert.match(app, /const stats = channelStats\(channel\)/);
  assert.match(app, /function modelSearchText\(model\)/);
  assert.match(app, /searchTextCache\.get\(model\)/);
  assert.match(app, /searchTextCache\.set\(model, text\)/);
});

test("hide updates preserve keyboard context and channel switching preserves expansion", () => {
  const app = read("page/app.js");
  assert.match(app, /function renderModelState\(\)/);
  assert.match(app, /function restoreModelActionFocus\(/);
  assert.match(app, /setModelHidden\(actionButton\.dataset\.channel, actionButton\.dataset\.model, actionButton\.dataset\.hidden !== "true", actionButton\)/);
  assert.match(app, /renderModelState\(\);(?:\n\s*renderNotice\(\);)?\n\s*restoreModelActionFocus\(channel, model, focusIndex\)/);
  const channelStart = app.indexOf('$("channelNav").addEventListener("click"');
  const channelEnd = app.indexOf('$("channelSearch").addEventListener("input"', channelStart);
  assert.ok(channelStart >= 0 && channelEnd > channelStart, "channel click handler source range exists");
  assert.doesNotMatch(app.slice(channelStart, channelEnd), /state\.expanded\.clear\(\)/);
  assert.match(app, /\$\("searchInput"\)\.focus\(\{ preventScroll: true \}\)/);
});

test("background refreshes avoid hidden tabs and expose busy state to both refresh controls", () => {
  const app = read("page/app.js");
  assert.match(app, /\$\("sidebarRefresh"\)\.setAttribute\("aria-busy", String\(state\.loading\)\)/);
  assert.match(app, /setInterval\(\(\) => \{\n\s*if \(!document\.hidden && navigator\.onLine !== false\) void loadData\(true\);\n\s*\}, 60000\);/);
});

test("mobile search controls expose intent and control the regions they update", () => {
  const html = read("page/app.html");
  assert.match(html, /id="channelSearch"[^>]*enterkeyhint="search"[^>]*aria-controls="channelList"/);
  assert.match(html, /id="searchInput"[^>]*enterkeyhint="search"[^>]*aria-controls="results"[^>]*aria-keyshortcuts="\/"/);
  assert.match(html, /data-channel="\*"[^>]*aria-pressed="true"/);
});