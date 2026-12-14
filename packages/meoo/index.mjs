// magpie 插件完整模板
//
// 九项全实现，一项不缺。复制后改 PROVIDER / BASE / 各 TODO 即可。
//
// ⚠ 这份模板是**一个供应商**的形态。如果同一厂商有国内 / 国际两套云、
//   而且必须是 magpie 里的两张卡（两组登录态并存），别在这份上打补丁 ——
//   照 MULTI-PROVIDER.md 的 makePlugin(SITE) 骨架重写，五条铁律照抄。
//
// ═══════════════════════════════════════════════════════════════════════
// 九项清单
// ═══════════════════════════════════════════════════════════════════════
//
//  钩子（magpie 会调）
//   ① config(cfg)                     声明 provider + 静态模型表
//   ② auth.methods[].authorize()      登录
//   ③ auth.refresh(auth, provider)    续期
//   ④ auth.loader(getAuth, provider)  请求接管
//   ⑤ auth.usage(getAuth, provider)   额度 → 卡片进度条
//   ⑥ auth.checkin(getAuth, provider) 签到
//   ⑦ provider.models(provider,{auth}) 每账号目录
//   ⑧ "chat.headers"(input, output)   每请求加头
//
//  数据字段（不是钩子但决定 UI）
//   ⑨ accountId / uid                 卡片显示名 + 同名区分
//      auth.icon / magpie.icon         卡片图标
//      auth.maxConcurrency             并发数
//
// ═══════════════════════════════════════════════════════════════════════
// 三条铁律
// ═══════════════════════════════════════════════════════════════════════
//
// 1. config.models 必须有内容 —— 未登录也要有，否则显示 "0 models"
// 2. authorize() 立刻返回 —— 真正等登录的是 callback()，否则和 magpie 死锁
// 3. refresh 返回的是合并 —— client.auth.set 是整体替换，两者不同
//
// ═══════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════
// ⚠ 这是一个模板 —— 改完下面三行才有意义
// ═══════════════════════════════════════════════════════════════════════
//
//   PROVIDER        改成厂商自己的 id（agent 用 <id>/<model> 命名）
//   PROVIDER_NAME   供应商名 —— 必须 <中文> <English>，英文照抄厂商官方品牌写法
//                   （插件卡片标题是 package.json 的 name，同一套约定）
//   BASE            上游 API 基址
//
// 然后实现 index.mjs 底部的五个 TODO 函数。
//
// ═══════════════════════════════════════════════════════════════════════

// ── 额度窗口的构造器 ─────────────────────────────────────────────────
// 见 src/quota.mjs：它把「写错不报错、但 GUI 和智能路由会坏」的五类写法变成运行时错误。
// 派生仓库把 src/ 一起带走即可（GUIDE 第 1 步已写明）。
import { usage as buildUsage, usageWindow } from "./src/quota.mjs"
import { createRefreshLock } from "./src/refresh-lock.mjs"
import { createUsageCache } from "./src/usage-cache.mjs"
import { rewriteRefusal } from "./src/status.mjs"
import { uidOf } from "./src/credential.mjs"
import { MAX_BODY_BYTES, isChatCompletionUrl, shrinkBodyText } from "./src/body-shrink.mjs"
import { recoverCheckinCookie } from "./src/checkin-cookie.mjs"

// ── 配置 ──────────────────────────────────────────────────────────────

const PROVIDER = "meoo" // ⚠ 改成厂商 id，如 "huawei"
const PROVIDER_NAME = "秒悟 Meoo" // ⚠ 改成 <中文> <English>，英文照抄厂商官方写法
const BASE = "https://meoo.com"
const GATEWAY = "https://api.meoo.host/meoo-ai/compatible-mode/v1" // 模型网关（项目 AK 调用）
const SDK = "@ai-sdk/openai-compatible" // 决定 API 形状，见下表
const REFRESH_LEAD_MS = 5 * 60_000

// npm 包 → API 形状
//   @ai-sdk/anthropic        → Anthropic Messages  /messages
//   @ai-sdk/openai           → OpenAI Responses    /responses
//   @ai-sdk/google           → Gemini              /models/<id>:streamGenerateContent
//   @ai-sdk/openai-compatible → Chat completions   /chat/completions

// ── 模型表 ────────────────────────────────────────────────────────────

/**
 * [id, 显示名, 上下文窗口, 最大输出, 费率{输入,输出,缓存}, 多模态, reasoning]
 *
 * 费率来自官方 pricing.md 的「语言积分扣减标准」（积分 / 1k tokens），
 * 这里换算成 magpie 的 cost 口径（USD / 1M tokens）。Meoo 没公开积分→法币
 * 的兑换价，按官方新人首月 5000 积分 ≈ ¥15（Lite 月费 ¥29/20000 积分的
 * 每积分单价）折算：1 积分 ≈ ¥0.00145 ≈ $0.0002（2026-11 实测口径）。
 * 上下文/最大输出来自官方 models.md 的声明（未声明的用同系列值兜底）。
 * 实测工具调用（tool_calls）全部支持（qwen3.8-flash 一手验证，其余按系列）。
 */
const CREDIT_USD = 0.0002 // 1 积分 ≈ $0.0002（ Lite ¥29/月 ÷ 20000 积分 ÷ 汇率 ）
const perK = (n) => n * 1000 * CREDIT_USD // 积分/1k tokens → USD/1M tokens

