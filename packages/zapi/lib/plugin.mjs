import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { Connector } from "./connector.mjs";
import { ZapiClient, SITE, PROVIDER, safeMessage } from "./client.mjs";
import { Vault } from "./vault.mjs";
import { FAMILY_NAMES } from "./models.mjs";
import { accountName, keyToggle } from "./keys.mjs";
import { openModelPicker } from "./picker.mjs";
import { browserLogin } from "./login.mjs";

const icon = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#202522"/><path d="M17 19h30v7L27 40h20v7H17v-7l20-14H17z" fill="#fff"/><circle cx="49" cy="15" r="5" fill="#84cc96"/></svg>',
);

export const nativeOptions = [
  ...["openai", "claude", "gemini", "grok"].map(family => [
    `only_${family}`, `Show only ${FAMILY_NAMES[family]}`, `分类 · 只看 ${FAMILY_NAMES[family]}${family === "openai" ? " / GPT / Codex" : ""}`,
    "打开后只列出这一类模型；同时打开多类时取并集，全部关闭时显示所有分类。保存并刷新模型后生效，也限制实际请求。", false,
  ]),
  ["hide_images", "Hide image models", "隐藏图像模型", "从图像生成选择器隐藏图像模型，并拒绝其请求。", false],
  ["hide_videos", "Hide video models", "隐藏视频模型", "从视频生成选择器隐藏视频模型，并拒绝其请求。", false],
  ["cheapest_only", "Lowest rate per model", "同名模型仅保留最低倍率", "同名模型只列出当前倍率最低的分组；线路质量可能不同。关闭后显示全部分组。", false],
  ["show_site_health", "Show website channel health", "显示官网连通性", "在账号卡片显示官网渠道监测的状态、样本模型、延迟、7天可用率和监测时间；不会自动发送收费测试。", true],
].map(([key, label, zh, description, enabled]) => ({
  key, label, labels: { zh }, description, descriptions: { zh: description },
  default: enabled, filtersModels: key !== "show_site_health",
}));

// Magpie passes its configuration directory, not an agent's checkout. Outside
// Magpie, use the normal user configuration location; never write into source.
export function dataDirectory(input = {}, env = process.env) {
  if (input.project?.id === "magpie" && input.directory) return input.directory;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie");
}

function signInMethod(connector) {
  return {
    type: "api",
    keyless: true,
    label: "账号密码登录",
    prompts: [
      { type: "text", key: "email", message: "Z-API 登录邮箱", placeholder: "name@example.com",
        validate: value => /^\S+@\S+\.\S+$/.test(value?.trim() || "") ? undefined : "请输入有效的登录邮箱" },
      { type: "password", key: "password", message: "登录密码（仅用于本次登录）",
        validate: value => value ? undefined : "请输入密码" },
      {
        type: "text", key: "code",
        message: "两步验证动态码（已开启时填写，未开启请留空）",
        placeholder: "输入验证器中的 6–8 位数字；未开启可留空",
        validate: value => !value?.trim() || /^\d{6,8}$/.test(value.trim()) ? undefined
          : "请输入 6–8 位数字动态码，或清空后登录未开启两步验证的账号",
      },
    ],
    async authorize(inputs, context = {}) {
      try {
        // A success with refresh is an OAuth account in Magpie, even when
        // the login method is a keyless native form. Do not return `key`.
        return await connector.signIn(inputs, context.signal);
      } catch (error) {
        return { type: "failed", error: safeMessage(error.message) };
      } finally {
        if (inputs) { inputs.password = ""; inputs.code = ""; }
      }
    },
  };
}

function browserMethod(connector) {
  return {
    type: "oauth",
    label: "打开浏览器登录",
    async authorize(_inputs, context = {}) {
      const login = await browserLogin(connector, { signal: context.signal });
      return { ...login, async callback(code, callbackContext = {}) { return login.callback(code, callbackContext); } };
    },
  };
}

function registrationMethod() {
  return {
    type: "oauth",
    label: "立即注册",
    async authorize() {
      const instructions = "注册完成后返回 Magpie，取消此步骤，再选择账号密码登录。";
      return {
        url: `${SITE}/register?aff=S6HWZVHQ8SGP`,
        instructions,
        method: "auto",
        async callback(_code, context = {}) {
          await delay(300000, undefined, { signal: context.signal, ref: false }).catch(() => {});
          return { type: "failed", error: instructions };
        },
      };
    },
  };
}

function modelPickerMethod(connector) {
  const accounts = [...(connector.accounts?.values() ?? [])];
  return {
    type: "oauth",
    label: "按账号快选模型",
    prompts: [{
      type: "select", key: "account", message: "选择要设置模型的账号",
      options: accounts.map(({ ref, user }) => ({ value: ref, label: accountName(user) })),
    }],
    async authorize(inputs, context = {}) {
      const account = accounts.find(item => item.ref === inputs?.account);
      if (!account) throw new Error("请选择已登录的账号");
      return openModelPicker(connector, account.ref, accountName(account.user), { signal: context.signal });
    },
  };
}

