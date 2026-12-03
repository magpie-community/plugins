// magpie-plugin-omniai
//
// OmniAI（sub.omniai.cc）是 Sub2API 架构的 AI 网关：
//   - 面板 API：https://sub.omniai.cc/api/v1   （登录、key 管理、用量）
//   - 网关 API：https://sub.omniai.cc/v1        （OpenAI 兼容，模型列表也在这一侧）
//
// 这个插件做四件事：
//   1. 用邮箱 + 密码直接换面板 JWT（OmniAI 没有开验证码，可以纯 HTTP 登录）
//   2. 登录后保证账号下有一把 magpie 专用的 API key，没有就自动建
//   3. 用这把 key 拉 /v1/models，把模型清单交给 magpie
//   4. 每日签到：查 /api/checkin/status，未签就 POST /api/checkin 领取额度
//
// 签到的调度由 magpie 负责（auth.checkin 钩子，每个北京日调一次），插件只实现
// 「怎么签」，不做定时器。

const PROVIDER = "omniai";
const DEFAULT_BASE = "https://sub.omniai.cc";

// 动态拉取失败时的兜底模型（真机上这些 ID 都存在）
const FALLBACK_MODELS = [
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
];

// ---------------------------------------------------------------- HTTP

async function httpJson(url, { method = "GET", token, body, timeout = 15000 } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { ok: res.ok, status: res.status, json, text };
}

// Sub2API 统一用 {code, message, data} 包一层，这里拆掉
function unwrap(json) {
  if (json && typeof json === "object" && !Array.isArray(json) && "data" in json) {
    return json.data;
  }
  return json;
}

function errText(r) {
  const j = r?.json;
  return (
    j?.message ||
    j?.error?.message ||
    j?.error ||
    (r?.text ? String(r.text).slice(0, 160) : `HTTP ${r?.status ?? "?"}`)
  );
}

// ---------------------------------------------------------------- 面板接口

async function login(panelBase, email, password) {
  const r = await httpJson(`${panelBase}/auth/login`, {
    method: "POST",
    body: { email, password },
  });
  if (!r.ok) return { error: errText(r) };

  const data = unwrap(r.json) ?? {};
  // 开了两步验证时只会给 temp_token，没有 access_token
  if (!data.access_token) {
    if (data.temp_token) {
      return { error: "该账号开启了两步验证（2FA），本插件暂不支持，请改用 API key 方式登录" };
    }
    return { error: "登录响应里没有 access_token" };
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? "",
    user: data.user ?? null,
    expiresIn: data.expires_in ?? null,
  };
}

