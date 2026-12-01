import { randomUUID } from "node:crypto";
import { SiteError, safeMessage, VERSION } from "./client.mjs";
import { buildModels, catalogId, finiteNumber, keyUsable, modelKey, parseModelKey, rawModelId, kindFor, KIND_NAMES } from "./models.mjs";
import { parseMonitors, monitorWindow, monitorSummary } from "./health.mjs";
import { keyControls, keyDisabled, keyName, keyOption } from "./keys.mjs";

export class Connector {
  constructor({ vault, client, options = {} }) {
    this.vault = vault; this.client = client; this.optionSource = options;
    this.locks = new Map();
    this.accountGroups = new Map();
    this.accounts = new Map();
    this.modelPolicies = new Map();
    this.keySlots = [];
    this.health = { items: [], fetchedAt: 0, attemptedAt: 0 };
  }
  get options() { return typeof this.optionSource === "function" ? this.optionSource() : this.optionSource; }
  rememberGroups(ref, data) {
    // Keep only labels and identities here, never a second plaintext Key cache.
    this.accounts.set(ref, {
      ref, user: { id: data.user.id, email: data.user.email },
      keys: (data.keys || []).map(({ id, name, group_id, group }) => ({
        id, name, group_id, group: { name: group?.name },
      })), keyPreferences: data.keyPreferences,
    });
    this.accountGroups.set(ref, (data.keys || []).map(key => ({
      id: key.group_id, name: key.group?.name || `分组 ${key.group_id}`,
    })));
  }
  groups() {
    return [...new Map([...this.accountGroups.values()].flat().map(group => [String(group.id), group])).values()]
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  }
  keyControls() { return keyControls([...this.accounts.values()]); }
  nativeKeys() {
    return this.keyControls().filter(item => this.keySlots.includes(item.key));
  }
  async registerKeys(ref, data, signal) {
    // Keep eight stable shortcuts across account additions and host restarts.
    // A previously disabled API must never become enabled merely because a
    // new account pushed it beyond the host's 16-option limit.
    const registry = this.vault.ref("@native-api-controls-v1");
    await this.vault.withLock(registry, async () => {
      const saved = await this.vault.get(registry).catch(() => ({ slots: [] }));
      const slots = Array.isArray(saved.slots) ? saved.slots.slice(0, 8) : [];
      for (const key of data.keys || []) {
        const id = keyOption(ref, key.id);
        if (slots.length < 8 && !slots.includes(id)) slots.push(id);
      }
      if (JSON.stringify(saved.slots) !== JSON.stringify(slots)) await this.vault.put(registry, { slots });
      this.keySlots = slots;
    }, signal);
    const changes = (data.keys || []).flatMap(key => {
      const value = this.options[keyOption(ref, key.id)];
      return typeof value === "boolean" && value !== (data.keyPreferences?.[String(key.id)]?.disabled === true)
        ? [[String(key.id), { disabled: value }]] : [];
    });
    if (changes.length) await this.vault.withLock(ref, async () => {
      const latest = await this.vault.get(ref);
      latest.keyPreferences = { ...latest.keyPreferences, ...Object.fromEntries(changes) };
      await this.vault.put(ref, latest);
      data.keyPreferences = latest.keyPreferences;
      this.rememberGroups(ref, data);
    }, signal);
  }
  keyDisabled(ref, data, key) { return keyDisabled(ref, data, key, this.options); }
  catalogFor(ref, data, selection = data.selectedModels) {
    const allowed = Array.isArray(selection) ? new Set(selection) : null;
    const enabled = new Set((data.keys || [])
      .filter(key => keyUsable(key) && !this.keyDisabled(ref, data, key)).map(key => String(key.id)));
    return (data.catalog || []).map(entry => {
      const own = (data.keys || []).filter(key => key.group_id === entry.group.id && enabled.has(String(key.id)));
      return { ...entry, models: entry.models.flatMap(model => {
        if (allowed && !allowed.has(modelKey(entry.group.id, rawModelId(model)))) return [];
        const routes = own.filter(key => !model.keyIds || model.keyIds.some(id => String(id) === String(key.id)));
        if (!routes.length) return [];
        const routeName = routes.length === 1 && routes[0].name !== routes[0].key ? routes[0].name : undefined;
        return [{ ...(typeof model === "string" ? { id: model } : model), routeName }];
      }) };
    }).filter(entry => entry.models.length);
  }
  selectionModels(ref, data) {
    const catalog = buildModels(this.catalogFor(ref, data, null), this.options, this.client.origin);
    return Object.entries(catalog).map(([id, model]) => ({ id, name: model.name }));
  }
  async modelSelection(ref) {
    const data = await this.vault.get(ref);
    return { models: this.selectionModels(ref, data), selected: data.selectedModels ?? null };
  }
  async saveSelection(ref, selection, before, signal) {
    return this.vault.withLock(ref, async () => {
      signal?.throwIfAborted();
      const data = await this.vault.get(ref);
      if (JSON.stringify(data.selectedModels ?? null) !== JSON.stringify(before)) throw new SiteError("选择已更新，请重新打开模型快选");
      if (selection !== null) {
        const valid = new Set(this.selectionModels(ref, data).map(model => model.id));
        if (!Array.isArray(selection) || selection.some(id => !valid.has(id))) throw new SiteError("模型目录已变化，请重新打开模型快选");
      }
      data.selectedModels = selection === null ? null : [...new Set(selection)].sort();
      await this.vault.put(ref, data);
      return this.authOf(ref, data);
    }, signal);
  }
  async setKeyDisabled(ref, id, disabled, signal) {
    if (typeof disabled !== "boolean") throw new SiteError("API 开关值无效");
    await this.vault.withLock(ref, async () => {
      const data = await this.vault.get(ref);
      if (!(data.keys || []).some(key => String(key.id) === String(id))) throw new SiteError("此账号下已找不到这个 API，请刷新目录");
      data.keyPreferences = { ...data.keyPreferences, [String(id)]: { disabled } };
      await this.vault.put(ref, data);
      this.rememberGroups(ref, data);
    }, signal);
  }
  async single(name, action) {
    if (this.locks.has(name)) return this.locks.get(name);
    const promise = Promise.resolve().then(action);
    this.locks.set(name, promise);
    try { return await promise; } finally { if (this.locks.get(name) === promise) this.locks.delete(name); }
  }
  async signIn(inputs, signal, browser = false) {
    if (browser && inputs.temporary_token) {
      if (!/^\d{6,8}$/.test(inputs.code)) throw new SiteError("请输入 6–8 位数字动态码");
      return this.acceptSession(await this.client.login({ temporary_token: inputs.temporary_token, code: inputs.code }, signal), signal);
    }
    let session = await this.client.login({ email: inputs.email?.trim(), password: inputs.password }, signal);
    if (session.requires_2fa || session.two_factor_required || session.require_2fa || session.temp_token || session.temporary_token && !session.access_token) {
      if (browser && !inputs.code && (session.temporary_token || session.temp_token)) return { twoFactor: true, temporary_token: session.temporary_token || session.temp_token };
      if (!inputs.code?.trim()) throw new SiteError("此账号已开启两步验证，请回到「账号密码登录」填写验证器中的 6–8 位动态码，或改用「打开浏览器登录」");
      session = await this.client.login({ temporary_token: session.temporary_token || session.temp_token, code: inputs.code.trim() }, signal);
    }
    return this.acceptSession(session, signal);
  }
  async acceptSession(session, signal) {
    if (!session.access_token) throw new SiteError("网站没有返回登录令牌");
    // Verify the server identity rather than trusting an imported user object.
    const user = await this.client.me(session.access_token, signal);
    if (!user.id) throw new SiteError("网站没有返回有效账号");
    const ref = this.vault.ref(user.id);
    const previous = await this.vault.get(ref).catch(() => ({}));
    const data = {
      ...previous, version: 1, user: { id: user.id, email: user.email, balance: user.balance, total_recharged: user.total_recharged },
      access: session.access_token, refresh: session.refresh_token || "",
      expires: Date.now() + (Number(session.expires_in) || 3600) * 1000,
      generation: randomUUID(), syncAt: 0,
    };
    await this.vault.put(ref, data);
    // A directory outage must not appear as a wrong-password error.
    const initialDeadline = AbortSignal.timeout(25000);
    try { await this.sync(ref, { force: true, signal: signal ? AbortSignal.any([signal, initialDeadline]) : initialDeadline }); }
    catch (error) { if (signal?.aborted || error.signIn === "expired") throw error; }
    return this.authOf(ref, await this.vault.get(ref));
  }
  authOf(ref, data) {
    const reference = `local-vault:${ref}:${data.generation || "legacy"}`;
    return {
      type: "success", access: reference, refresh: reference,
      expires: data.expires, zapiVault: ref,
      accountId: data.user.email || `Z-API ${data.user.id}`, uid: String(data.user.id),
    };
  }
  async refresh(auth) {
    const ref = this.ref(auth);
    const current = await this.vault.get(ref);
    const latest = current.expires > Date.now() + 300000
      ? current : await this.session(ref, undefined, true);
    const { type, ...renewed } = this.authOf(ref, latest);
    return renewed;
  }
  ref(auth) {
    const ref = auth?.zapiVault ?? auth?.metadata?.zapiVault;
    if (!ref) throw new SiteError("请通过 Z-API 账号登录连接器");
    return ref;
  }
  async session(ref, signal, force = false) {
    const before = force ? await this.vault.get(ref) : null;
    return this.single(`session:${ref}`, () => this.vault.withLock(ref, async () => {
      const data = await this.vault.get(ref);
      if (force && data.generation !== before.generation && data.expires > Date.now() + 300000) return data;
      if (!force && data.expires > Date.now() + 300000) return data;
      if (!data.refresh) {
        if (data.expires > Date.now()) return data;
        throw new SiteError("网站登录已过期，请重新登录", 401);
      }
      let result;
      try { result = await this.client.refresh(data.refresh, signal); }
      catch (error) {
        if ([400, 401, 403].includes(error.status)) throw new SiteError("网站登录已过期，请重新登录", 401);
        throw error;
      }
      if (!result.access_token) throw new SiteError("网站续期未返回令牌");
      const latest = await this.vault.get(ref);
      Object.assign(latest, {
        access: result.access_token, refresh: result.refresh_token || data.refresh,
        expires: Date.now() + (Number(result.expires_in) || 3600) * 1000, generation: randomUUID(),
      });
      await this.vault.put(ref, latest);
      return latest;
    }, signal));
  }
  async authenticated(ref, action, signal) {
    let data = await this.session(ref, signal);
    try { return await action(data.access); }
    catch (error) {
      if (error.status !== 401 || !data.refresh) throw error;
      data = await this.session(ref, signal, true);
      return action(data.access);
    }
  }
  async sync(ref, { force = false, signal } = {}) {
    return this.single(`sync:${ref}`, async () => {
      const cached = await this.vault.get(ref);
      this.rememberGroups(ref, cached);
      await this.registerKeys(ref, cached, signal);
      const ttl = Math.min(60, Math.max(1, Number(this.options.syncMinutes) || 10)) * 60000;
      const manual = Number(this.options.syncRequest) > Number(cached.syncRequest || 0);
      if (!force && !manual && cached.catalogVersion === 2 && cached.syncAt && Date.now() - cached.syncAt < ttl) return cached;
      return this.authenticated(ref, async token => {
        // Retrieve all pages before replacing the credential inventory.
        const [keys, user, rates, groups, settings] = await Promise.all([
          this.client.keys(token, signal),
          this.client.me(token, signal),
          this.client.rates(token, signal).catch(() => ({})),
          this.client.groups(token, signal).catch(() => []),
          this.client.settings(signal).catch(() => cached.site || {}),
        ]);
        if (String(user.id) !== String(cached.user.id)) throw new SiteError("账号身份发生变化，请重新登录");
        const byId = new Map((Array.isArray(groups) ? groups : groups.items ?? []).map(g => [g.id, g]));
        const grouped = new Map();
        for (const key of keys) {
          key.group = { ...(byId.get(key.group_id) || {}), ...key.group };
          if (!keyUsable(key)) continue;
          if (!grouped.has(key.group_id)) grouped.set(key.group_id, []);
          grouped.get(key.group_id).push(key);
        }
        const candidates = [...grouped.values()].flat(), snapshots = new Array(candidates.length);
        let next = 0;
        // Read every key, not just the first key in each group. Two keys in one
        // group can have different model lists; keep their routing scopes apart.
        await Promise.all(Array.from({ length: Math.min(3, candidates.length) }, async () => {
          for (;;) {
            const index = next++;
            if (index >= candidates.length) return;
            signal?.throwIfAborted();
            const key = candidates[index];
            if (this.keyDisabled(ref, cached, key)) {
              const previous = cached.keyCatalogs?.find(item => String(item.keyId) === String(key.id) && item.groupId === key.group_id);
              snapshots[index] = { keyId: key.id, groupId: key.group_id, models: previous?.models || [], stale: !!previous?.models };
              continue;
            }
            try {
              snapshots[index] = {
                keyId: key.id, groupId: key.group_id,
                models: await this.client.models(key, signal), stale: false,
              };
            } catch (error) {
              signal?.throwIfAborted();
              const before = cached.keyCatalogs?.find(x => String(x.keyId) === String(key.id) && x.groupId === key.group_id)
                || (grouped.get(key.group_id).length === 1 ? cached.catalog?.find(x => x.group.id === key.group_id) : null);
              snapshots[index] = {
                keyId: key.id, groupId: key.group_id,
                ...(![401, 403].includes(error.status) && before?.models ? { models: before.models, stale: true } : {}),
                error: safeMessage(error.message), status: error.status || 0,
              };
            }
          }
        }));
        signal?.throwIfAborted();
        const catalog = [], errors = [];
        for (const [id, ownKeys] of grouped) {
          const group = { ...ownKeys[0].group };
          const personal = rates?.[String(id)];
          const rate = typeof personal === "number" ? personal : personal?.rate_multiplier;
          if (finiteNumber(rate) !== undefined) group.effective_rate = Number(rate);
          const own = snapshots.filter(snapshot => snapshot.groupId === id);
          const readable = own.filter(snapshot => Array.isArray(snapshot.models));
          const models = new Map();
          for (const snapshot of readable) for (const value of snapshot.models) {
            const raw = rawModelId(value);
            if (!raw) continue;
            const source = typeof value === "string" ? { id: raw } : value;
            const previous = models.get(raw);
            // Key ids remain inside the encrypted vault. The public model
            // directory contains neither those ids nor any actual API keys.
            models.set(raw, { ...(previous || source), id: raw, keyIds: [...new Set([...(previous?.keyIds || []), snapshot.keyId])] });
          }
          if (readable.length) catalog.push({ group, models: [...models.values()], stale: readable.some(snapshot => snapshot.stale) });
          const failures = own.filter(snapshot => snapshot.error);
          const actionable = !readable.length ? failures : failures.filter(snapshot => ![401, 403].includes(snapshot.status));
          if (actionable.length) errors.push({ groupId: id, message: actionable[0].error, keyCount: actionable.length });
        }
        const saved = await this.vault.withLock(ref, async () => {
          const latest = await this.vault.get(ref);
          const value = {
            ...latest, user: { id: user.id, email: user.email, balance: user.balance, total_recharged: user.total_recharged, frozen_balance: user.frozen_balance },
            keys, keyCatalogs: snapshots, catalog, catalogVersion: 2,
            syncAt: Date.now(), syncErrors: errors, syncRequest: Number(this.options.syncRequest) || 0,
            site: {
              site_name: settings.site_name || "Z-API", version: settings.version, server_timezone: settings.server_timezone || "Asia/Shanghai",
              site_subtitle: settings.site_subtitle, contact_info: settings.contact_info,
            },
          };
          await this.vault.put(ref, value);
          return value;
        }, signal);
        this.rememberGroups(ref, saved);
        await this.registerKeys(ref, saved, signal);
        return saved;
      }, signal);
    });
  }
  async models(auth, fallback = {}, syncOptions = {}) {
    const ref = this.ref(auth);
    let data, failed = false;
    try { data = await this.sync(ref, syncOptions); }
    catch (error) {
      if (error.signIn === "expired") throw error;
      data = await this.vault.get(ref);
      if (!data.catalog?.length) throw error;
      failed = true;
    }
    this.rememberGroups(ref, data);
    const models = buildModels(this.catalogFor(ref, data), this.options, this.client.origin);
    const policy = JSON.stringify([this.options, data.keyPreferences || {}, data.selectedModels ?? null]);
    const previous = this.modelPolicies.get(ref);
    // A local switch is authoritative even during an upstream outage. Marking
    // that result as fellBack would make the host retain the *previous* scope.
    const filtered = Array.isArray(data.selectedModels) || (data.keys || []).some(key => this.keyDisabled(ref, data, key));
    if (failed && (previous === policy || previous === undefined && !filtered)) {
      models[Symbol.for("magpie.fellBack")] = true;
    }
    this.modelPolicies.set(ref, policy);
    return models;
  }
  async siteHealth(signal) {
    if (Date.now() - this.health.attemptedAt < 60000) return this.health;
    return this.single("site-health", async () => {
      const attemptedAt = Date.now();
      try {
        const deadline = AbortSignal.timeout(5000);
        const payload = await this.client.monitors(signal ? AbortSignal.any([signal, deadline]) : deadline);
        this.health = { items: parseMonitors(payload), attemptedAt, fetchedAt: Date.now() };
      } catch {
        // A public monitoring outage must not expire or disable an account.
        this.health = { ...this.health, attemptedAt, error: true };
      }
      return this.health;
    });
  }
  async usage(auth, signal) {
    const ref = this.ref(auth);
    let error, signIn = "kept";
    try { await this.sync(ref, { signal }); }
    catch (e) { error = safeMessage(e.message); if (e.signIn === "expired") signIn = "expired"; }
    const data = await this.vault.get(ref);
    this.rememberGroups(ref, data);
    const catalog = this.catalogFor(ref, data);
    const health = this.options.show_site_health === false ? null : await this.siteHealth(signal);
    const windows = [];
    const balance = finiteNumber(data.user.balance);
    if (balance !== undefined) windows.push({ name: "账户余额", balance, unit: "USD" });
    if (error || balance === undefined) windows.push({ name: "余额状态", display: balance === undefined ? "网站未返回余额" : "刷新失败，显示上次读取的余额", aside: true });
    const enabledKeys = (data.keys || []).filter(key => keyUsable(key) && !this.keyDisabled(ref, data, key));
    windows.push({
      name: "API 管理",
      display: `${enabledKeys.length} / ${data.keys?.length || 0} 个可用 · 所属账号 ${data.user.email || data.user.id}。在下方「停用 API」开关管理；仅影响本机模型调用，账号签到独立运行。`,
      aside: true,
    });
    if (data.checkin) windows.push({
      name: "本账号签到",
      display: `${data.checkin.date} · ${["claimed", "done"].includes(data.checkin.outcome) ? "已签到" : data.checkin.outcome}${data.checkin.reward != null ? ` · +$${data.checkin.reward}` : ""}`,
      aside: true,
    });
    const groups = [...new Map(enabledKeys.map(key => [key.group_id, { ...key.group, id: key.group_id }])).values()];
    if (health) windows.push(monitorSummary(groups, health));
    const snapshots = (data.keyCatalogs || []).filter(snapshot => enabledKeys.some(key => String(key.id) === String(snapshot.keyId)));
    const cachedCount = snapshots.filter(snapshot => snapshot.stale || error && Array.isArray(snapshot.models)).length;
    const deniedCount = snapshots.filter(snapshot => !Array.isArray(snapshot.models) && [401, 403].includes(snapshot.status)).length;
    const freshCount = snapshots.filter(snapshot => Array.isArray(snapshot.models) && !snapshot.stale && !error).length;
    windows.push({ name: "本机目录", display: `成功 ${freshCount} · 拒绝 ${deniedCount} · 缓存 ${cachedCount} · 其他或未读取 ${enabledKeys.length - freshCount - deniedCount - cachedCount}`, aside: true });
    for (const key of data.keys || []) {
      if (!keyUsable(key) || this.keyDisabled(ref, data, key)) continue;
      const groupModels = (data.catalog?.find(g => g.group.id === key.group_id)?.models || [])
        .filter(model => !model.keyIds || model.keyIds.some(id => String(id) === String(key.id)))
        .map(model => catalogId(key.group_id, model));
      if (Number(key.quota) > 0) windows.push({
        name: `${keyName(key)} (#${key.id}) · 预算`, amount: Number(key.quota_used), limit: Number(key.quota), unit: "USD",
        models: groupModels, aside: true,
      });
      for (const [suffix, span] of [["5h", 18000], ["1d", 86400], ["7d", 604800]]) {
        const limit = Number(key[`rate_limit_${suffix}`]);
        if (!(limit > 0)) continue;
        const reset = Date.parse(key[`window_${suffix}_start`]) + span * 1000;
        windows.push({
          name: `${keyName(key)} (#${key.id}) · ${suffix}`, amount: Number(key[`usage_${suffix}`]) || 0, limit, unit: "USD", span,
          ...(Number.isFinite(new Date(reset).getTime()) ? { resetsAt: new Date(reset).toISOString() } : {}),
          models: groupModels, aside: true,
        });
      }
    }
    if (Number(data.user.frozen_balance) > 0) windows.push({ name: "冻结余额", display: `$${Number(data.user.frozen_balance).toFixed(4)}`, aside: true });
    const shown = buildModels(catalog, this.options, this.client.origin);
    const kinds = Object.fromEntries(Object.keys(KIND_NAMES).map(kind => [kind, 0]));
    for (const entry of catalog) {
      const counts = { ...Object.fromEntries(Object.keys(KIND_NAMES).map(kind => [kind, 0])) };
      for (const source of entry.models) { counts[kindFor(source)]++; kinds[kindFor(source)]++; }
      const ownKeys = enabledKeys.filter(key => key.group_id === entry.group.id);
      if (!ownKeys.length) continue;
      const rate = finiteNumber(entry.group.effective_rate) ?? finiteNumber(entry.group.rate_multiplier);
      windows.push({
        name: `分组 · ${entry.group.name}`,
        display: `${ownKeys.length} 个 Key${Number.isFinite(rate) ? ` · ${rate}×` : ""} · ${Object.entries(counts).filter(([, n]) => n).map(([kind, n]) => `${KIND_NAMES[kind]} ${n}`).join(" · ")}${entry.stale ? " · 使用缓存" : ""}`,
        aside: true,
      });
      for (const [kind, count] of Object.entries(counts)) if (count && !["chat", "image", "video"].includes(kind)) {
        windows.push({
          name: `${entry.group.name} · ${KIND_NAMES[kind]}接口`,
          display: entry.models.filter(model => kindFor(model) === kind).map(rawModelId).join("、") + "（不进入对话选择器）",
          aside: true,
        });
      }
    }
    windows.push({
      name: "模型目录",
      display: `${catalog.length} 个可用分组 · 对话 ${kinds.chat} · 图像 ${kinds.image} · 视频 ${kinds.video} · 已提供 ${Object.keys(shown).length} 个`,
      aside: true,
    });
    if (health) windows.push(...groups.map(group => monitorWindow(group, health, data.site?.server_timezone)));
    if (health) windows.push({
      name: "连通性来源",
      display: "官网渠道监测，每分钟读取；只代表所列样本。目录成功不等于推理成功。右键模型可单独实测。",
      aside: true,
    });
    for (const key of data.keys || []) {
      const snapshot = data.keyCatalogs?.find(item => String(item.keyId) === String(key.id));
      windows.push({
        name: `API · ${keyName(key)} (#${key.id})`,
        display: `${key.group?.name || `分组 ${key.group_id}`} · ` + (this.keyDisabled(ref, data, key) ? "本机已停用（官网保留）" : !keyUsable(key) ? "官网已停用、过期或预算已用完" : snapshot?.error && !snapshot.models
          ? `目录不可用：${safeMessage(snapshot.error)}`
          : `已启用 · ${snapshot?.models?.length ?? data.catalog?.find(entry => entry.group.id === key.group_id)?.models.length ?? 0} 个模型${snapshot?.stale ? " · 使用缓存" : ""}`),
        aside: true,
      });
    }
    // Separate keys may share one budget or offer alternatives; key-specific
    // windows are informational, not a reason to disable the entire account.
    const partial = (data.syncErrors || []).length;
    if (partial) windows.push({
      name: "目录提示",
      display: `${partial} 个分组有目录读取失败，详见各 API 状态`,
      aside: true,
    });
    return {
      plan: `${data.site?.site_name || "Z-API"} · 按量计费`, user: data.user.email,
      ...(balance !== undefined ? { balance: `$${balance.toFixed(4)}${error ? "（缓存）" : ""}` } : {}),
      windows, signIn,
      ...(error ? { error } : {}),
    };
  }
  async checkin(auth, signal) {
    const ref = this.ref(auth);
    return this.single(`checkin:${ref}`, async () => {
      const cached = await this.vault.get(ref);
      if (["claimed", "done"].includes(cached.checkin?.outcome) && cached.checkin.date === businessDate(cached.site?.server_timezone)) {
        return { outcome: "done", credit: cached.checkin.reward, message: "今天已签到" };
      }
      const remember = async (status, outcome, reward) => {
        await this.vault.withLock(ref, async () => {
          const latest = await this.vault.get(ref);
          if (status.current_balance !== undefined) latest.user.balance = status.current_balance;
          latest.checkin = {
            date: status.business_date || businessDate(latest.site?.server_timezone),
            outcome, reward: status.today_reward ?? reward, at: Date.now(),
          };
          await this.vault.put(ref, latest);
        }, signal);
      };
      return this.authenticated(ref, async token => {
        const status = await this.client.checkinStatus(token, signal);
        if (!status.enabled) return { outcome: "inactive", message: "网站当前未开放签到" };
        if (status.claimed_today) {
          await remember(status, "done");
          return { outcome: "done", credit: status.today_reward, message: "今天已签到" };
        }
        if (!status.eligible) return { outcome: "ineligible", message: safeMessage(status.reason || "当前不满足网站签到条件") };
        if (status.captcha_required || status.requires_captcha) return { outcome: "captcha", message: "请在 Z-API 官网完成验证码和签到" };
        try {
          const claim = await this.client.claim(token, signal);
          // Re-read authoritative status: a 200 response alone is not success.
          const verified = await this.client.checkinStatus(token, signal);
          if (!verified.claimed_today) return { outcome: "failed", message: "网站尚未确认今天签到成功" };
          await remember(verified, "claimed", claim.reward);
          return { outcome: "claimed", credit: verified.today_reward ?? claim.reward, message: "签到成功" };
        } catch (error) {
          if (/captcha|验证|人机/i.test(error.message)) return { outcome: "captcha", message: "请在 Z-API 官网手动完成验证" };
          const verified = await this.client.checkinStatus(token, signal).catch(() => null);
          if (verified?.claimed_today) {
            await remember(verified, "done");
            return { outcome: "done", credit: verified.today_reward, message: "今天已签到" };
          }
          throw error;
        }
      }, signal);
    });
  }
  async forward(auth, input, init = {}) {
    const ref = this.ref(auth);
    const original = input instanceof Request ? new URL(input.url) : new URL(String(input));
    if (original.origin !== this.client.origin) return jsonError(403, "Z-API 连接器拒绝向其他站点发送密钥");
    const request = input instanceof Request ? new Request(input, init) : null;
    const method = (init.method || request?.method || "POST").toUpperCase();
    const imageRoute = /^\/v1\/images\/(?:generations|edits)$/.test(original.pathname);
    const videoCreate = original.pathname === "/v1/videos" && method === "POST";
    const videoJob = method === "GET" && /^\/v1\/videos\/[A-Za-z0-9_.:-]+(?:\/content)?$/.test(original.pathname);
    const chatRoute = /^\/(?:v1\/(?:responses|messages|chat\/completions)|v1beta\/models\/[^/]+(?::(?:streamGenerateContent|generateContent))?)$/.test(original.pathname);
    if (!(method === "POST" && (chatRoute || imageRoute || videoCreate) || videoJob))
      return jsonError(403, "此请求路径不是已支持的模型接口");
    let text = init.body, form, body;
    try {
      if (text instanceof FormData) form = copyForm(text);
      else if (text === undefined && request && !["GET", "HEAD"].includes(method)) {
        if (request.headers.get("content-type")?.includes("multipart/form-data")) form = await request.formData();
        else text = await request.text();
      }
      if (text instanceof Uint8Array || Buffer.isBuffer(text)) text = new TextDecoder().decode(text);
      if (text && !form) body = JSON.parse(text);
    } catch { return jsonError(400, "模型请求必须是有效的 JSON 或 multipart 表单"); }
    const pathModel = /\/models\/([^/:]+)(?=:|$)/.exec(original.pathname)?.[1];
    const bodyModel = parseModelKey(form?.get("model") || body?.model);
    const urlModel = parseModelKey(pathModel ? decodeURIComponent(pathModel) : "");
    if (bodyModel && urlModel && (bodyModel.groupId !== urlModel.groupId || bodyModel.model !== urlModel.model)) return jsonError(400, "请求体和 URL 的模型不一致");
    let data;
    try { data = await this.sync(ref, { signal: init.signal }); }
    catch (error) {
      if (error.signIn === "expired") return jsonError(401, "网站登录已过期，请重新登录", "expired");
      data = await this.vault.get(ref);
    }
    const jobId = videoJob ? original.pathname.split("/")[3] : "";
    const recordedJob = videoJob ? data.mediaJobs?.[jobId] : null;
    const job = recordedJob?.at > Date.now() - 7 * 86400000 ? recordedJob : null;
    if (videoJob && !job) return jsonError(404, "此视频任务不属于当前 Z-API 账号，或本机任务记录已过期");
    const selected = job ? { groupId: job.groupId, model: job.model } : bodyModel || urlModel;
    if (!selected) return jsonError(400, "模型缺少 Z-API 分组标识，请重新同步模型");
    const available = buildModels(this.catalogFor(ref, data), this.options, this.client.origin);
    const id = `g${selected.groupId}--${selected.model}`;
    if (!available[id]) return jsonError(403, "该模型或分组已停用，或尚未同步");
    const source = data.catalog?.find(entry => entry.group.id === selected.groupId)?.models.find(model => rawModelId(model) === selected.model);
    const kind = kindFor(source || selected.model);
    if (chatRoute && kind !== "chat" || imageRoute && kind !== "image" || (videoCreate || videoJob) && kind !== "video")
      return jsonError(400, "请在此模型对应的对话、图像或视频接口中调用");
    const keys = (data.keys || []).filter(k => k.group_id === selected.groupId && keyUsable(k) && !this.keyDisabled(ref, data, k)
      && (job ? String(job.keyId) === String(k.id) : !source?.keyIds || source.keyIds.some(id => String(id) === String(k.id))));
    if (!keys.length) return jsonError(403, "该分组没有有效密钥，请同步或重新登录");
    // Magpie's native model editor can override the default protocol. Honour
    // its chosen model endpoint; the origin and route allowlist still apply.
    const anthropic = original.pathname === "/v1/messages";
    const gemini = original.pathname.startsWith("/v1beta/models/");
    const target = new URL(original);
    if (pathModel) target.pathname = target.pathname.replace(pathModel, encodeURIComponent(selected.model));
    target.searchParams.delete("key");
    if (body?.model) body.model = selected.model;
    if (form) form.set("model", selected.model);
    const headers = new Headers(init.headers || request?.headers);
    for (const name of ["authorization", "x-api-key", "x-goog-api-key", "cookie", "proxy-authorization", "host", "content-length"]) headers.delete(name);
    if (form) headers.delete("content-type");
    else if (body) headers.set("content-type", "application/json");
    headers.set("user-agent", `magpie-zapi/${VERSION}`);
    headers.set("x-zapi-client", `magpie-zapi/${VERSION}`);
    let response;
    for (const key of keys) {
      headers.set("authorization", `Bearer ${key.key}`);
      if (anthropic) { headers.set("x-api-key", key.key); if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01"); }
      if (gemini) headers.set("x-goog-api-key", key.key);
      // The stream and abort signal pass through unchanged. No automatic retry
      // of charged inference on network failure, 429 or 5xx.
      response = await this.client.fetch(target.href, { ...init, method, headers, body: form ? copyForm(form) : body ? JSON.stringify(body) : undefined, redirect: "error", keepalive: false, signal: init.signal || request?.signal });
      if (![401, 403].includes(response.status)) {
        if (videoCreate && response.ok && response.headers.get("content-type")?.includes("json")) {
          const result = await response.clone().json().catch(() => null);
          if (typeof result?.id === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(result.id)) {
            try {
              await this.vault.withLock(ref, async () => {
                const latest = await this.vault.get(ref);
                const jobs = Object.entries(latest.mediaJobs || {}).filter(([, j]) => Date.now() - j.at < 7 * 86400000).slice(-199);
                latest.mediaJobs = Object.fromEntries(jobs);
                latest.mediaJobs[result.id] = { groupId: selected.groupId, model: selected.model, keyId: key.id, at: Date.now() };
                await this.vault.put(ref, latest);
              }, init.signal);
            } catch {
              // The upstream already accepted a potentially charged job.
              // Return that success even if the local polling record failed;
              // turning it into a failure could cause the host to resubmit it.
              const warningHeaders = new Headers(response.headers);
              warningHeaders.set("x-zapi-job-record", "unavailable");
              response = new Response(response.body, { status: response.status, statusText: response.statusText, headers: warningHeaders });
            }
          }
        }
        return response;
      }
      await response.body?.cancel();
    }
    return jsonError(403, "Z-API 拒绝了该分组的密钥，请在管理页同步或重新登录");
  }
}

function copyForm(form) {
  const copy = new FormData();
  for (const [key, value] of form) copy.append(key, value);
  return copy;
}

function businessDate(timeZone = "Asia/Shanghai") {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  catch { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
}

function jsonError(status, message, signIn) {
  return Response.json({ error: { type: "zapi_connector_error", message } }, {
    status, ...(signIn ? { headers: { "x-magpie-sign-in": signIn } } : {}),
  });
}