const MODELS = [
  //                     id                          显示名                 上下文      最大输出  输入    输出   缓存   多模态  reasoning
  ["qwen3.8-flash", "Qwen3.8 Flash", 1_000_000, 65_536, 0.8, 2.7, 0.1, true, true],
  ["qwen3.8-max", "Qwen3.8 Max", 1_000_000, 65_536, 12, 36, 1, true, false],
  ["qwen3.7-max", "Qwen3.7 Max", 262_144, 65_536, 6, 18, 0.6, false, true],
  ["qwen3.7-plus", "Qwen3.7 Plus", 262_144, 65_536, 1.6, 6.4, 0.16, true, false],
  // qwen4-max-preview 不进表：实测 403 Access denied，且上游已把它换成 qwen4-max
  // （2026-11-20 白名单实测）。kimi 系同期也被移出白名单（kimi-k3.1-pro 等请求
  // 回 MODEL_NOT_SUPPORTED），不再出现在表里。上游再放开时随实时目录自动出现。
  ["deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash", 1_000_000, 65_536, 2, 8, 0.2, true, false],
  ["deepseek-v4-pro-0813", "DeepSeek V4 Pro", 1_000_000, 384_000, 9, 27, 0.9, false, true],
  ["deepseek-v4-flash-0731", "DeepSeek V4 Flash", 1_000_000, 384_000, 3, 9, 0.3, false, true],
  ["glm-5.2", "GLM-5.2", 1_000_000, 65_536, 8, 28, 2, false, false],
  ["glm-5.2-fast-preview", "GLM-5.2 Fast Preview", 1_000_000, 65_536, 16, 56, 4, false, true],
]

/**
 * 思考档位：AI SDK 的 openai-compatible 线把 reasoningEffort 映射成请求体的
 * reasoning_effort，对应会话 UI 的 快速 / 适中 / 极致 三档。
 * 2026-11 用 qwen3.8-flash 实测三档都被网关接受且真实改变思考长度；
 * 不带该参数时走上游默认思考。只给 capabilities.reasoning 为真的模型挂档位。
 */
const REASONING_VARIANTS = {
  low: { reasoningEffort: "low" },
  medium: { reasoningEffort: "medium" },
  high: { reasoningEffort: "high" },
}

/** 静态模型表（未登录 / 拉取失败时兜底） */
function staticModels() {
  const out = {}
  for (const [id, name, context, output, inRate, outRate, cacheRate, multimodal, reasoning] of MODELS) {
    out[id] = {
      id,
      name,
      api: { id, url: BASE, npm: SDK },
      status: "active",
      cost: {
        input: perK(inRate),
        output: perK(outRate),
        cache: { read: perK(cacheRate), write: 0 },
      },
      limit: { context, output },
      // 思考档位可选值（magpie 模型条目的 variants 字段）：不挂就没有 快速/适中/极致。
      ...(reasoning ? { variants: REASONING_VARIANTS } : {}),
      // config 钩子的静态模型走 modalities；capabilities.input 是 provider.models 路径的字段。
      // 两个都写，避免「只写 capabilities 而 config 路径读不到模态」。
      modalities: { input: ["text"], output: ["text"] },
      capabilities: {
        temperature: true,
        reasoning,
        toolcall: true, // 2026-11 实测：qwen3.8-flash 返回标准 tool_calls
        attachment: multimodal,
        // HOOKS 十一之三：五个模态键必须显式写布尔（省略 image ≠ text）
        input: { text: true, image: multimodal, audio: false, video: false, pdf: multimodal },
        output: { text: true },
      },
    }
  }
  return out
}

// ── 插件入口 ──────────────────────────────────────────────────────────