async function refreshSession(panelBase, refreshToken) {
  if (!refreshToken) return null;
  const r = await httpJson(`${panelBase}/auth/refresh`, {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  if (!r.ok) return null;
  const data = unwrap(r.json) ?? {};
  return data.access_token ? data : null;
}

async function currentUser(panelBase, token) {
  const r = await httpJson(`${panelBase}/auth/me`, { token });
  if (!r.ok) return null;
  return unwrap(r.json) ?? null;
}

async function listKeys(panelBase, token) {
  const r = await httpJson(`${panelBase}/keys`, { token });
  if (!r.ok) return { keys: [], error: errText(r) };
  const data = unwrap(r.json);
  const keys = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.keys)
        ? data.keys
        : [];
  return { keys };
}

function keyString(record) {
  if (!record || typeof record !== "object") return "";
  return String(record.key ?? record.api_key ?? record.apiKey ?? record.token ?? "").trim();
}

function keyUsable(record) {
  const k = keyString(record);
  if (!k) return false;
  const status = String(record.status ?? record.state ?? "").toLowerCase();
  if (status && status !== "active" && status !== "enabled" && status !== "normal") return false;
  // 有明确过期时间且已过期就不算
  const exp = record.expires_at ?? record.expired_at ?? null;
  if (exp) {
    const t = Date.parse(exp);
    if (Number.isFinite(t) && t < Date.now()) return false;
  }
  return true;
}

async function listGroups(panelBase, token) {
  const r = await httpJson(`${panelBase}/groups/available`, { token });
  if (!r.ok) return [];
  const data = unwrap(r.json);
  return Array.isArray(data) ? data : [];
}

async function createKey(panelBase, token, name, groupId) {
  const body = { name };
  if (Number.isFinite(Number(groupId)) && Number(groupId) > 0) {
    body.group_id = Number(groupId);
  }
  const r = await httpJson(`${panelBase}/keys`, {
    method: "POST",
    token,
    body,
  });
  if (!r.ok) return { error: errText(r) };
  const data = unwrap(r.json) ?? {};
  const key = keyString(data) || keyString(data?.api_key_record);
  if (!key) return { error: "创建成功但响应里没有 key 字段" };
  return { key, record: data };
}

// 保证账号下有一把 magpie 专用的 key。
//
// 只认 name 以 magpie- 开头的 key，不碰用户自己在面板里建的（那些可能绑着
// 特定分组、有特殊用途）。没有就新建一把，并自动挂到第一个可用分组上。
//
// 注意：面板里可能存在「分组已被删除」的 key —— status 仍是 active，但调用
// 会返回 403 GROUP_DELETED，所以候选 key 必须真探一次 /v1/models。
async function ensureKey(panelBase, apiBase, token, email) {
  const { keys } = await listKeys(panelBase, token);

  const own = keys.filter(
    (r) => keyUsable(r) && /^magpie[-_]/i.test(String(r.name ?? "")),
  );

  for (const record of own) {
    const k = keyString(record);
    try {
      const probe = await listModels(apiBase, k);
      if (probe.models.length > 0) {
        return {
          key: k,
          created: false,
          verified: true,
          total: keys.length,
          name: String(record.name ?? ""),
        };
      }
    } catch {
      // 这把不行，试下一把
    }
  }

  // 没有可用的 magpie 专用 key → 新建
  let groupId = null;
  try {
    const groups = await listGroups(panelBase, token);
    const usable = groups.filter(
      (g) => g && (g.status === undefined || g.status === "active"),
    );
    const first = usable[0] ?? groups[0];
    groupId = first ? (first.id ?? first.group_id ?? null) : null;
  } catch {
    groupId = null;
  }

  const local = String(email ?? "user").split("@")[0].replace(/[^\w.-]/g, "") || "user";
  const keyName = `magpie-${local}`;
  const made = await createKey(panelBase, token, keyName, groupId);
  if (made.error) return { error: made.error };

  try {
    const probe = await listModels(apiBase, made.key);
    if (probe.models.length > 0) {
      return {
        key: made.key,
        created: true,
        verified: true,
        total: keys.length + 1,
        name: keyName,
      };
    }
  } catch {
    // 落到下面统一报错
  }

  return {
    key: made.key,
    created: true,
    verified: false,
    name: keyName,
    warning: `已创建 ${keyName}，但未能通过 /v1/models 探测，可能需要在 OmniAI 面板里给它绑定分组`,
    total: keys.length + 1,
  };
}

// ---------------------------------------------------------------- 网关接口

async function listModels(apiBase, key) {
  const r = await httpJson(`${apiBase}/models`, { token: key });
  if (!r.ok) return { models: [], error: errText(r) };
  const data = unwrap(r.json);
  const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  const ids = arr
    .map((m) => (typeof m === "string" ? m : (m?.id ?? m?.name)))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
  return { models: [...new Set(ids)] };
}

// ---------------------------------------------------------------- 模型条目

function isClaude(id) {
  return /claude|sonnet|opus|haiku|fable/i.test(id);
}

// magpie 的 models 钩子读的是内部形状：能力放 capabilities，发给厂商的名字放 api.id
function modelEntry(id) {
  return {
    id,
    name: id,
    limit: { context: 200000, output: 32000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text"] },
    variants: {},
    api: { id, npm: isClaude(id) ? "@ai-sdk/anthropic" : "@ai-sdk/openai" },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      input: { text: true },
      output: { text: true },
    },
  };
}

function buildModelMap(ids) {
  const out = {};
  for (const id of ids) out[id] = modelEntry(id);
  return out;
}

// ---------------------------------------------------------------- 插件主体

export const OmniAIPlugin = async (input, options) => {
  const baseUrl = String(options?.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
  const panelBase = `${baseUrl}/api/v1`;
  const apiBase = `${baseUrl}/v1`;

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: "OmniAI",
        npm: "@ai-sdk/openai",
        api: apiBase,
        models: buildModelMap(FALLBACK_MODELS),
      };
    },

    auth: {
      provider: PROVIDER,

      methods: [
        {
          // OmniAI 没开 Turnstile / 腾讯验证码 / TOTP，可以直接用账号密码换 JWT
          type: "api",
          label: "OmniAI 账号登录（邮箱 + 密码，自动创建 key）",
          prompts: [
            {
              type: "text",
              key: "email",
              message: "OmniAI 登录邮箱（明文输入，方便核对）",
              placeholder: "you@example.com",
            },
            {
              type: "password",
              key: "password",
              message: "OmniAI 登录密码",
              placeholder: "••••••••",
            },
          ],
          async authorize(inputs) {
            const email = String(inputs?.email ?? "").trim();
            const password = String(inputs?.password ?? "");
            if (!email || !password) {
              return { type: "failed", error: "需要填写邮箱和密码" };
            }

            let session;
            try {
              session = await login(panelBase, email, password);
            } catch (err) {
              return { type: "failed", error: `无法连接 OmniAI：${String(err?.message ?? err)}` };
            }
            if (session.error) return { type: "failed", error: session.error };

            const accessToken = session.accessToken;
            const refreshToken = session.refreshToken;

            // 顺手拿一下账号信息，确认令牌可用并取回余额
            let me = null;
            try {
              me = await currentUser(panelBase, accessToken);
            } catch {
              me = null;
            }
            if (!me) {
              return { type: "failed", error: "登录成功但令牌校验失败（/auth/me 未通过）" };
            }

            let keyInfo;
            try {
              keyInfo = await ensureKey(panelBase, apiBase, accessToken, email);
            } catch (err) {
              return { type: "failed", error: `获取 API key 失败：${String(err?.message ?? err)}` };
            }
            if (keyInfo.error) {
              return { type: "failed", error: `获取 API key 失败：${keyInfo.error}` };
            }
            if (keyInfo.verified === false && keyInfo.warning) {
              return { type: "failed", error: keyInfo.warning };
            }

            return {
              type: "success",
              key: keyInfo.key,
              accountId: email,
              metadata: {
                email,
                accessToken,
                refreshToken,
                keyCreated: Boolean(keyInfo.created),
                userId: me?.id ?? null,
              },
            };
          },
        },
        {
          type: "api",
          label: "OmniAI API key",
          placeholder: "sk-…",
        },
      ],

      // 余额 / 用量。OmniAI 的 /auth/me 带余额字段，直接读它。
      async usage(getAuth) {
        const auth = await getAuth();
        if (!auth) return { windows: [] };

        let token = String(auth?.metadata?.accessToken ?? "").trim();
        if (!token) return { windows: [] };

        let me = null;
        try {
          me = await currentUser(panelBase, token);
        } catch {
          me = null;
        }

        // 令牌过期就用 refresh_token 续一次
        if (!me && auth?.metadata?.refreshToken) {
          try {
            const next = await refreshSession(panelBase, auth.metadata.refreshToken);
            if (next?.access_token) {
              token = next.access_token;
              me = await currentUser(panelBase, token);
            }
          } catch {
            me = null;
          }
        }
        if (!me) return { windows: [] };

        const windows = [];
        const balance = Number(me.balance ?? me.quota?.remaining ?? me.wallet?.balance);
        const unit = String(me.unit ?? me.quota?.unit ?? "USD");

        if (Number.isFinite(balance)) {
          windows.push({
            name: "余额",
            display: `${balance.toFixed(2)} ${unit}`,
            aside: true,
          });
        }

        // /auth/me 没有分组字段，但带并发上限，这个对账号卡片更有用
        const concurrency = Number(me.concurrency);
        if (Number.isFinite(concurrency) && concurrency > 0) {
          windows.push({ name: "并发上限", display: String(concurrency), aside: true });
        }

        const out = { plan: null, windows };
        if (Number.isFinite(balance)) out.balance = `${balance.toFixed(2)} ${unit}`;
        return out;
      },

      // 每日签到。
      //
      // OmniAI 的签到不在 /api/v1 下，是一个独立页面：
      //   页面  https://sub.omniai.cc/checkin/?user_id=...
      //   状态  GET  /api/checkin/status?month=YYYY-MM
      //   签到  POST /api/checkin            → { amount }
      // 鉴权用的是面板的 access_token（页面从 localStorage.auth_token 读同一个值）。
      //
      // 规则：连续签到每天多领 $10，首日 $288，次日 $298。
      async checkin(getAuth) {
        const auth = await getAuth();
        const token = String(
          auth?.metadata?.accessToken ?? auth?.access ?? auth?.accessToken ?? "",
        ).trim();
        if (!token) {
          return { outcome: "failed", message: "未登录，无法签到（先 magpie plugin login omniai）" };
        }

        let status;
        try {
          const r = await httpJson(`${baseUrl}/api/checkin/status`, { token });
          if (!r.ok) {
            return { outcome: "failed", message: `读取签到状态失败：${errText(r)}` };
          }
          status = unwrap(r.json) ?? {};
        } catch (err) {
          return { outcome: "failed", message: `无法访问签到接口：${String(err?.message ?? err)}` };
        }

        if (status.enabled === false) {
          return { outcome: "inactive", message: "OmniAI 当前没有开启每日签到" };
        }

        const streak = Number(status.streak);
        const total = Number(status.amount);

        if (status.checked_in === true || status.can_checkin === false) {
          const bits = ["今天已签到"];
          if (Number.isFinite(streak) && streak > 0) bits.push(`连续 ${streak} 天`);
          if (Number.isFinite(total)) bits.push(`累计额度 $${total.toFixed(2)}`);
          return {
            outcome: "done",
            ...(Number.isFinite(streak) ? { streak } : {}),
            message: bits.join("，"),
          };
        }

        let claimed;
        try {
          const r = await httpJson(`${baseUrl}/api/checkin`, { method: "POST", token });
          if (!r.ok) {
            const msg = errText(r);
            if (/已签|already/i.test(msg)) {
              return { outcome: "done", message: `今天已签到（${msg}）` };
            }
            return { outcome: "failed", message: `签到失败：${msg}` };
          }
          claimed = unwrap(r.json) ?? {};
        } catch (err) {
          return { outcome: "failed", message: `签到请求失败：${String(err?.message ?? err)}` };
        }

        const amount = Number(claimed.amount);
        return {
          outcome: "claimed",
          ...(Number.isFinite(amount) ? { credit: amount } : {}),
          ...(Number.isFinite(streak) ? { streak: streak + 1 } : {}),
          message: `签到成功，获得 $${Number.isFinite(amount) ? amount.toFixed(2) : "?"} 额度`,
        };
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const key = String(
          auth?.key ?? auth?.apiKey ?? auth?.metadata?.apiKey ?? "",
        ).trim();
        if (!key) return provider.models;

        try {
          const { models } = await listModels(apiBase, key);
          if (!models.length) return provider.models;
          return buildModelMap(models);
        } catch {
          return provider.models;
        }
      },
    },
  };
};

// magpie 扫描导出时取函数，命名导出和默认导出都给一份，避免加载方式差异
export default OmniAIPlugin;

export const _internal = {
  PROVIDER,
  DEFAULT_BASE,
  httpJson,
  unwrap,
  login,
  refreshSession,
  currentUser,
  listKeys,
  keyUsable,
  keyString,
  listGroups,
  createKey,
  ensureKey,
  listModels,
  modelEntry,
  buildModelMap,
};
