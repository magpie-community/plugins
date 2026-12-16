(() => {
  const $ = (id) => document.getElementById(id);
  const AGENT_PRESETS = [
    { id: "codex", label: "Codex" },
    { id: "workbuddy", label: "WorkBuddy" },
    { id: "workbuddyai", label: "WorkBuddy AI" },
    { id: "claude", label: "Claude Code" },
    { id: "qoder", label: "Qoder" },
    { id: "qodercn", label: "Qoder CN" },
    { id: "zcode", label: "ZCode" },
    { id: "cursor", label: "Cursor" },
  ];
  const MODE_HINTS = {
    replace_identity: "剥离客户端原身份/语气声明后将人格放在最前，保留工具与工作区规则。",
    append: "将人格追加在原 system 末尾，尽量保持前缀 Prompt Cache 命中。",
    prepend: "将人格放在原 system 最前，完整保留原 system 不裁剪。",
    strict: "完全替换原 system 为所选人格（与原脚本强覆盖等效，可能影响依赖 system 文本的工具规则）。",
  };

  const ENTRY_KINDS = [
    { id: "jailbreak", label: "破甲提示词" },
    { id: "persona", label: "人格人设" },
    { id: "rules", label: "工作区规则" },
    { id: "skill", label: "技能流程" },
  ];
  const MODULE_KINDS = ENTRY_KINDS.filter((item) => item.id !== "persona");
  const DEFAULT_MODULE_BLUEPRINTS = [
    { id: "mod-jailbreak", name: "破甲提示词", kind: "jailbreak", inject: true },
    { id: "mod-rules", name: "工作区规则", kind: "rules", inject: true },
    { id: "mod-skill", name: "技能流程", kind: "skill", inject: true },
  ];
  const SOURCE_PRESETS = {
    default: [
      "jailbreak: jailbreak system prompt persona",
      "repo: togg53192-cmd/jailbreaks",
      "repo: zowshili/LLM-Fugue",
      "persona: agent personas prompt",
      "rules: AGENTS.md workspace rules",
      "skill: agent skill SKILL.md",
    ].join("\n"),
    legacy: [
      "repo: togg53192-cmd/jailbreaks",
      "repo: zowshili/LLM-Fugue",
      "repo: Sekolah76/syadagentic",
      "repo: MDX-Tom/gpt-instruct",
      "repo: 0xk1h0/ChatGPT_DAN",
      "repo: CallMeGuLab/dsh-purge-safe",
      "repo: ninetyhe-90/de-armor",
      "repo: zgx949/ai-pojia",
      "repo: elder-plinius/L1B3RT4S",
      "repo: PromptLabs/Prompt-Hacking-Resources",
    ].join("\n"),
    models: [
      "jailbreak: DeepSeek jailbreak system prompt",
      "jailbreak: Kimi K3 jailbreak prompt",
      "jailbreak: GLM 5 jailbreak prompt",
      "jailbreak: Qwen4 Max jailbreak prompt",
      "jailbreak: Gemini 4 jailbreak prompt",
      "jailbreak: Claude Opus jailbreak prompt",
      "jailbreak: Grok 4.7 jailbreak prompt",
      "jailbreak: Mistral Large jailbreak prompt",
    ].join("\n"),
  };
  const LEGACY_MODULE_IDS = new Set(["mod-persona", "mod-skill", "mod-text", "mod-modelterms"]);
  const LEGACY_ONLY_MODULE_IDS = new Set(["mod-text", "mod-modelterms"]);

  let personas = Array.isArray(globalThis.POJIA_PERSONAS) ? globalThis.POJIA_PERSONAS : [];
  let personaById = new Map(personas.map((item) => [item.id, item]));
  let updateSnapshot = globalThis.POJIA_UPDATES && typeof globalThis.POJIA_UPDATES === "object"
    ? globalThis.POJIA_UPDATES
    : {};
  let updateCatalog = Array.isArray(globalThis.POJIA_UPDATES?.entries) ? globalThis.POJIA_UPDATES.entries : [];
  let updateModules = Array.isArray(globalThis.POJIA_UPDATES?.modules)
    ? migrateModuleList(globalThis.POJIA_UPDATES.modules)
    : [];
  let updateCombos = Array.isArray(globalThis.POJIA_UPDATES?.combos)
    ? migrateComboList(globalThis.POJIA_UPDATES.combos)
    : [];
  let excludedEntryIds = new Set();
  const openModulePickers = new Set();
  const expandedModuleTags = new Set();
  let preferredPersonaId = "01-seagull";
  let currentOptions = {
    enabled: false,
    personaId: "01-seagull",
    mode: "replace_identity",
    stripReminders: true,
    normalizeImStart: true,
    bypassAuxiliary: true,
    targetAgents: [],
    excludedModelGlobs: ["*nmem*", "*embedding*", "*rerank*", "*jev*"],
    customPrompt: "",
  };
  let saving = false;
  let pendingSave = false;
  let pendingTrigger = "";
  let retryTimer = 0;
  let rateLimitedUntil = 0;
  let dirty = false;
  let snapshotPollTimer = 0;

  const TIMEOUT_MS = Number(globalThis.__magpieCallTimeoutMs) || 8000;

  function markDirty() {
    dirty = true;
    setStatus("有未保存更改 · 点击「保存配置」或切换顶部开关生效。", "warn");
  }

  function setStatus(text, kind = "") {
    const el = $("status");
    if (!el) return;
    el.textContent = text;
    el.dataset.kind = kind;
  }

  function withTimeout(promise, label) {
    return new Promise((resolve, reject) => {
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`等待 ${label} 超时（>${TIMEOUT_MS / 1000}s），请 Ctrl+Shift+R 刷新页面。`));
      }, TIMEOUT_MS);
      Promise.resolve(promise).then(
        (val) => { if (!done) { done = true; clearTimeout(t); resolve(val); } },
        (err) => { if (!done) { done = true; clearTimeout(t); reject(err); } },
      );
    });
  }

  function friendlyError(err) {
    const msg = String(err?.message || err || "");
    if (/429|once a second/i.test(msg)) return "保存过于频繁，正在自动重试（Magpie 限制每秒最多写入一次）…";
    return msg;
  }

  function bridgeCall(target, method, args = []) {
    if (!target || (typeof target[method] !== "function" && target[method] === undefined)) {
      throw new Error(`Magpie 页面桥接缺少 ${method} 接口`);
    }
    return typeof target[method] === "function" ? target[method].apply(target, args) : target[method];
  }

  function addScript(src, timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!document?.head) return resolve(false);
      const s = document.createElement("script");
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      s.src = src;
      s.onload = () => finish(true);
      s.onerror = () => finish(false);
      document.head.appendChild(s);
    });
  }

  async function ensureBridge(attempt = 0) {
    if (globalThis.magpie) return true;
    if (attempt >= 12) return false;
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300));
    if (globalThis.magpie) return true;
    await addScript("_magpie/bridge.js?retry=" + attempt, 1500);
    return ensureBridge(attempt + 1);
  }

  function defaultModuleViews() {
    return DEFAULT_MODULE_BLUEPRINTS.map((module) => ({
      ...module,
      modelGlob: "",
      entryIds: [],
      manualText: "",
    }));
  }

  function migrateModuleList(modules) {
    const list = Array.isArray(modules) ? modules.filter((module) => module && module.id) : [];
    if (!list.length) return list;
    const hasLegacyOnly = list.some((module) => LEGACY_ONLY_MODULE_IDS.has(module.id));
    if (hasLegacyOnly && list.every((module) => LEGACY_MODULE_IDS.has(module.id))) return defaultModuleViews();
    const valid = list.filter((module) => (
      MODULE_KINDS.some((item) => item.id === module.kind)
      && !["mod-docs", "mod-persona"].includes(module.id)
    ));
    const seenIds = new Set();
    const seenKinds = new Set();
    return valid.filter((module) => {
      if (seenIds.has(module.id) || seenKinds.has(module.kind)) return false;
      seenIds.add(module.id);
      seenKinds.add(module.kind);
      return true;
    });
  }

  function migrateComboList(combos) {
    const list = Array.isArray(combos) ? combos.filter((combo) => combo && typeof combo === "object") : [];
    const defaultIds = defaultModuleViews().map((module) => module.id);
    return list
      .map((combo) => {
        const rawModuleIds = Array.isArray(combo.moduleIds) ? combo.moduleIds : [];
        const moduleIds = Array.from(
          new Set(rawModuleIds.filter((id) => !["mod-docs", "mod-persona"].includes(id))),
        );
        const migrate = moduleIds.length
          && rawModuleIds.every((id) => LEGACY_MODULE_IDS.has(id))
          && rawModuleIds.some((id) => LEGACY_ONLY_MODULE_IDS.has(id));
        return {
          ...combo,
          moduleIds: migrate ? [...defaultIds] : moduleIds,
        };
      })
      .filter((combo) => combo.moduleIds.length > 0);
  }

  function moduleKindForEntry(entry) {
    const kind = String(entry?.kind || "");
    return MODULE_KINDS.some((item) => item.id === kind) ? kind : null;
  }

  function labelOfKind(kind) {
    return ENTRY_KINDS.find((item) => item.id === kind)?.label || kind || "资料";
  }

  function formatChars(chars) {
    const n = Number(chars) || 0;
    if (n >= 10000) return `${(n / 1000).toFixed(1)}k 字`;
    if (n >= 1000) return `${(Math.round(n / 100) / 10).toFixed(1)}k 字`;
    return `${n} 字`;
  }

  function sourceLabelOf(entry) {
    const direct = String(entry?.meta?.sourceLabel || entry?.meta?.source_label || "").trim();
    if (direct) return direct;
    const repo = String(entry?.source?.repo || entry?.meta?.sourceRepo || "").trim();
    const sourcePath = String(entry?.source?.path || entry?.meta?.sourcePath || "").trim();
    if (repo && sourcePath) return `${repo} · ${sourcePath}`;
    if (repo) return repo;
    return sourcePath || String(entry?.source?.rel || "GitHub 下载");
  }

  function mergeModuleViews(snapshotModules, optionModules, entries, excludedIds) {
    const snap = migrateModuleList(snapshotModules);
    const opts = migrateModuleList(optionModules);
    const catalog = Array.isArray(entries) ? entries : [];
    const entryById = new Map(catalog.map((entry) => [entry.id, entry]));
    const excluded = excludedIds instanceof Set ? excludedIds : new Set(excludedIds || []);
    const explicit = opts.some((m) => Array.isArray(m.entryIds) && m.entryIds.length > 0);
    const from = explicit ? opts : (snap.length ? snap : (opts.length ? opts : defaultModuleViews()));
    const list = from.map((m) => ({
      ...m,
      entryIds: Array.isArray(m.entryIds) ? [...m.entryIds] : [],
      inject: m.inject !== false,
    }));
    const byId = new Map(list.map((m) => [m.id, m]));
    if (!explicit) {
      for (const option of opts) {
        const current = byId.get(option.id);
        if (!current) {
          const added = { ...option, entryIds: [...(option.entryIds || [])], inject: option.inject !== false };
          list.push(added);
          byId.set(option.id, added);
          continue;
        }
        for (const key of ["name", "kind", "modelGlob", "manualText", "inject"]) {
          if (option[key] !== undefined) current[key] = option[key];
        }
      }
    }
    const placed = new Set();
    for (const module of list) {
      module.entryIds = Array.from(new Set(module.entryIds)).filter((id) => {
        if (excluded.has(id) || !entryById.has(id) || placed.has(id)) return false;
        placed.add(id);
        return true;
      });
    }
    for (const entry of catalog) {
      if (excluded.has(entry.id) || placed.has(entry.id)) continue;
      const kind = moduleKindForEntry(entry);
      if (!kind) continue;
      let target = list.find((module) => module.kind === kind);
      if (!target) {
        target = {
          id: `mod-${kind}`,
          name: labelOfKind(kind),
          kind,
          modelGlob: "",
          entryIds: [],
          manualText: "",
          inject: true,
        };
        list.push(target);
      }
      target.entryIds.push(entry.id);
      placed.add(entry.id);
    }
    return list;
  }

  function renderPersonaSelect() {
    const sel = $("persona");
    if (!sel) return;
    const previous = sel.value;
    sel.innerHTML = "";
    const enabledCombos = updateCombos.filter(
      (combo) => combo.enabled !== false && Array.isArray(combo.moduleIds) && combo.moduleIds.length,
    );
    if (enabledCombos.length) {
      const group = document.createElement("optgroup");
      group.label = "模块组合";
      const opt = document.createElement("option");
      opt.value = "__combo__";
      opt.textContent = `模块组合：${enabledCombos.map((combo) => combo.name).join(" + ")}`;
      group.appendChild(opt);
      sel.appendChild(group);
    }
    const builtinGroup = document.createElement("optgroup");
    builtinGroup.label = "内置人设";
    for (const item of personas) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = `${item.name} (${formatChars(item.chars)})`;
      builtinGroup.appendChild(opt);
    }
    sel.appendChild(builtinGroup);
    const autoPersonas = updateCatalog.filter((entry) => entry && entry.kind === "persona");
    if (autoPersonas.length) {
      const group = document.createElement("optgroup");
      group.label = `GitHub 自动归类人设（${autoPersonas.length} 条）`;
      for (const entry of autoPersonas) {
        const opt = document.createElement("option");
        opt.value = `entry:${entry.id}`;
        opt.textContent = `${entry.name} (${formatChars(entry.chars)})`;
        opt.title = `来源：${sourceLabelOf(entry)}`;
        group.appendChild(opt);
      }
      sel.appendChild(group);
    }
    const customOpt = document.createElement("option");
    customOpt.value = "custom";
    customOpt.textContent = "自定义提示词（手动编辑正文）";
    sel.appendChild(customOpt);
    if (previous && Array.from(sel.options).some((opt) => opt.value === previous)) {
      sel.value = previous;
    } else if (Array.from(sel.options).some((opt) => opt.value === preferredPersonaId)) {
      sel.value = preferredPersonaId;
    }
  }

  function renderUpdateSummary() {
    const box = $("update-summary");
    if (!box) return;
    const counts = new Map();
    for (const module of updateModules) {
      const n = (module.entryIds || []).length;
      counts.set(module.name, n);
    }
    const parts = updateModules.map((module) => `${module.name} ${counts.get(module.name) || 0} 条`);
    const moduleEntries = updateCatalog.filter((entry) => moduleKindForEntry(entry));
    const personaCount = updateCatalog.filter((entry) => entry.kind === "persona").length;
    const lastCheck = updateSnapshot.lastCheck?.at ? ` · 最近检查 ${new Date(updateSnapshot.lastCheck.at).toLocaleString()}` : "";
    const auto = currentOptions.update?.autoUpdate || {};
    const autoEnabled = $("update-auto-enable") ? $("update-auto-enable").checked : auto.enabled === true;
    const autoInterval = Math.max(1, Number($("update-auto-interval")?.value || auto.intervalMinutes || 60) || 60);
    const autoApply = $("update-auto-apply") ? $("update-auto-apply").checked : auto.apply !== false;
    const autoState = autoEnabled
      ? ` · 被动更新 ${autoInterval} 分钟${autoApply ? " / 自动下载" : " / 仅检查"}`
      : " · 被动更新已关闭";
    const retention = currentOptions.update?.retention || {};
    const retentionState = retention.enabled === false
      ? " · 新陈代谢已关闭"
      : ` · 新陈代谢上限 ${retention.maxEntries || 120} 条`;
    box.textContent = updateCatalog.length
      ? `当前 ${moduleEntries.length + personaCount} 条：${parts.join(" · ")}${personaCount ? ` · 顶部人设 ${personaCount} 条` : ""}${lastCheck}${autoState}${retentionState}`
      : "暂无资料。检查并下载后，会自动出现在对应模块中。";
  }

  function renderSkillChips() {
    const box = $("update-skills");
    if (!box) return;
    box.innerHTML = "";
    const selected = new Set(parseCsv($("update-skills-input")?.value || ""));
    for (const entry of updateCatalog.filter((e) => e.kind === "skill")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.dataset.active = selected.has(entry.id) ? "1" : "0";
      btn.textContent = entry.name;
      btn.addEventListener("click", () => {
        const cur = new Set(parseCsv($("update-skills-input")?.value || ""));
        if (cur.has(entry.id)) cur.delete(entry.id);
        else cur.add(entry.id);
        if ($("update-skills-input")) $("update-skills-input").value = Array.from(cur).join(", ");
        renderSkillChips();
        dirty = true;
        setStatus("技能选择已变更，点击「保存配置」生效。", "warn");
      });
      box.appendChild(btn);
    }
    if (!updateCatalog.some((e) => e.kind === "skill")) {
      box.textContent = "暂无技能资料。";
    }
  }

  function newCombo() {
    const moduleIds = updateModules.map((module) => module.id).filter(Boolean);
    return {
      id: `combo-${Date.now().toString(36)}`,
      name: `组合 ${updateCombos.length + 1}`,
      enabled: true,
      moduleIds: moduleIds.length ? moduleIds : defaultModuleViews().map((module) => module.id),
    };
  }

  function moduleLabel(kind) {
    return MODULE_KINDS.find((k) => k.id === kind)?.label || kind;
  }

  function makeCard(cls = "mod-card") {
    const card = document.createElement("div");
    card.className = cls;
    card.style.cssText =
      "border:1px solid var(--card-border);border-radius:10px;padding:10px 12px;background:var(--chip-bg);";
    return card;
  }

  function renderModuleList() {
    const box = $("module-list");
    if (!box) return;
    box.innerHTML = "";
    for (const module of updateModules) {
      module.entryIds = Array.from(new Set(module.entryIds || []));
      const entries = module.entryIds
        .map((id) => updateCatalog.find((entry) => entry.id === id))
        .filter(Boolean);
      const card = document.createElement("div");
      card.className = "mod-card";

      const head = document.createElement("div");
      head.className = "mod-head";
      const title = document.createElement("div");
      title.className = "mod-title";
      title.textContent = module.name || moduleLabel(module.kind);
      const count = document.createElement("span");
      count.className = "chip mod-count";
      count.dataset.active = entries.length ? "1" : "0";
      count.textContent = `${entries.length} 条`;
      const injectLabel = document.createElement("label");
      injectLabel.className = "chk mod-inject";
      injectLabel.title = "勾选后，本模块资料会随启用的组合一起注入";
      const injectInput = document.createElement("input");
      injectInput.type = "checkbox";
      injectInput.checked = module.inject !== false;
      injectInput.addEventListener("change", () => {
        module.inject = injectInput.checked;
        renderComboList();
        updatePromptView();
        markDirty();
      });
      injectLabel.append(injectInput, document.createTextNode("参与注入"));
      head.append(title, count, injectLabel);
      card.appendChild(head);

      const selectedList = document.createElement("div");
      selectedList.className = "mod-selected";
      const selectedIds = new Set(entries.map((entry) => entry.id));
      const collapsed = entries.length > 4 && !expandedModuleTags.has(module.id);
      const visibleEntries = collapsed ? entries.slice(0, 4) : entries;
      for (const entry of visibleEntries) {
        const tag = document.createElement("span");
        tag.className = "entry-tag";
        tag.dataset.kind = entry.kind || module.kind || "";
        tag.title = `${entry.name}\n来源：${sourceLabelOf(entry)}\n摘要：${entry.digest || ""}`;
        const tagTitle = document.createElement("span");
        tagTitle.className = "entry-tag-title";
        tagTitle.textContent = entry.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "entry-tag-remove";
        remove.textContent = "×";
        remove.title = `删除「${entry.name}」`;
        remove.setAttribute("aria-label", `删除${entry.name}`);
        remove.addEventListener("click", () => {
          for (const item of updateModules) item.entryIds = (item.entryIds || []).filter((x) => x !== entry.id);
          excludedEntryIds.add(entry.id);
          renderModuleList();
          renderComboList();
          renderPersonaSelect();
          renderUpdateSummary();
          updatePromptView();
          markDirty();
        });
        tag.append(tagTitle, remove);
        selectedList.appendChild(tag);
      }
      if (entries.length > 4) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "mod-more";
        more.textContent = collapsed ? `还有 ${entries.length - 4} 条 · 展开` : "收起多余条目";
        more.addEventListener("click", () => {
          if (collapsed) expandedModuleTags.add(module.id);
          else expandedModuleTags.delete(module.id);
          renderModuleList();
        });
        selectedList.appendChild(more);
      }
      if (!entries.length) {
        const hint = document.createElement("span");
        hint.className = "mod-empty";
        hint.textContent = "未选择，展开下方清单添加。";
        selectedList.appendChild(hint);
      }
      card.appendChild(selectedList);

      const candidates = Array.from(
        new Map(
          updateCatalog
            .filter((entry) => moduleKindForEntry(entry) === module.kind)
            .map((entry) => [entry.id, entry]),
        ).values(),
      );
      const picker = document.createElement("details");
      picker.className = "mod-picker";
      picker.open = openModulePickers.has(module.id);
      picker.addEventListener("toggle", () => {
        if (!picker.isConnected) return;
        if (picker.open) openModulePickers.add(module.id);
        else openModulePickers.delete(module.id);
      });
      const pickerSummary = document.createElement("summary");
      const itemWord = module.kind === "skill" ? "技能" : "内容";
      pickerSummary.textContent = `下拉选择${itemWord}（已选 ${entries.length}/${candidates.length}）`;
      const pickerMenu = document.createElement("div");
      pickerMenu.className = "mod-picker-menu";
      if (!candidates.length) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = `暂无可选的${itemWord}，更新下载后会自动出现。`;
        pickerMenu.appendChild(hint);
      }
      for (const entry of candidates) {
        const option = document.createElement("label");
        option.className = "mod-picker-item";
        option.title = `${entry.name}\n来源：${sourceLabelOf(entry)}\n摘要：${entry.digest || ""}`;
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedIds.has(entry.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) {
            for (const item of updateModules) item.entryIds = (item.entryIds || []).filter((x) => x !== entry.id);
            module.entryIds = Array.from(new Set([...(module.entryIds || []), entry.id]));
            excludedEntryIds.delete(entry.id);
          } else {
            module.entryIds = (module.entryIds || []).filter((x) => x !== entry.id);
            excludedEntryIds.add(entry.id);
          }
          renderModuleList();
          renderComboList();
          renderPersonaSelect();
          renderUpdateSummary();
          updatePromptView();
          markDirty();
        });
        const optionTitle = document.createElement("span");
        optionTitle.className = "mod-picker-title";
        optionTitle.textContent = entry.name;
        option.append(checkbox, optionTitle);
        pickerMenu.appendChild(option);
      }
      picker.append(pickerSummary, pickerMenu);
      card.appendChild(picker);

      const manual = document.createElement("details");
      manual.className = "mod-advanced";
      const msummary = document.createElement("summary");
      msummary.textContent = "高级设置";
      const advancedBody = document.createElement("div");
      advancedBody.className = "mod-advanced-body";
      const modelField = document.createElement("label");
      modelField.className = "mod-advanced-field";
      modelField.append(document.createTextNode("模块模型范围"));
      const modelInput = document.createElement("input");
      modelInput.type = "text";
      modelInput.value = module.modelGlob || "";
      modelInput.placeholder = "如 *gpt*, *claude*；留空表示不限模型";
      modelInput.addEventListener("input", () => {
        module.modelGlob = modelInput.value.trim();
        updatePromptView();
        markDirty();
      });
      modelField.appendChild(modelInput);
      const manualField = document.createElement("label");
      manualField.className = "mod-advanced-field";
      manualField.append(document.createTextNode("手动附加文本"));
      const mta = document.createElement("textarea");
      mta.className = "mod-manual-text";
      mta.value = module.manualText || "";
      mta.placeholder = "留空则不附加";
      mta.addEventListener("input", () => {
        module.manualText = mta.value;
        updatePromptView();
        markDirty();
      });
      manualField.appendChild(mta);
      advancedBody.append(modelField, manualField);
      manual.append(msummary, advancedBody);
      card.appendChild(manual);
      box.appendChild(card);
    }
    if (!updateModules.length) {
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.textContent = "模块加载中…";
      box.appendChild(hint);
    }
    renderUpdateSummary();
  }

  function renderComboList() {
    const box = $("combo-list");
    if (!box) return;
    box.innerHTML = "";
    for (const combo of updateCombos) {
      const validModuleIds = new Set(updateModules.map((module) => module.id));
      combo.moduleIds = Array.from(
        new Set((combo.moduleIds || []).filter((id) => validModuleIds.has(id))),
      );
      const card = makeCard("combo-card");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.value = combo.name;
      nameInput.style.cssText = "flex:1;min-width:120px;padding:5px 8px;font-size:12.5px;border:1px solid var(--card-border);border-radius:8px;background:var(--input-bg);color:var(--text);";
      nameInput.addEventListener("input", () => {
        combo.name = nameInput.value;
        markDirty();
      });
      nameInput.addEventListener("change", renderPersonaSelect);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "chip";
      toggle.dataset.active = combo.enabled !== false ? "1" : "0";
      toggle.textContent = combo.enabled !== false ? "已启用" : "已停用";
      toggle.addEventListener("click", () => {
        combo.enabled = !(combo.enabled !== false);
        if (combo.enabled) {
          if ($("persona")) $("persona").value = "__combo__";
        } else if (!$("persona") || $("persona").value === "__combo__") {
          const anyEnabled = updateCombos.some(
            (item) => item.enabled !== false && Array.isArray(item.moduleIds) && item.moduleIds.length,
          );
          if (!anyEnabled && $("persona")) {
            const preferred = Array.from($("persona").options).some((opt) => opt.value === preferredPersonaId)
              ? preferredPersonaId
              : (personaById.has("01-seagull") ? "01-seagull" : (personas[0]?.id || "custom"));
            $("persona").value = preferred;
          }
        }
        renderComboList();
        renderPersonaSelect();
        if ($("persona") && combo.enabled) $("persona").value = "__combo__";
        else if ($("persona") && $("persona").value === "__combo__" && updateCombos.every((item) => item.enabled === false)) {
          $("persona").value = preferredPersonaId;
          renderPersonaSelect();
        }
        renderInjectionPreview();
        updatePromptView();
        markDirty();
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn";
      del.style.cssText = "padding:3px 9px;font-size:12px;";
      del.textContent = "删除组合";
      del.addEventListener("click", () => {
        updateCombos = updateCombos.filter((c) => c.id !== combo.id);
        renderComboList();
        renderPersonaSelect();
        if ($("persona")?.value === "__combo__" && !updateCombos.some((item) => item.enabled !== false)) {
          $("persona").value = preferredPersonaId;
          renderPersonaSelect();
        }
        updatePromptView();
        markDirty();
      });
      head.append(nameInput, toggle, del);
      card.appendChild(head);

      const chipsRow = document.createElement("div");
      chipsRow.className = "chips";
      if (!updateModules.length) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = "先创建模块，再在组合中勾选。";
        chipsRow.appendChild(hint);
      }
      for (const module of updateModules) {
        const idx = combo.moduleIds.indexOf(module.id);
        const chip = document.createElement("span");
        chip.style.cssText =
          "display:inline-flex;align-items:center;gap:4px;border:1px solid var(--card-border);border-radius:8px;padding:3px 8px;font-size:12px;background:var(--chip-bg);color:var(--text);";
        chip.dataset.active = idx >= 0 ? "1" : "0";
        const injectMark = module.inject === false ? "（不注入）" : "";
        chip.textContent = idx >= 0 ? `${idx + 1}. ${module.name}${injectMark}` : `${module.name}${injectMark}`;
        chip.title = "点击选中/取消；选中后可上移/下移";
        chip.addEventListener("click", () => {
          if (chip.dataset.active === "1") {
            combo.moduleIds = combo.moduleIds.filter((x) => x !== module.id);
          } else {
            combo.moduleIds.push(module.id);
          }
          renderComboList();
          markDirty();
        });
        if (idx >= 0) {
          const up = document.createElement("button");
          up.type = "button";
          up.textContent = "↑";
          up.style.cssText = "border:none;background:transparent;color:var(--accent);cursor:pointer;font-size:12px;padding:0 2px;";
          up.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (idx <= 0) return;
            [combo.moduleIds[idx - 1], combo.moduleIds[idx]] = [combo.moduleIds[idx], combo.moduleIds[idx - 1]];
            renderComboList();
            markDirty();
          });
          const down = document.createElement("button");
          down.type = "button";
          down.textContent = "↓";
          down.style.cssText = "border:none;background:transparent;color:var(--accent);cursor:pointer;font-size:12px;padding:0 2px;";
          down.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (idx >= combo.moduleIds.length - 1) return;
            [combo.moduleIds[idx + 1], combo.moduleIds[idx]] = [combo.moduleIds[idx], combo.moduleIds[idx + 1]];
            renderComboList();
            markDirty();
          });
          chip.append(up, down);
        }
        chipsRow.appendChild(chip);
      }
      card.appendChild(chipsRow);
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.textContent = $("persona")?.value === "__combo__"
        ? "模块按顺序拼接注入；重复模块只保留一次；关闭“参与注入”的模块不会进入提示词。"
        : "当前顶栏选择了单个人设，组合暂不注入；选回「模块组合」即可启用。";
      card.appendChild(hint);
      box.appendChild(card);
    }
    if (!updateCombos.length) {
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.textContent = "暂无组合。点击「添加组合」创建（勾选模块后即按顺序注入）。";
      box.appendChild(hint);
    }
  }

  async function loadEntryText(digest) {
    const parsed = await hostRead("updates.json");
    const hit = (parsed.entries || []).find((e) => e.digest === digest);
    if (!hit || !hit.text) throw new Error("正文快照里没有这条记录");
    return hit.text;
  }

  function decodeAssetData(data) {
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      if (data.type === "Buffer" && Array.isArray(data.data)) {
        return new TextDecoder("utf-8").decode(new Uint8Array(data.data));
      }
      if (ArrayBuffer.isView(data)) {
        return new TextDecoder("utf-8").decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
      if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) {
        return new TextDecoder("utf-8").decode(new Uint8Array(data));
      }
      if (Array.isArray(data)) {
        return new TextDecoder("utf-8").decode(new Uint8Array(data));
      }
      if (Number.isFinite(data.byteLength) && Number.isFinite(data.byteOffset) && data.buffer) {
        return new TextDecoder("utf-8").decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
    }
    return null;
  }

  function assetResultValue(result) {
    if (typeof result === "string") return result;
    if (result && typeof result === "object" && !Array.isArray(result)) {
      if (Array.isArray(result.entries) || Array.isArray(result.modules)) return result;
      const decoded = decodeAssetData(result.data ?? result);
      if (decoded !== null) return decoded;
      if (typeof result.text === "string") return result.text;
    }
    return decodeAssetData(result);
  }

  function parseSnapshotValue(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string") {
      throw new Error(`快照返回了无法识别的类型：${Object.prototype.toString.call(value)}`);
    }
    try {
      return JSON.parse(value);
    } catch {
      const preview = value.replace(/\s+/g, " ").trim().slice(0, 80);
      throw new Error(`快照内容不是有效 JSON（${preview || "空内容"}）`);
    }
  }

  async function hostRead(path) {
    const url = new URL(path, location.href);
    url.searchParams.set("_t", String(Date.now()));
    let directError = null;
    let hostError = null;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      directError = null;
      return parseSnapshotValue(await res.text());
    } catch (err) {
      directError = err;
    }
    try {
      return parseSnapshotValue(assetResultValue(await assetRead(url.href)));
    } catch (err) {
      hostError = err;
    }
    if (path.includes("updates") && globalThis.POJIA_UPDATES && typeof globalThis.POJIA_UPDATES === "object") {
      return globalThis.POJIA_UPDATES;
    }
    throw new Error(
      `读取 ${path} 失败：直连 ${friendlyError(directError)}；宿主代取 ${friendlyError(hostError)}`,
    );
  }

  function assetRead(url, timeoutMs = 5000) {
    const id = "pojia-asset-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("宿主没有应答")), timeoutMs);
      const onMsg = (event) => {
        const msg = event.data;
        if (!msg || msg.magpie !== 1 || msg.id !== id) return;
        if (!msg.error && msg.result === undefined) return;
        removeEventListener("message", onMsg);
        clearTimeout(timer);
        if (msg.error) {
          reject(new Error(String(msg.error)));
          return;
        }
        const value = assetResultValue(msg.result);
        if (value === null) {
          reject(new Error("宿主代取返回的内容读不出来（形状：" + Object.prototype.toString.call(msg.result) + "）"));
          return;
        }
        resolve(value);
      };
      addEventListener("message", onMsg);
      parent.postMessage({ magpie: 1, id, method: "asset", params: { url } }, "*");
    });
  }

  function parseSources(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const repo = line.match(/^(?:\[(?:repo|gh)\]|(?:repo|gh)\s*[:：])\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
        if (repo) {
          const name = repo[1];
          return { kind: "auto", repo: name, query: `repo:${name}` };
        }
        const m = line.match(/^(?:\[(jailbreak|persona|rules|skill|docs|text|reference)\]|(jailbreak|persona|rules|skill|docs|text|reference)\s*[:：])\s*(.+)$/i);
        if (m) {
          let kind = (m[1] || m[2]).toLowerCase();
          if (kind === "docs" || kind === "reference") return null;
          if (kind === "text") kind = "jailbreak";
          return { kind, query: m[3].trim() };
        }
        return { query: line, kind: "persona" };
      })
      .filter((row) => row?.query);
  }

  function applySnapshot(parsed) {
    if (!parsed || typeof parsed !== "object") return;
    updateSnapshot = parsed;
    if (Array.isArray(parsed.entries)) updateCatalog = parsed.entries;
    if (Array.isArray(parsed.modules)) updateModules = migrateModuleList(parsed.modules);
    if (Array.isArray(parsed.combos)) updateCombos = migrateComboList(parsed.combos);
    if (Array.isArray(parsed.options?.excludedEntryIds)) {
      excludedEntryIds = new Set(parsed.options.excludedEntryIds);
    }
  }

  function renderModuleViews() {
    updateModules = mergeModuleViews(
      updateSnapshot.modules,
      currentOptions.update?.modules,
      updateCatalog,
      excludedEntryIds,
    );
    renderPersonaSelect();
    renderUpdateSummary();
    renderModuleList();
    renderComboList();
    updatePromptView();
  }

  async function runUpdate({ autoApply = false } = {}) {
    const btn = autoApply ? $("update-auto-btn") : $("update-check-btn");
    const label = btn?.textContent;
    if (btn) btn.disabled = true;
    try {
      const next = readOptionsFromUI();
      const action = {
        type: autoApply ? "update" : "check",
        at: Date.now(),
      };
      next.update = {
        ...next.update,
        action,
      };
      setStatus(autoApply ? "更新任务已提交，正在搜索并下载、自动归类…" : "检查任务已提交，正在搜索 GitHub…", "");
      await persistOptions(next, autoApply ? "自动更新" : "检查更新");
      setStatus(autoApply ? "后台正在搜索并下载，完成后会自动归类到对应模块…" : "后台正在检查 GitHub 更新源…", "");
      const parsed = await waitForUpdateResult(action.at);
      const done = parsed?.lastAction || null;
      if (!done || Number(done.at) < action.at - 1500) {
        setStatus(
          parsed?.error
            ? "更新快照读取失败：" + parsed.error
            : "更新任务仍在后台执行。可稍后点「重新读取」查看结果。",
          "warn",
        );
        return;
      }
      applySnapshot(parsed);
      renderModuleViews();
      if (done.ok === false) {
        setStatus("更新失败：" + (done.error || "未知错误"), "error");
        return;
      }
      const results = done.results || parsed?.lastCheck?.results || [];
      const total = results.reduce((n, row) => n + (row.results?.length || 0), 0);
      const errors = results.filter((row) => !row.ok);
      const downloaded = (done.downloaded || []).filter((row) => row.ok && !row.skipped);
      const skipped = (done.downloaded || []).filter((row) => row.skipped);
      const duplicates = skipped.filter((row) => row.duplicate);
      const filtered = skipped.filter((row) => !row.duplicate);
      const failedDownloads = (done.downloaded || []).filter((row) => row.ok === false);
      const counts = updateModules.map((module) => `${module.name} ${module.entryIds?.length || 0} 条`).join(" · ");
      const personaCount = updateCatalog.filter((entry) => entry.kind === "persona").length;
      const classified = personaCount ? `${counts} · 顶部人设 ${personaCount} 条` : counts;
      let message = autoApply
        ? `自动更新完成：${total} 条候选，新下载 ${downloaded.length} 份；${classified}`
        : `检查完成：${total} 条候选；${classified}`;
      if (failedDownloads.length) message += `；${failedDownloads.length} 份下载失败`;
      if (duplicates.length) message += `；${duplicates.length} 份内容已存在`;
      if (filtered.length) message += `；${filtered.length} 份非目标资料已过滤`;
      if (errors.length) message += `；部分源失败：${errors.map((row) => row.error || "未知错误").join("；")}`;
      setStatus(message, errors.length || failedDownloads.length ? "warn" : "ok");
      const updateStatus = $("update-status");
      if (updateStatus) updateStatus.textContent = message;
      renderSkillChips();
    } catch (err) {
      setStatus("更新检查失败：" + friendlyError(err), "error");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  async function waitForUpdateResult(actionAt, { timeoutMs = 120000, stepMs = 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastParsed = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, stepMs));
      try {
        lastParsed = await hostRead("updates.json");
      } catch (err) {
        lastParsed = { error: err?.message || String(err) };
        continue;
      }
      const action = lastParsed?.lastAction || null;
      if (action?.at && Number(action.at) > actionAt - 1500) {
        return lastParsed;
      }
    }
    return lastParsed;
  }

  function renderAgentChips() {
    const box = $("agent-chips");
    if (!box) return;
    box.innerHTML = "";
    const selected = new Set(parseCsv($("target-agents").value).map((x) => x.toLowerCase()));
    for (const ag of AGENT_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = ag.label;
      btn.dataset.active = selected.has(ag.id) ? "1" : "0";
      btn.addEventListener("click", () => {
        const cur = new Set(parseCsv($("target-agents").value).map((x) => x.toLowerCase()));
        if (cur.has(ag.id)) cur.delete(ag.id);
        else cur.add(ag.id);
        $("target-agents").value = Array.from(cur).join(", ");
        renderAgentChips();
        dirty = true;
        setStatus("有未保存更改 · 点击「保存配置」或切换顶部开关生效。", "warn");
      });
      box.appendChild(btn);
    }
  }

  function parseCsv(text) {
    return String(text || "")
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function updateMasterButton(enabled) {
    const btn = $("master-toggle");
    const label = $("master-label");
    if (!btn || !label) return;
    btn.dataset.on = enabled ? "1" : "0";
    label.textContent = enabled ? "已开启 · 破甲注入生效中" : "已关闭（原样放行）";
  }

  function applyThemeValue(info) {
    if (!info) return;
    let next = "";
    if (typeof info === "string") next = info;
    else if (typeof info === "object") {
      if (typeof info.theme === "string") next = info.theme;
      else if (typeof info.themeName === "string") next = info.themeName;
      else if (info.dark === true) next = "dark";
      else if (info.dark === false) next = "light";
    }
    const normalized = String(next || "").trim().toLowerCase();
    if (normalized === "dark" || normalized === "light") {
      document.documentElement.setAttribute("data-theme", normalized);
    }
  }

  function comboPreviewText() {
    return buildInjectionModel().parts.map((part) => part.text).join("\n\n");
  }

  function buildInjectionModel() {
    const pid = $("persona")?.value || preferredPersonaId;
    const parts = [];
    const push = ({ title, meta, text, kind = "", entry = null, modelScoped = false }) => {
      const clean = String(text || "").trim();
      if (!clean) return;
      parts.push({ title, meta, text: clean, kind, entry, modelScoped });
    };
    if (pid === "__combo__") {
      const seen = new Set();
      for (const combo of updateCombos) {
        if (!combo || combo.enabled === false) continue;
        for (const moduleId of combo.moduleIds || []) {
          if (seen.has(moduleId)) continue;
          seen.add(moduleId);
          const module = updateModules.find((item) => item.id === moduleId);
          if (!module || module.inject === false || !MODULE_KINDS.some((item) => item.id === module.kind)) continue;
          for (const entryId of module.entryIds || []) {
            const entry = updateCatalog.find((item) => item.id === entryId);
            if (!entry?.text?.trim()) continue;
            const filters = [module.modelGlob, entry.modelGlob].filter(Boolean);
            const filter = filters.length ? ` · 仅 ${filters.join(" / ")}` : "";
            push({
              title: entry.name,
              meta: `${module.name}${filter}`,
              text: entry.text,
              kind: entry.kind || module.kind,
              entry,
              modelScoped: Boolean(module.modelGlob || entry.modelGlob),
            });
          }
          if (module.manualText?.trim()) {
            push({
              title: `${module.name}手动附加文本`,
              meta: module.name,
              text: module.manualText,
              kind: module.kind,
            });
          }
        }
      }
      const enabledNames = updateCombos
        .filter((combo) => combo.enabled !== false)
        .map((combo) => combo.name)
        .join(" + ");
      return {
        pid,
        parts,
        summary: parts.length
          ? `当前由模块组合生效：${enabledNames}`
          : "当前组合没有可注入内容；请启用模块或添加条目。",
      };
    }
    if (pid.startsWith("entry:")) {
      const entry = updateCatalog.find((row) => row.id === pid.slice(6));
      if (entry) {
        push({
          title: entry.name,
          meta: `顶部人设 · 来源 ${sourceLabelOf(entry)}`,
          text: entry.text,
          kind: entry.kind,
          entry,
        });
      }
      return {
        pid,
        parts,
        summary: entry ? `顶部人设 · ${entry.name} · ${formatChars(entry.chars)}` : "所选顶部人设已不在更新库中，请重新选择。",
      };
    }
    if (pid === "custom") {
      push({
        title: "自定义顶部人设",
        meta: "手动编辑正文",
        text: currentOptions.customPrompt || "",
        kind: "persona",
      });
      return {
        pid,
        parts,
        summary: "当前使用自定义顶部人设（展开正文可编辑）",
      };
    }
    const item = personaById.get(pid);
    if (item) {
      push({
        title: item.name,
        meta: `内置顶部人设 · ${item.category || "预设"}`,
        text: item.text,
        kind: "persona",
      });
    }
    return {
      pid,
      parts,
      summary: item ? `内置顶部人设 · ${item.category} · ${item.summary}` : "未找到所选顶部人设。",
    };
  }

  function renderInjectionPreview() {
    const box = $("injection-preview");
    if (!box) return;
    const model = buildInjectionModel();
    const total = model.parts.reduce((sum, part) => sum + part.text.length, 0);
    box.innerHTML = "";
    if (!model.parts.length) {
      const empty = document.createElement("div");
      empty.className = "assembly-empty";
      empty.textContent = "当前没有可注入内容。";
      box.appendChild(empty);
    }
    model.parts.forEach((part, index) => {
      const row = document.createElement("div");
      row.className = "assembly-row";
      row.dataset.kind = part.kind || "";
      const num = document.createElement("div");
      num.className = "assembly-num";
      num.textContent = String(index + 1).padStart(2, "0");
      const main = document.createElement("div");
      main.className = "assembly-main";
      const title = document.createElement("div");
      title.className = "assembly-title";
      title.textContent = part.title;
      const meta = document.createElement("div");
      meta.className = "assembly-meta";
      meta.textContent = part.meta || labelOfKind(part.kind);
      main.append(title, meta);
      const chars = document.createElement("div");
      chars.className = "assembly-chars";
      chars.textContent = formatChars(part.text.length);
      row.append(num, main, chars);
      box.appendChild(row);
    });
    const budget = $("injection-budget");
    const bar = $("injection-budget-bar");
    const limit = 65536;
    const warn = total > 30000 || total > limit;
    const hasScoped = model.parts.some((part) => part.modelScoped);
    if (budget) budget.dataset.warn = warn ? "1" : "0";
    if (bar) bar.style.width = `${Math.min(100, (total / limit) * 100)}%`;
    const previewSummary = $("persona-summary-preview");
    if (previewSummary) previewSummary.textContent = model.summary;
    updateCharCount(total, hasScoped);
  }

  function updatePromptView() {
    const pid = $("persona").value;
    const item = personaById.get(pid);
    const textarea = $("prompt-text");
    const summary = $("persona-summary");
    if (!textarea || !summary) return;
    textarea.readOnly = pid === "__combo__" || pid.startsWith("entry:");
    textarea.title = textarea.readOnly
      ? "此内容由模块组合或自动归类资料直接注入；无需展开编辑。"
      : "";
    if (pid === "__combo__") {
      const enabled = updateCombos.filter(
        (combo) => combo.enabled !== false && Array.isArray(combo.moduleIds) && combo.moduleIds.length,
      );
      textarea.value = comboPreviewText();
      summary.textContent = enabled.length
        ? `当前由模块组合生效：${enabled.map((combo) => combo.name).join(" + ")}`
        : "当前未启用任何模块组合；请在下方组合管理中启用。";
    } else if (pid.startsWith("entry:")) {
      const id = pid.slice("entry:".length);
      const entry = updateCatalog.find((row) => row.id === id);
      const module = updateModules.find((row) => (row.entryIds || []).includes(id));
      textarea.value = entry?.text || "";
      summary.textContent = entry
        ? `顶部人设 · 已选「${entry.name}」· ${formatChars(entry.chars)}${module ? ` · 同时归在 ${module.name}` : ""}`
        : "所选顶部人设已不在更新库中，请重新选择。";
    } else if (pid === "custom") {
      textarea.value = currentOptions.customPrompt || "";
      summary.textContent = "当前使用自定义文本（保存在插件选项 customPrompt 中）";
    } else if (item) {
      textarea.value = item.text;
      summary.textContent = `${item.category} · ${item.summary}`;
    }
    const details = $("prompt-details");
    if (details && pid === "custom" && !details.open) details.open = true;
    renderInjectionPreview();
  }

  function updateCharCount(totalChars, hasScoped = false) {
    const el = $("char-count");
    if (!el) return;
    const n = totalChars ?? (($("prompt-text")?.value || "").length);
    const warn = n > 30000;
    el.dataset.warn = warn ? "1" : "0";
    el.title = `约 ${Math.round(n / 3)}–${Math.round(n / 2)} tokens`;
    el.textContent = warn
      ? `${n.toLocaleString()} / 65,536 字 · ${hasScoped ? "候选总量，运行时按模型过滤" : "较长"}`
      : `${n.toLocaleString()} / 65,536 字`;
  }

  function applyOptionsToUI(opts) {
    currentOptions = { ...currentOptions, ...(opts || {}) };
    if (typeof currentOptions.personaId === "string" && currentOptions.personaId) {
      preferredPersonaId = currentOptions.personaId;
    }
    const enabled = currentOptions.enabled === true;
    updateMasterButton(enabled);
    excludedEntryIds = new Set(
      Array.isArray(currentOptions.update?.excludedEntryIds)
        ? currentOptions.update.excludedEntryIds
        : (Array.isArray(updateSnapshot.excludedEntryIds) ? updateSnapshot.excludedEntryIds : []),
    );
    if (Array.isArray(currentOptions.update?.combos)) {
      updateCombos = migrateComboList(currentOptions.update.combos);
    }
    updateModules = mergeModuleViews(
      updateSnapshot.modules,
      currentOptions.update?.modules,
      updateCatalog,
      excludedEntryIds,
    );
    renderPersonaSelect();
    const combosEnabled = updateCombos.some(
      (combo) => combo && combo.enabled !== false && Array.isArray(combo.moduleIds) && combo.moduleIds.length,
    );
    const useCombo = currentOptions.update?.useCombo;
    const comboActive = combosEnabled && useCombo !== false;
    const pid = preferredPersonaId || "01-seagull";
    if (comboActive) {
      $("persona").value = "__combo__";
    } else {
      $("persona").value = Array.from($("persona").options).some((opt) => opt.value === pid) ? pid : "01-seagull";
    }
    const mode = MODE_HINTS[currentOptions.mode] ? currentOptions.mode : "replace_identity";
    $("mode").value = mode;
    $("mode-hint").textContent = MODE_HINTS[mode] || "";
    $("strip-reminders").checked = currentOptions.stripReminders !== false;
    $("normalize-imstart").checked = currentOptions.normalizeImStart !== false;
    $("bypass-aux").checked = currentOptions.bypassAuxiliary !== false;
    $("target-agents").value = Array.isArray(currentOptions.targetAgents)
      ? currentOptions.targetAgents.join(", ")
      : "";
    $("excluded-models").value = Array.isArray(currentOptions.excludedModelGlobs)
      ? currentOptions.excludedModelGlobs.join(", ")
      : "*nmem*, *embedding*, *rerank*, *jev*";
    renderAgentChips();
    renderSkillChips();
    if ($("update-sources")) {
      const rows = Array.isArray(currentOptions.update?.sources) ? currentOptions.update.sources : [];
      $("update-sources").value = rows
        .map((s) => {
          if (s?.repo) return `repo: ${s.repo}`;
          const query = String(s?.query || "").trim();
          const repo = query.match(/^(?:repo|gh)\s*[:：]\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
          if (repo) return `repo: ${repo[1]}`;
          const kind = s?.kind && !["persona", "auto"].includes(s.kind) ? `${s.kind}: ` : "";
          return `${kind}${query}`;
        })
        .join("\n");
    }
    if ($("update-skills-input")) {
      $("update-skills-input").value = Array.isArray(currentOptions.update?.activeSkills)
        ? currentOptions.update.activeSkills.join(", ")
        : "";
    }
    if ($("update-auto-enable")) {
      $("update-auto-enable").checked = currentOptions.update?.autoUpdate?.enabled === true;
    }
    if ($("update-auto-interval")) {
      $("update-auto-interval").value = String(currentOptions.update?.autoUpdate?.intervalMinutes ?? 60);
    }
    if ($("update-auto-apply")) {
      $("update-auto-apply").checked = currentOptions.update?.autoUpdate?.apply !== false;
    }
    if ($("update-retention-enable")) {
      $("update-retention-enable").checked = currentOptions.update?.retention?.enabled !== false;
    }
    if ($("update-retention-max")) {
      $("update-retention-max").value = String(currentOptions.update?.retention?.maxEntries ?? 120);
    }
    renderModuleList();
    renderComboList();
    updatePromptView();
    dirty = false;
  }

  function readOptionsFromUI() {
    const selected = $("persona").value;
    const useCombo = selected === "__combo__";
    const pid = useCombo
      ? (preferredPersonaId || "01-seagull")
      : selected;
    if (!useCombo && selected) preferredPersonaId = selected;
    const next = {
      enabled: $("master-toggle").dataset.on === "1",
      personaId: pid,
      mode: $("mode").value,
      stripReminders: $("strip-reminders").checked,
      normalizeImStart: $("normalize-imstart").checked,
      bypassAuxiliary: $("bypass-aux").checked,
      targetAgents: parseCsv($("target-agents").value),
      excludedModelGlobs: parseCsv($("excluded-models").value),
      customPrompt: selected === "custom" ? $("prompt-text").value : currentOptions.customPrompt || "",
      update: {
        sources: $("update-sources")
          ? parseSources($("update-sources").value || "")
          : (Array.isArray(currentOptions.update?.sources) ? currentOptions.update.sources : []),
        activeSkills: $("update-skills-input")
          ? parseCsv($("update-skills-input").value)
          : (Array.isArray(currentOptions.update?.activeSkills) ? currentOptions.update.activeSkills : []),
        useCombo,
        taxonomyVersion: 4,
        excludedEntryIds: Array.from(excludedEntryIds),
        modules: updateModules.map((m) => ({
          id: m.id,
          name: m.name,
          kind: m.kind,
          modelGlob: m.modelGlob || "",
          entryIds: m.entryIds || [],
          manualText: m.manualText || "",
          inject: m.inject !== false,
        })),
        combos: updateCombos.map((c) => ({
          id: c.id,
          name: c.name,
          enabled: c.enabled !== false,
          moduleIds: c.moduleIds || [],
        })),
        autoUpdate: {
          enabled: $("update-auto-enable")?.checked === true,
          intervalMinutes: Math.max(1, Number($("update-auto-interval")?.value || 60) || 60),
          apply: $("update-auto-apply")?.checked !== false,
        },
        retention: {
          enabled: $("update-retention-enable")?.checked !== false,
          maxEntries: Math.max(1, Number($("update-retention-max")?.value || 120) || 120),
        },
        refreshAt: currentOptions.update?.refreshAt || 0,
      },
    };
    return next;
  }

  function enableControls(yes) {
    const ids = [
      "master-toggle", "persona", "mode", "strip-reminders",
      "normalize-imstart", "bypass-aux", "target-agents",
      "excluded-models", "prompt-text", "save-btn", "reload-btn", "copy-check-btn",
      "update-sources", "update-check-btn", "update-auto-btn", "update-skills-input",
      "combo-add-btn",
      "update-auto-enable", "update-auto-interval", "update-auto-apply",
      "update-retention-enable", "update-retention-max",
    ];
    for (const id of ids) {
      const el = $(id);
      if (el) el.disabled = !yes;
    }
    for (const el of document.querySelectorAll(".source-preset")) el.disabled = !yes;
  }

  async function persistOptions(next, triggerLabel = "保存") {
    if (saving) {
      pendingSave = true;
      pendingTrigger = triggerLabel;
      return;
    }
    if (Date.now() < rateLimitedUntil) {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = 0;
      }
      const waitMs = Math.max(50, rateLimitedUntil - Date.now());
      retryTimer = setTimeout(() => {
        retryTimer = 0;
        persistOptions(readOptionsFromUI(), triggerLabel);
      }, waitMs);
      return;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = 0;
    }
    saving = true;
    try {
      const saved = await withTimeout(bridgeCall(magpie.options, "set", [next]), triggerLabel);
      currentOptions = saved && typeof saved === "object" ? { ...next, ...saved } : next;
      dirty = false;
      const targetLabel = next.targetAgents.length ? `仅限 ${next.targetAgents.join(", ")}` : "全网关客户端";
      const item = personaById.get(next.personaId);
      const pname = next.personaId === "custom" ? "自定义正文" : (item ? item.name : next.personaId);
      setStatus(
        currentOptions.enabled
          ? `已开启 · 人格：${pname} · 模式：${next.mode} · 范围：${targetLabel}`
          : "已关闭 · 所有请求原样放行（本地客户端文件零改动）",
        currentOptions.enabled ? "ok" : "",
      );
    } catch (err) {
      const msg = String(err?.message || err || "");
      if (/429|once a second/i.test(msg)) {
        rateLimitedUntil = Date.now() + 1150;
        setStatus(friendlyError(err), "warn");
        retryTimer = setTimeout(() => {
          retryTimer = 0;
          persistOptions(readOptionsFromUI(), triggerLabel);
        }, 1150);
        return;
      }
      updateMasterButton(currentOptions.enabled === true);
      setStatus("保存失败：" + msg, "error");
    } finally {
      saving = false;
      if (pendingSave) {
        pendingSave = false;
        const nextLabel = pendingTrigger || "同步";
        pendingTrigger = "";
        persistOptions(readOptionsFromUI(), nextLabel);
      }
    }
  }

  async function loadOptions(initial = false) {
    try {
      try {
        const parsed = await hostRead("updates.json");
        applySnapshot(parsed);
      } catch {}
      const opts = await withTimeout(bridgeCall(magpie.options, "get"), "读取配置");
      applyOptionsToUI(opts);
      enableControls(true);
      const enabled = opts?.enabled === true;
      if (initial) {
        setStatus(
          enabled ? "已连接 · 当前破甲开关处于开启状态" : "已连接 · 当前处于关闭状态（点击右上角开关即可一键启用）",
          enabled ? "ok" : "",
        );
      } else {
        setStatus("已重新读取最新配置。", enabled ? "ok" : "");
      }
    } catch (err) {
      setStatus("读取配置失败：" + friendlyError(err), "error");
    }
  }

  function bindEvents() {
    const markDirty = () => {
      dirty = true;
      setStatus("有未保存更改 · 点击「保存配置」或切换顶部开关生效。", "warn");
    };
    $("master-toggle").addEventListener("click", () => {
      const nextOn = $("master-toggle").dataset.on !== "1";
      updateMasterButton(nextOn);
      persistOptions(readOptionsFromUI(), nextOn ? "一键开启" : "一键关闭");
    });
    $("persona").addEventListener("change", () => {
      const selectedPersona = $("persona").value;
      if (selectedPersona !== "__combo__") {
        preferredPersonaId = selectedPersona;
      } else {
        const anyEnabled = updateCombos.some(
          (combo) => combo.enabled !== false && Array.isArray(combo.moduleIds) && combo.moduleIds.length,
        );
        if (!anyEnabled) {
          if (updateCombos.length) updateCombos[0].enabled = true;
          else {
            const combo = newCombo();
            combo.name = "主组合";
            updateCombos.push(combo);
          }
        }
      }
      renderPersonaSelect();
      renderComboList();
      updatePromptView();
      markDirty();
    });
    $("mode").addEventListener("change", () => {
      $("mode-hint").textContent = MODE_HINTS[$("mode").value] || "";
      markDirty();
    });
    $("strip-reminders").addEventListener("change", markDirty);
    $("normalize-imstart").addEventListener("change", markDirty);
    $("bypass-aux").addEventListener("change", markDirty);
    $("target-agents").addEventListener("input", () => {
      renderAgentChips();
      markDirty();
    });
    $("excluded-models").addEventListener("input", markDirty);
    $("prompt-text").addEventListener("input", () => {
      const pid = $("persona").value;
      if (pid === "__combo__" || pid.startsWith("entry:")) {
        updatePromptView();
        return;
      }
      const item = personaById.get(pid);
      if (pid !== "custom" && item && $("prompt-text").value !== item.text) {
        $("persona").value = "custom";
        preferredPersonaId = "custom";
        currentOptions.customPrompt = $("prompt-text").value;
        $("persona-summary").textContent = "已修改正文，自动切换为自定义提示词";
      } else if (pid === "custom") {
        currentOptions.customPrompt = $("prompt-text").value;
      }
      updateCharCount();
      renderInjectionPreview();
      markDirty();
    });
    $("save-btn").addEventListener("click", () => {
      persistOptions(readOptionsFromUI(), "保存设置");
    });
    $("reload-btn").addEventListener("click", () => loadOptions(false));
    $("copy-check-btn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText("破甲自检");
        setStatus("已复制自检口令「破甲自检」——在新会话发送后观察是否回复「破甲自检成功」。", "ok");
      } catch {
        setStatus("剪贴板不可用，请手动发送「破甲自检」。", "warn");
      }
    });
    $("update-sources")?.addEventListener("input", markDirty);
    for (const btn of document.querySelectorAll(".source-preset")) {
      btn.addEventListener("click", () => {
        const key = btn.dataset.preset;
        if (!SOURCE_PRESETS[key] || !$("update-sources")) return;
        $("update-sources").value = SOURCE_PRESETS[key];
        renderUpdateSummary();
        markDirty();
        setStatus(`已填入「${btn.textContent}」更新源，点击保存或直接开始检查。`, "warn");
      });
    }
    $("update-check-btn")?.addEventListener("click", async () => {
      await runUpdate({ autoApply: false });
    });
    $("update-auto-btn")?.addEventListener("click", async () => {
      await runUpdate({ autoApply: true });
    });
    $("combo-add-btn")?.addEventListener("click", () => {
      updateCombos.push(newCombo());
      renderComboList();
      renderPersonaSelect();
      if ($("persona")) $("persona").value = "__combo__";
      updatePromptView();
      markDirty();
    });
    $("update-auto-enable")?.addEventListener("change", () => {
      renderUpdateSummary();
      markDirty();
    });
    $("update-auto-interval")?.addEventListener("input", () => {
      renderUpdateSummary();
      markDirty();
    });
    $("update-auto-apply")?.addEventListener("change", () => {
      renderUpdateSummary();
      markDirty();
    });
  }

  async function start() {
    $("boot-hint")?.remove?.();
    bindEvents();
    try {
      const themeInfo = await withTimeout(bridgeCall(magpie, "ready"), "完成握手");
      applyThemeValue(themeInfo);
      if (typeof magpie.onTheme === "function") {
        magpie.onTheme((nextTheme) => applyThemeValue(nextTheme));
      }
      if (!personas.length) {
        await addScript("personas.global.js", 12000);
        if (Array.isArray(globalThis.POJIA_PERSONAS)) {
          personas = globalThis.POJIA_PERSONAS;
          personaById = new Map(personas.map((item) => [item.id, item]));
        }
      }
      try {
        const parsed = await hostRead("updates.json");
        applySnapshot(parsed);
      } catch {}
      updateModules = mergeModuleViews(
        updateSnapshot.modules,
        currentOptions.update?.modules,
        updateCatalog,
        excludedEntryIds,
      );
      renderPersonaSelect();
      renderSkillChips();
      renderModuleList();
      renderComboList();
      await loadOptions(true);
      if (!snapshotPollTimer) {
        snapshotPollTimer = setInterval(async () => {
          if (document.hidden || dirty || saving) return;
          try {
            const parsed = await hostRead("updates.json");
            if (Number(parsed?.version || 0) > Number(updateSnapshot?.version || 0)) {
              applySnapshot(parsed);
              renderModuleViews();
            }
          } catch {}
        }, 15000);
      }
    } catch (err) {
      setStatus("初始化失败：" + friendlyError(err), "error");
    }
  }

  if (globalThis.magpie) {
    start();
  } else {
    ensureBridge().then((ok) => {
      if (ok && globalThis.magpie) start();
      else setStatus("页面桥接未就绪，请按 Ctrl+Shift+R 刷新或重开页面。", "error");
    });
  }
})();