export const MeooAuthPlugin = async (_ctx, _options = {}) => {
  // 测试注入 fetch 走 _options（普通对象）。⚠ 不能用 _ctx.client.fetchImpl：
  // magpie 的 client 是 Proxy，未知字段返回 stub 函数（调用得 { data: undefined }，
  // 不是 Response），且读它的属性可能触发 Symbol.toPrimitive 异常。
  const http = typeof _options?.fetchImpl === "function" ? _options.fetchImpl : fetch
  // 宿主判定：magpie 会传 _ctx.magpie（插件选项入口）；OpenCode 的入参没有它。
  // 受控浏览器登录带 opened:true（magpie 专用），OpenCode 侧不暴露，避免双开浏览器。
  const inMagpie = Boolean(_ctx?.magpie)
  // 同一 refresh_token 的并发续期合并成一次，成功后 60 秒内回放结果。
  // 键必须是凭据身份（refresh_token），不能用 provider id —— 同渠道多账号会串结果。
  const refreshLock = createRefreshLock({ replayMs: 60_000 })
  // 登录补任务与每日签到可能同时触发；同账号共享同一 Promise，不回放成功结果。
  const checkinLock = createRefreshLock({ replayMs: 0 })

  // 额度卡片会被频繁刷新：成功 60 秒、失败 5 秒，同 key 并发合并。
  // key 用凭据身份，不能用 provider id —— 同渠道多账号会串额度。
  const usageCache = createUsageCache({ ttlMs: 60_000, failTtlMs: 5_000 })

  // _ctx 是宿主给的上下文：{ client, directory, … }。
  // 打日志用 _ctx?.client?.app?.log?.({ service, level, message })。
  //
  // ⚠ 不要往 magpie 的目录里写任何东西（包括它自己的 ~/.cache/magpie/*.json）：
  //   那份文件属于 magpie。插件只读，不写。
  //   卡片标题、「源码」按钮、市场文案的载体是 registry 条目，见 registry-entry.json。

  return {

  // ═══ ① 声明 provider ══════════════════════════════════════════════
  config: async (cfg) => {
    cfg.provider ??= {}
    // ⚠ 用 ??= ，不要覆盖用户在 plugins.json 里配的
    cfg.provider[PROVIDER] ??= {
      name: PROVIDER_NAME,
      npm: SDK,
      api: BASE,
      models: staticModels(), // ⚠ 未登录时也必须有内容
    }
  },

  auth: {
    provider: PROVIDER,

    // ── 数据字段（不是钩子）────────────────────────────────────────
    // ⚠ 图标要写两份，缺一份就有地方显示灰方块：
    //   这里 auth.icon        → 供应商列表那一行、用量概览的卡
    //   package.json 的
    //     magpie.icon        → 插件列表那一行、插件详情页左上角
    //   两处内容一样，直接抄同一份 data URI。见 HOOKS.md「插件自己的图标」。
    icon: "data:image/png;base64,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",
    maxConcurrency: 4, // 1-1000
    refreshLead: REFRESH_LEAD_MS,
    // 不加 auth.rotating：Meoo 的 accountFrom 里 refresh 恒为空，exchangeRefresh 会抛
    // 「个人 AK 不支持刷新」；magpie 的 rotating 不是 no-op，它会让登录态不进备份/同步
    // （magpie #5583），对静态 AK 是反向效果。真有一次性的 refresh token 时再加。

    // ── provider 级开关：auth.options（可选，下面的示例取消注释就生效）─────
    //
    // magpie ≥ 0.1.2985 才认这个字段：旧版**忽略**它（开关不显示，按 `default` 走）。
    // 所以开关只能用来切换「可选行为」，不能拿它当唯一入口 —— 默认值必须是能用的。
    //
    // options: [
    //   {
    //     key: "<开关名>",                 // ⚠ 你自己的稳定键名，别跟着文案改
    //     label: "<面板上的名字>",
    //     description: "<一句话说清打开后会怎样>",
    //     default: false,
    //     placement: "top",                // ≥ 0.1.2985 才置顶；旧版忽略此字段，回退到面板底部
    //   },
    // ],
    //
    // ⚠ 切换开关**不会重跑插件工厂** —— 工厂只在插件加载时执行一次。
    //   把选项值在工厂里读成 `const on = …` 会永远停在旧值；必须在使用点实时读：
    //
    //     const on = _ctx?.magpie?.option?.(PROVIDER, "<开关名>") === true
    //
    //   `_ctx` 就是**插件工厂的第一个参数**（`export async function MeooAuthPlugin(_ctx = {}, _options = {})`），
    //   契约里写作 `input.magpie.option(provider, key)` —— 是同一个东西，**不是**某个钩子收到的入参。
    //   宿主在插件函数里能拿到 `_ctx.magpie`；测试里 `_ctx` 可能是 `{}`，必须可选链兜底（读不到 = false）。
    //   这段示例**只声明不读取**：派生仓库按自己的开关名在使用点去读，别照抄字符串。

    // ═══ ② 登录 ═══════════════════════════════════════════════════
    methods: [
      {
        type: "oauth",
        label: `${PROVIDER_NAME} 设备授权登录`,
        async authorize() {
          const flow = await startLoginFlow(http);
          return {
            url: flow.url, // magpie 打开这个地址（meoo.com/cli/login?session_id=…）
            instructions:
              "在打开的页面里登录 Meoo 并确认授权，本窗口会自动继续。" +
              "登录后若要领每日积分，再在「补充 Cookie」里粘贴网页 Cookie。",
            method: "auto",
            opened: false,

            async callback() {
              const t = await flow.result;
              if (!t) return { type: "failed", error: "登录超时或被拒绝" };

              // 自动开通项目拿项目 AK（网关凭证）。失败不挡登录：账号先落库，
              // projectAk 之后由 models/usage 的懒开通补上。
              let extra = {};
              try {
                const got = await ensureProjectAk({ apiKey: t.apiKey, userId: t.userId }, http);
                extra = { projectAk: got.projectAk, project: got.project };
              } catch (e) {
                // 云额度满 / 初始化慢等情况：账号照常登录；
                // 但显式指定 MEOO_PROJECT_ID 时要把错误交给用户，不能静默换项目。
                const failed = failedForExplicitProject(e);
                if (failed) return failed;
              }
              return { ...accountFrom(t, extra), type: "success" };
            },
          };
        },
      },

      ...(inMagpie ? [
      // Cookie 登录（推荐）：自动开浏览器让用户登录，取回的 Cookie 一步完成
      // 「身份 + 个人 AK + 签到凭据」。没有可用浏览器时报错引导粘贴方式。
      {
        type: "oauth",
        label: `${PROVIDER_NAME} 浏览器登录（自动取 Cookie，含签到）`,
        async authorize() {
          return {
            url: `${BASE}/`,
            instructions:
              "在打开的浏览器里登录 Meoo（手机号/支付宝等），登录成功后本窗口自动继续。" +
              "Cookie 会自动取回并完成全部登录；若自动开浏览器失败，改用「粘贴」方式。",
            method: "auto",
            // true = 插件自己开了受控浏览器（chromiumLogin 会 spawn Chrome），
            // magpie 不要再用系统默认浏览器打开 url —— 否则 Chrome + Safari 双开。
            opened: true,

            async callback(_input, { signal } = {}) {
              const { findBrowser, chromiumLogin } = await import("./src/browser-login.mjs");
              const browser = findBrowser();
              if (!browser) {
                return { type: "failed", error: "没有找到 Chrome/Edge 等 Chromium 浏览器；请用「粘贴」方式手动给 Cookie" };
              }
              // 登录态不看 cookie 名字（埋点 cookie 打开页面就有，猜名字会误判，
              // user/me 未登录也是 200 + data:null）——直接打 user/me 验证，
              // data 非空才是真登录。每秒试一次，直到用户在窗口里完成登录。
              let lastCookie = "";
              const grabbed = await chromiumLogin({
                browser,
                url: `${BASE}/`,
                cookieNames: [], // 收所有非空 Cookie（埋点也带上，登录接口要整套）
                timeoutMs: 5 * 60_000,
                signal,
                until: async (cookies, found) => {
                  const header = Object.entries(found).map(([k, v]) => `${k}=${v}`).join("; ");
                  if (!header || header === lastCookie) return false; // 没变化就不打接口
                  lastCookie = header;
                  try {
                    const res = await fetch(`${BASE}/api/v1/user/me`, {
                      headers: { Cookie: header, Referer: `${BASE}/`, Accept: "application/json" },
                      signal: AbortSignal.timeout(8000),
                    });
                    const body = await res.json().catch(() => null);
                    return Boolean(body?.data); // data 非空 = 已登录
                  } catch {
                    return false;
                  }
                },
              });
              const cookieHeader = grabbed.cookie;
              const t = await loginByCookie(cookieHeader, http);
              // 项目 AK 一起开通（失败不挡登录）
              let extra = {};
              if (t.apiKey) {
                try {
                  const got = await ensureProjectAk({ apiKey: t.apiKey, userId: t.userId }, http);
                  extra = { projectAk: got.projectAk, project: got.project };
                } catch (e) {
                  const failed = failedForExplicitProject(e);
                  if (failed) return failed;
                }
              }
              return { ...accountFrom(t, { cookie: cookieHeader, ...extra }), type: "success" };
            },
          };
        },
      },

      ] : []),

      // Cookie 手动粘贴（自动开浏览器失败时的兜底）
      {
        type: "oauth",
        label: `${PROVIDER_NAME} 粘贴网页 Cookie（签到 + 登录）`,
        prompts: [
          {
            type: "text",
            key: "cookie",
            message: "粘贴 meoo.com 的整段 Cookie（F12 → Network → 任意请求 → Cookie 请求头整段复制）",
            placeholder: "acw_tc=…; cdn_sec_tc=…; SESSION=…; …",
          },
        ],
        async authorize(inputs) {
          const jar = String(inputs?.cookie || "").trim();
          if (!jar) return { type: "failed", error: "没有输入 Cookie" };
          let t;
          try {
            t = await loginByCookie(jar, http);
          } catch (e) {
            return { type: "failed", error: String(e?.message ?? e) };
          }
          let extra = {};
          if (t.apiKey) {
            try {
              const got = await ensureProjectAk({ apiKey: t.apiKey, userId: t.userId }, http);
              extra = { projectAk: got.projectAk, project: got.project };
            } catch (e) {
              const failed = failedForExplicitProject(e);
              if (failed) return failed;
            }
          }
          return { ...accountFrom(t, { cookie: t.cookie, ...extra }), type: "success" };
        },
      },

      // 手动粘贴：个人 AK（meoo_ak_…）或带补充信息的 JSON。
      {
        type: "api",
        label: `${PROVIDER_NAME} 个人 AK / Cookie 粘贴`,
        prompts: [
          {
            type: "text",
            key: "value",
            message: "粘贴个人 AK（meoo_ak_…）或完整 JSON（含 apiKey/cookie/projectAk）",
            placeholder: "meoo_ak_… 或 {\"apiKey\":\"…\",\"cookie\":\"…\"}",
          },
        ],
        async authorize(inputs) {
          const value = String(inputs?.value || "").trim();
          if (!value) return { type: "failed", error: "没有输入任何内容" };
          // 整段 JSON：直接当快照收下。
          if (value.startsWith("{")) {
            try {
              const parsed = JSON.parse(value);
              if (typeof parsed.apiKey !== "string" || !parsed.apiKey) {
                return { type: "failed", error: "JSON 里没有 apiKey 字段" };
              }
              return accountFrom(
                { apiKey: parsed.apiKey, userId: parsed.userId || "", username: parsed.username || "" },
                { ...(parsed.cookie ? { cookie: parsed.cookie } : {}), ...(parsed.projectAk ? { projectAk: parsed.projectAk } : {}) },
              );
            } catch {
              return { type: "failed", error: "以 { 开头但不是合法 JSON" };
          }
          }
          // 裸 AK：验证一下身份再收。
          if (!/^meoo_ak_/.test(value)) {
            return { type: "failed", error: "个人 AK 应以 meoo_ak_ 开头（项目 AK 调不了身份接口）" };
          }
          let who = {};
          try {
            who = await identity(value, {}, http);
          } catch (e) {
            return { type: "failed", error: `AK 验证失败: ${e?.message ?? e}` };
          }
          const userId = String(who?.userId || who?.id || "");
          const username = String(who?.username || who?.nickname || "");
          // 身份通过后顺手复用/开通项目 AK；失败不挡登录 —— provider.models 还会懒开通一次。
          let extra = {};
          try {
            const defaultProject = defaultProjectOf(who);
            const got = await ensureProjectAk(
              { apiKey: value, userId, ...(defaultProject ? { defaultProject } : {}) },
              http,
            );
            extra = { projectAk: got.projectAk, project: got.project };
          } catch (e) {
            const failed = failedForExplicitProject(e);
            if (failed) return failed;
          }
          return accountFrom({ apiKey: value, userId, username }, extra);
        },
      },
    ],

    // ═══ ③ 续期 ═══════════════════════════════════════════════════
    /**
     * 返回值 **合并** 到旧账号上（与 client.auth.set 的整体替换不同）。
     *
     * 运行时机：OAuth 账号的 expires 距现在 < refreshLead 时，
     * 在 loader / models / usage / 请求之前。
     *
     * 串行化：同一 refresh_token 的并发续期会合并成一次（`src/refresh-lock.mjs`），
     * 成功后 60 秒内回放结果 —— 一次性 refresh_token 不会被用两次，
     * 宿主 `auth.refresh` 与请求链路同时触发也不会各花一次旧 token。
     *
     * expires 为 0 或不存在的账号永不续期。
     */
    async refresh(auth, provider) {
      if (!auth?.refresh) return undefined // 没有 refresh_token，不续期

      try {
        // 键 = 凭据身份；同 key 的并发调用共享同一个 in-flight promise
        const t = await refreshLock.run(`${PROVIDER}\n${auth.refresh}`, () => exchangeRefresh(auth.refresh)) // TODO: exchangeRefresh 按厂商实现
        if (!t) return undefined
        return {
          access: t.access_token,
          // 服务端可能轮换 refresh_token，没给就沿用旧的
          refresh: t.refresh_token ?? auth.refresh,
          expires: Date.now() + t.expires_in * 1000,
        }
      } catch (e) {
        // refresh_token 被拒 → 标记账号，不再重试直到重新登录
        if (/invalid_grant|expired|invalid/i.test(String(e?.message))) {
          throw Object.assign(new Error("登录已失效，请重新登录"), { signIn: "expired" })
        }
        // 其它错误 → 30 秒后重试
        throw e
      }
    },

    // ═══ ④ 请求接管 ═══════════════════════════════════════════════
    /**
     * 每个账号跑一次（登录态变化后会重跑）。
     *
     * 返回的字段：
     *   baseURL  请求去哪（优先于模型的 api 和 provider 的 api）
     *   apiKey   按 npm 包自动加头：
     *              @ai-sdk/anthropic → x-api-key
     *              @ai-sdk/google    → x-goog-api-key
     *              其它              → Authorization: Bearer
     *   headers  每个请求都加
     *   fetch    真正的请求函数
     *
     * 请求头的设置顺序（后者覆盖前者）：
     *   sdkHeaders(apiKey) → loader.headers → gateway 的 → chat.headers 的
     */
    async loader(getAuth, provider) {
      const auth = await getAuth()
      if (!auth || auth.type !== "oauth") return {}

      const snap = snapshotOf(auth)
      if (!snap?.projectAk) {
        // 没有项目 AK 就没法调网关 —— 报得明确，别拿个人 AK 硬打。
        throw new Error(
          "Meoo 账号还没有项目 AK（模型网关凭证）；请用 meoo-cli 或控制台开通项目后在「粘贴」方式里补 projectAk",
        )
      }

      return {
        baseURL: `${GATEWAY}`, // api.meoo.host/meoo-ai/compatible-mode/v1
        apiKey: snap.projectAk,
        headers: {
          // Meoo 的网关按浏览器 UA 放行（meoo2api 实测结论），自产品名会被判第三方。
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
        },

        async fetch(input, init) {
          // ⚠ 每次重新读 auth —— 可能已被 refresh 更新
          const fresh = await getAuth()
          if (!fresh) throw new Error(`${PROVIDER_NAME} 未登录`)
          const freshSnap = snapshotOf(fresh)
          if (!freshSnap?.projectAk) throw new Error("Meoo 项目 AK 缺失")

          const req = input instanceof Request ? input : null
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : req?.url ?? ""

          // 合并请求头：先取进来的，再被我们的覆盖
          const incoming = new Headers(init?.headers ?? req?.headers ?? {})
          const headers = {
            authorization: `Bearer ${freshSnap.projectAk}`,
            "content-type": "application/json",
          }
          for (const [k, v] of incoming) {
            const lower = k.toLowerCase()
            // 这几个必须由我们决定
            if (["authorization", "x-api-key", "x-goog-api-key", "host", "content-length", "user-agent"].includes(lower)) continue
            headers[k] = v
          }

          let body = init?.body
          if (body === undefined && req) body = await req.text()

          // Meoo 网关对单个请求体有 1 MiB 硬上限。长会话（历史图片 / 大段工具
          // 输出 / 大 schema）序列化后轻易超过，上游直接 413。这里先按 UTF-8
          // 字节预算把 messages 分级裁剪（tools 与最后一条永远保留）。
          const chat = isChatCompletionUrl(url)
          if (chat && typeof body === "string") body = shrinkBodyText(body)

          const send = () =>
            fetch(url, {
              method: init?.method ?? "POST",
              headers,
              body,
              signal: init?.signal ?? req?.signal ?? AbortSignal.timeout(300_000),
            })

          let res = await send()

          // 压到安全水位仍被 413：网关对这份内容仍不收，再压到一半重试一次。
          if (chat && res.status === 413 && typeof body === "string") {
            const smaller = shrinkBodyText(body, Math.floor(MAX_BODY_BYTES / 2))
            if (smaller !== body) {
              try {
                await res.body?.cancel?.()
              } catch {}
              body = smaller
              res = await send()
            }
          }

          // 模型不存在 → 返回 404，magpie 只搁置这个模型
          // if (res.status === 404) { ... }

          // 登录被拒 → 401 或响应头 X-Magpie-Sign-In: expired
          // 这个 401 是别的事 → X-Magpie-Sign-In: kept
          // 已续期 → X-Magpie-Sign-In: renewed

          // 只分类 400/422 的明确余额/渠道/模型/限流错误；SSE 与其它响应原样返回。
          return rewriteRefusal(res)
        },
      }
    },

    // ═══ ⑤ 额度 ═══════════════════════════════════════════════════
    /**
     * 决定卡片上的进度条。
     *
     * windows[].name     → 进度条上方的标签
     * windows[].used     → 已用百分比（0-100，超额 >100）
     * windows[].display  → 数字显示，如 "2,131.63 / 3,400 积分"
     * windows[].amount   → 已用
     * windows[].limit    → 总量
     * windows[].unit     → 单位
     * windows[].resetsAt → 重置时间
     * windows[].aside    → true 表示用光不停账号（附加额度）
     *
     * 只给 used 不给 display/amount/limit → 只有光秃秃的进度条。
     */
    async usage(getAuth, provider) {
      const auth = await getAuth()
      if (!auth) return { error: "未登录", windows: [] }

      // 只缓存有凭据身份的账号；匿名调用本来就不会打到上游。
      const usageKey = uidOf(auth)
      if (!usageKey) return { error: "未登录", windows: [] }

      let u
      try {
        u = await usageCache.readSWR(String(usageKey), () => fetchUsage(auth, http), { timeoutMs: 10_000 })
      } catch (e) {
        // 上游失败 → 让卡片显示原因。抛出去 magpie 只会记成「读取失败」，用户看不到原因。
        return { error: String(e?.message ?? e), windows: [] }
      }

      // ⚠ 下面的窗口由 src/quota.mjs 的构造器生成 —— 它在**写法错**时直接抛 QuotaShapeError：
      //   写错的窗口不会让插件崩，只会让 GUI 显示「剩余额度未知」、让这个号在智能路由里
      //   被当成不存在，而日志里什么都没有。把这几类错变成运行时错误，是这个构造器唯一的用途。
      return buildUsage({
        plan: u.plan,       // 卡片上的 "Free plan" 标签
        user: u.user,       // 厂商那边这个账号的名字
        balance: u.balance, // "5,300 积分"

        // Meoo 的积分是钱包型余额（没有窗口上限）—— fetchUsage 已按
        // 钱包形状造好窗口，这里直接透传。
        windows: u.windows,
      })
    },

    // ═══ ⑥ 签到 ═══════════════════════════════════════════════════
    /**
     * 调用规则（magpie 契约原文）：
     *   - 按 **北京时间**，每账号每天一次
     *   - 当天失败后还会再调
     *   - 抛异常 = 失败
     *   - 在账号的 scope 里，它刷新的 token 会存到该账号
     *
     * outcome 六种：
     *   "claimed"     刚签到成功
     *   "done"        今天已经签过了
     *   "ineligible"  这个账号不能参加
     *   "inactive"    没有签到活动
     *   "captcha"     厂商要验证码 —— 让用户去官方 App 手动签，永不解
     *   "failed"      失败
     */
    async checkin(getAuth, provider) {
      const auth = await getAuth()
      if (!auth) return { outcome: "failed", message: "未登录" }

      const account = uidOf(auth)
      if (!account) return { outcome: "failed", message: "未登录" }
      const key = `${provider?.id || PROVIDER}\n${account}`
      return checkinLock.run(key, async () => {
        try {
          const r = await doCheckin(auth, http, _ctx?.client ?? null)

          // 厂商没有签到功能（Meoo：没有网页 Cookie 就是这种，说明写进 message）
          if (!r.supported) {
            return { outcome: "inactive", message: r.message || `${PROVIDER_NAME} 无每日签到` }
          }

          // 今天已经签过
          if (r.alreadyToday) {
            return { outcome: "done", message: "今天已签到", streak: r.streakDays }
          }

          // 厂商要验证码 —— 永远不要去解
          if (r.needsCaptcha) {
            return {
              outcome: "captcha",
              message: "厂商要求验证码，请到官方 App 里手动签到",
            }
          }

          // 刚签到成功
          return {
            outcome: "claimed",
            credit: r.credit,
            streak: r.streakDays,
            message: r.message,
          }
        } catch (e) {
          return { outcome: "failed", message: String(e?.message ?? e) }
        }
      })
    },
  },

  // ═══ ⑦ 每账号的模型目录 ═══════════════════════════════════════
  /**
   * magpie 为每个账号调一次，在该账号的 scope 和代理里。
   *
   * provider.models 是「上次的列表」（models.dev + config 钩子给的）。
   *
   * 失败回退的三种方式：
   *   1. fetch 失败后原样返回 provider.models
   *   2. 抛异常
   *   3. 返回自己的列表并设 list[Symbol.for("magpie.fellBack")] = true
   *
   * ⚠ 局部成功时**不要**标 fellBack —— 那样 magpie 会整份丢弃。
   *
   * 登录态失效 → 抛带 signIn: "expired" 的错误。
   */
  provider: {
    id: PROVIDER,

    async models(provider, { auth } = {}) {
      const fallback = staticModels()
      if (!auth || auth.type !== "oauth") return fallback

      try {
        const live = await fetchLiveModels(auth, http, _ctx?.client ?? null)
        if (!live.length) return fallback

        const out = {}
        for (const m of live) {
          // 保留静态表里的配置，只更新 id/name/limit
          const base = fallback[m.id] ?? Object.values(fallback)[0]
          out[m.id] = { ...base, id: m.id, name: m.name ?? m.id }
        }
        return out
      } catch (e) {
        // 登录被拒 → 标记账号
        if (/401|unauthorized|expired/i.test(String(e?.message))) {
          throw Object.assign(new Error("登录已失效"), { signIn: "expired" })
        }
        // 显式指定 MEOO_PROJECT_ID 时把项目 AK 错误交给用户，不静默回退静态表
        if (explicitProjectId()) throw e
        return fallback
      }
    },
  },

  // ═══ ⑧ 每请求加头 ═════════════════════════════════════════════
  /**
   * input.sessionID 是 magpie 的会话 id，同一会话多轮不变。
   * 可以用来做服务端的 session / cache 头。
   */
  "chat.headers": async (input, output) => {
    const id = input?.model?.providerID ?? input?.provider?.info?.id
    if (id !== PROVIDER || !input?.sessionID) return
    output.headers["x-meoo-session"] = String(input.sessionID).slice(0, 128)
  },
  }
}