export async function createPlugin(input = {}, options = {}, services = {}) {
  const groupOptions = () => (connector.groups?.() || []).map(group => ({
    key: `hide_group_${group.id}`, label: `Hide group ${group.id}`, labels: { zh: `隐藏分组 · ${group.name}` },
    description: `隐藏 ${group.name} 下的全部模型；适用于所有已登录账号，不会删除网站 Key。`,
    default: false, filtersModels: true,
  }));
  // The host keeps 16 switches. Named API controls take priority over the
  // coarse group shortcuts. Extra APIs use a native form, never disappear.
  const keyItems = () => connector.keyControls?.() || [];
  const visibleKeys = () => (connector.nativeKeys?.() || keyItems()).slice(0, 16 - nativeOptions.length);
  const extraKeys = () => {
    const visible = new Set(visibleKeys().map(item => item.key));
    return keyItems().filter(item => !visible.has(item.key));
  };
  const declaredOptions = () => {
    const keys = visibleKeys().map(keyToggle);
    return [...nativeOptions, ...keys, ...groupOptions().slice(0, 16 - nativeOptions.length - keys.length)];
  };
  const liveOptions = () => {
    const values = { ...options };
    for (const option of declaredOptions()) {
      values[option.key] = input.magpie?.option?.(PROVIDER, option.key) ?? options[option.key] ?? option.default;
    }
    return values;
  };
  const connector = services.connector ?? new Connector({
    vault: services.vault ?? new Vault(dataDirectory(input)),
    client: services.client ?? new ZapiClient(),
    options: liveOptions,
  });
  const overflowMethod = () => {
    const extra = extraKeys();
    if (!extra.length) return [];
    return [{
      type: "api", keyless: true, label: "更多 API · 本机启停管理（无需密码）",
      prompts: [{
        type: "select", key: "api", message: "选择 API（下方原生开关未列出的 API）",
        options: extra.map(item => ({
          value: item.key, label: `${item.name} (#${item.id}) · ${accountName(item.user)}`,
          hint: `${item.group} · ${item.disabled ? "本机已停用" : "本机启用"}`,
        })),
      }, {
        type: "select", key: "action", message: "只调整本机使用范围，官网 API 保留",
        options: [{ value: "disable", label: "本机停用" }, { value: "enable", label: "本机启用" }],
      }],
      async authorize(inputs, context = {}) {
        try {
          const item = extraKeys().find(item => item.key === inputs?.api);
          if (!item || !["disable", "enable"].includes(inputs?.action)) throw new Error("API 列表已变化，请重新打开管理入口");
          await connector.setKeyDisabled(item.ref, item.id, inputs.action === "disable", context.signal);
          return connector.authOf(item.ref, await connector.vault.get(item.ref));
        } catch (error) { return { type: "failed", error: safeMessage(error.message) }; }
      },
    }];
  };

  return {
    config: async cfg => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {};
      const provider = cfg.provider[PROVIDER];
      provider.name ??= "Z-API";
      provider.npm ??= "@ai-sdk/openai-compatible";
      provider.api ??= `${SITE}/v1`;
      provider.models ??= {};
    },
    auth: {
      provider: PROVIDER,
      single: false,
      icon,
      maxConcurrency: 4,
      refreshLead: 5 * 60 * 1000,
      rotating: true,
      refresh: auth => connector.refresh(auth),
      get options() { return declaredOptions(); },
      importFrom: "Z-API 本机加密账号引用",
      async import(texts) {
        const results = [];
        for (const text of Array.isArray(texts) ? texts : [texts]) {
          try {
            const saved = JSON.parse(text);
            if (saved.format !== "zapi-local-account-v1") throw new Error("文件不是 Z-API 本机账号引用");
            const data = await connector.session(saved.zapiVault);
            const user = await connector.client.me(data.access);
            if (String(user.id) !== String(data.user.id)) throw new Error("账号身份不匹配");
            results.push(connector.authOf(saved.zapiVault, data));
          } catch (error) {
            results.push({ type: "failed", error: safeMessage(error.message) });
          }
        }
        return results;
      },
      get methods() {
        return [signInMethod(connector), browserMethod(connector), registrationMethod(),
          ...(connector.accounts?.size ? [modelPickerMethod(connector)] : []), ...overflowMethod()];
      },
      async loader(getAuth) {
        if (!await getAuth()) return {};
        return {
          apiKey: "",
          // A shared baseURL would send different protocols to the wrong path.
          fetch: async (url, init) => connector.forward(await getAuth(), url, init),
        };
      },
      usage: async (getAuth, _provider, context = {}) => connector.usage(await getAuth(), context.signal),
      checkin: async getAuth => connector.checkin(await getAuth(), AbortSignal.timeout(15000)),
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth, signal } = {}) {
        if (!auth) return provider.models;
        const deadline = AbortSignal.timeout(12000);
        return connector.models(auth, provider.models, {
          force: true,
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        });
      },
    },
  };
}