// ── Meoo 具体实现 ────────────────────────────────────────────────────
//
// 凭据形状（auth.access 存 JSON 字符串）：
//   { apiKey, userId, username, projectAk?, cookie? }
//   · apiKey     个人 AK（设备授权签发），身份与积分查询用
//   · cookie     网页 Cookie（可选补充）：只有它才能领「每日登录积分」；
//                设备授权拿不到它 —— 有就签到，没有就明确说不可用
//   · projectAk  项目 AK（调模型）；设备授权流程里尝试自动开通，失败可后补
// 账号身份：userId 优先，退到 apiKey 指纹（uidOf 已按 access 全文哈希）。

import { MeooError, dailyLogin, defaultProjectOf, deviceSessionCreate, deviceSessionPoll, ensureProjectAk, expired, identity, loginByCookie, loginPageUrl, modelCatalog, pointGrants, points } from "./src/meoo.mjs"

// access 字段是 JSON 文本 → 解析；坏了返回 null（调用方报 needsLogin）。
function snapshotOf(auth) {
  const raw = typeof auth?.access === "string" ? auth.access.trim() : "";
  if (!raw.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.apiKey === "string" && parsed.apiKey ? parsed : null;
  } catch {
    return null;
  }
}

// ── 登录：设备授权（官方 CLI 的同一套）───────────────────────────────

async function startLoginFlow(http = fetch) {
  const sessionId = await deviceSessionCreate(http);
  const flow = { sessionId, url: loginPageUrl(sessionId), result: null, wake: null };
  flow.result = new Promise((resolve) => {
    flow.wake = resolve;
  });
  // 轮询放后台：callback() 会 await flow.result，magpie 面板等用户在浏览器确认。
  (async () => {
    const deadline = Date.now() + 10 * 60_000;
    try {
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        const state = await deviceSessionPoll(flow.sessionId, http);
        if (state.status === "approved") {
          flow.wake(state);
          return;
        }
        if (state.status === "expired" || state.status === "denied") {
          flow.wake(null);
          return;
        }
      }
      flow.wake(null); // 超时
    } catch {
      flow.wake(null);
    }
  })();
  return flow;
}

// access 快照 → magpie 账号字段的公共部分。
function accountFrom(state, extra = {}) {
  const snapshot = {
    apiKey: state.apiKey,
    userId: state.userId || "",
    username: state.username || "",
    ...extra,
  };
  return {
    type: "success",
    refresh: "",
    // 个人 AK 未见官方有效期说明；真正的判据是上游 401（signIn: expired）。
    expires: 0,
    access: JSON.stringify(snapshot),
    accountId: state.username || state.userId || "Meoo",
    uid: state.userId || "",
    ...Object.fromEntries(
      Object.entries(extra).flatMap(([k, v]) =>
        k === "cookie" || k === "projectAk" ? [] : [[k, v]],
      ),
    ),
  };
}

// ── 续期：无 refresh_token，什么都不做 ───────────────────────────────

async function exchangeRefresh() {
  // Meoo 的个人 AK 不轮换（meoo2api 同样不做续期）；失效靠 401 → signIn 标记。
  throw new MeooError("Meoo 个人 AK 不支持刷新；失效后请重新授权", { status: 400 });
}

// ── 额度：积分余额（个人 AK）─────────────────────────────────────────

async function fetchUsage(auth, http = fetch) {
  const snap = snapshotOf(auth);
  if (!snap) throw expired();
  const [available, who] = await Promise.all([
    points(snap.apiKey, http),
    identity(snap.apiKey, { cookie: snap.cookie }, http).catch(() => ({})),
  ]);
  const name = String(who?.username || who?.nickname || snap.username || snap.userId || "Meoo");

  // 有 Cookie 时按来源批次拆分（含过期点）——每日积分有效期 7 天，
  // 订阅奖励跟随周期，这些差别只有批次接口给。
  let windows;
  if (snap.cookie) {
    try {
      const grants = await pointGrants(snap.cookie, http);
      if (grants.length) {
        windows = grants.map((g) =>
          usageWindow({
            name: g.name,
            balance: g.remaining,
            unit: "积分",
            // pointGrants 已把上游的北京时间无时区串转成带 Z 的 ISO，
            // 这里原样交给 usageWindow 即可。
            ...(g.expires ? { runsOutAt: g.expires } : {}),
          }),
        );
      }
    } catch {
      // 批次拿不到就退回总额（下面的兜底）
    }
  }
  if (!windows) {
    windows = [
      available != null
        ? usageWindow({ name: "积分", balance: available, unit: "积分" })
        : usageWindow({ name: "积分", used: 0, display: "余额未知" }),
    ];
  }

  return {
    plan: "Meoo",
    user: name,
    ...(available != null ? { balance: `${available} 积分` } : {}),
    windows,
  };
}

// ── 签到：每日登录积分（网页 Cookie）────────────────────────────────

async function doCheckin(auth, http = fetch, client = null) {
  const snap = snapshotOf(auth);
  if (!snap) throw expired();

  // 没有 Cookie 时先尝试找回：本仓库版本会只读扫本机浏览器，社区包按上游审查
  // 要求该入口为空实现（recoverCheckinCookie 返回 null）。只认 user_id === 当前 uid。
  let working = snap;
  if (!working.cookie) {
    const got = await recoverWebCookie(working, http, client, auth);
    if (got) working = { ...working, cookie: got.cookie };
  }

  try {
    const r = await dailyLogin(working, http);
    if (r.unsupported) {
      return {
        supported: false,
        message: working.cookie
          ? "该账号没有可用的网页 Cookie"
          : "该账号没有网页 Cookie（设备授权拿不到它）—— 请用「浏览器登录」或手动粘贴 Cookie",
      };
    }
    if (r.already) {
      return { supported: true, alreadyToday: true, ...(r.balanceAfter != null ? { balance: r.balanceAfter } : {}) };
    }
    if (r.granted) {
      return { supported: true, granted: true, credit: r.amount ?? 0, ...(r.balanceAfter != null ? { balance: r.balanceAfter } : {}) };
    }
    // 上游既没发也没说已领 —— 按未开放处理，不硬凑成功。
    return { supported: true, granted: false, message: "上游未发放今日积分（也没有已领标记）" };
  } catch (e) {
    // 已保存的 Cookie 失效（401 / 重定向登录页）：再从本机浏览器找一次新会话，
    // 换到不同的 Cookie 就重试一轮；找不到或还是失败才把错误抛给调用方。
    if (e instanceof MeooError && e.signIn && working.cookie) {
      const got = await recoverWebCookie(working, http, client, auth);
      if (got && got.cookie !== working.cookie) {
        const retry = await dailyLogin({ ...working, cookie: got.cookie }, http);
        if (retry.already) {
          return { supported: true, alreadyToday: true, ...(retry.balanceAfter != null ? { balance: retry.balanceAfter } : {}) };
        }
        if (retry.granted) {
          return { supported: true, granted: true, credit: retry.amount ?? 0, ...(retry.balanceAfter != null ? { balance: retry.balanceAfter } : {}) };
        }
        return { supported: true, granted: false, message: "上游未发放今日积分（也没有已领标记）" };
      }
    }
    throw e;
  }
}

/**
 * 从本机浏览器找回 web Cookie，并（可选）写回 magpie 的账号记录。
 * 找不到返回 null —— 不把「没找到」当成错误，签到会给出可操作的提示。
 */
async function recoverWebCookie(snap, http, client, auth) {
  try {
    const got = await recoverCheckinCookie({ uid: snap.userId, fetchImpl: http, origin: BASE });
    if (!got) return null;
    if (client?.auth?.set) {
      await client.auth.set({
        path: { id: PROVIDER },
        body: { ...auth, access: mergeIntoSnapshot(auth, { cookie: got.cookie }) },
      });
    }
    return got;
  } catch {
    return null;
  }
}

// ── 模型目录（项目 AK；没有就用静态表）──────────────────────────────

// MEOO_PROJECT_ID 是用户的显式指令：项目 AK 失败必须让它看见，不能静默登录
// 或回退静态表。未设置时保持原有的「失败不挡登录 / 静态表兜底」。
function explicitProjectId() {
  return String(process.env.MEOO_PROJECT_ID ?? "").trim();
}

function failedForExplicitProject(e) {
  return explicitProjectId() ? { type: "failed", error: String(e?.message ?? e) } : null;
}

async function fetchLiveModels(auth, http = fetch, client = null) {
  const snap = snapshotOf(auth);
  if (!snap) return []; // 未登录/快照坏：静态表兜底
  let projectAk = snap.projectAk;
  // 懒开通：登录时没拿到项目 AK 的，这里补一次并回写到账号（auth.set 合并保存）。
  if (!projectAk) {
    if (!client?.auth?.set) {
      if (explicitProjectId()) {
        throw new MeooError("MEOO_PROJECT_ID 已设置，但当前上下文无法开通项目 AK（缺少 auth.set）");
      }
      return [];
    }
    try {
      const got = await ensureProjectAk(snap, http);
      projectAk = got.projectAk;
      await client.auth.set({
        path: { id: PROVIDER },
        body: { ...auth, access: mergeIntoSnapshot(auth, { projectAk, project: got.project }) },
      });
    } catch (e) {
      if (explicitProjectId()) throw e; // 显式指定时不要静态表兜底
      return []; // 开通失败不算错，静态表兜底
    }
  }
  if (!projectAk) return [];
  const live = await modelCatalog(projectAk, http);
  return live;
}

// Cookie / 项目 AK 的后补入口：登录后从面板粘贴整段 Cookie 或项目 AK。
function mergeIntoSnapshot(auth, patch) {
  const snap = snapshotOf(auth) ?? {};
  const merged = { ...snap, ...patch };
  return JSON.stringify(merged);
}

// 供测试引用（⚠ 入口文件不要导出 helper 函数，否则会被当插件调用）
export const _internal = {
  PROVIDER,
  PROVIDER_NAME,
  BASE,
  GATEWAY,
  staticModels,
  MODELS,
  snapshotOf,
  accountFrom,
  mergeIntoSnapshot,
}
