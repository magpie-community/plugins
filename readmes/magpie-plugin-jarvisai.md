# JarvisAI for Magpie / 贾维斯 Magpie 插件

非官方 JarvisAI（https://jarvisai.to）供应商插件。把 Responses 模型、多个账号、余额、Astra 日额度、网页会话续期和各账号每日签到接入 Magpie。

An unofficial JarvisAI provider: Responses models, multiple accounts, wallet and Astra daily allowance, session renewal and per-account daily check-in in Magpie.

## 功能 / Features

- 三款模型 / Models: jarvisai-to/gpt-6.1-sol, jarvisai-to/gpt-6-astra, jarvisai-to/gpt-6.3-astra.
- 原生账号卡片、别名和路由；每账号独立续期、缓存、签到记录和锁。
- Native Magpie account cards, aliases and routing; separate renewal, cache, check-in ledger and lock for every account.
- API key 可选，先复用已有 Key，没有可用 Key 时可在登录中创建。
- Optional API-key input: reuse an existing key first, or create one during sign-in if none is usable.
- 原生 Responses 流式转发及工具调用；网站 Logo 随包附带。
- Native Responses streaming and tool forwarding; bundled website Logo.

## 安装 / Installation

当前请使用 GitHub 安装。npm 发布需完成发布账号的 2FA 验证；包上线前 npm 安装命令不可用。

Install from GitHub for now. npm publication awaits publisher 2FA verification; npm installation is unavailable until that succeeds.

0.2.0 为预览版：离线检查通过，多账号和自动创建 Key 的真实账号验收仍待完成。市场搜索取决于 Magpie 社区收录。

0.2.0 is a preview: offline checks pass, while live acceptance of multiple accounts and automatic key creation remains pending. Market search requires Magpie community listing.

    magpie plugin add github:sandro1123/magpie-plugin-jarvisai

    # 本地开发 / Local development
    magpie plugin add ./magpie-plugin-jarvisai
    magpie plugin list
    magpie plugin login jarvisai-to

npm 安装 / Install from npm:

    magpie plugin add npm:magpie-plugin-jarvisai

若有同名 custom provider，Magpie 可能展示为 jarvisai-to-plugin。保留原供应商；登录命令以 plugin list 的提示为准。不直接编辑 Magpie 内部 JSON。

With an existing custom provider, Magpie may show jarvisai-to-plugin. Retain the original provider and follow plugin list for the sign-in command. Do not edit internal Magpie JSON.

## 登录和多个账号 / Sign-in and accounts

选择“添加网页账号（复用已有 Key，无可用 Key 时创建）”。每次添加一个账号，Magpie 按服务器用户 ID 管理其卡片、别名和路由；第二个账号不会覆盖第一个。

Choose “Add web account (reuse existing key or create if none is usable)”. Add one account at a time. Magpie uses the server user ID for its card, alias and routing; adding another account does not replace the first.

| 字段 / Field | 要求 / Requirement |
| --- | --- |
| API key | 可选；复用或创建。Optional; reuse or create. |
| access_token | 本人网页会话，必填。Your web session; required. |
| refresh_token | 本人续期令牌，必填。Your renewal token; required. |
| OpenAI 分组 ID / group ID | 通常留空，渠道有歧义时指定。Usually blank; choose for ambiguous channels. |

网页登录后，浏览器开发者工具 Application → Local Storage → https://jarvisai.to 的 auth_token 和 refresh_token 是网页令牌来源。只填 Magpie 隐藏字段，不发聊天、Issue 或仓库。仍需手动导入网页会话，本版没有星驰的浏览器捕获登录。API-key-only 模式保留，但没有网页额度或签到。

After web sign-in, find auth_token and refresh_token in developer tools → Application → Local Storage → https://jarvisai.to. Paste only into Magpie hidden fields, never chat, issues or source. Web-session import remains manual; Xingchi-style browser capture is not implemented. API-key-only sign-in remains available without web allowance/check-in.

## Key 复用和创建 / Key reuse and creation

API key 留空时，登录流程验证身份后分页读取已有 Key 与可用分组。选择有效、完整、未过期且属于可用 OpenAI 分组的 Key。同组多把时优先插件命名的 Key，再按 ID 升序选择；跨分组请指定分组 ID 或手填 Key，不猜渠道。

With a blank key field, sign-in verifies identity and reads bounded key pages and eligible groups. Select active, complete, unexpired keys in available OpenAI groups. Within one group prefer the plugin-named key, then lowest ID. Across groups request a group ID or explicit key rather than guessing.

没有可用 Key 时，在唯一可确定或用户指定的 OpenAI 分组创建一把插件命名的 Key。插件选项“登录时无可用 Key 则创建”默认开启，可关闭为仅复用模式；登录标签提示可能创建。创建不发生在额度查询、模型调用或签到中；不删除、不改绑、不提高限额。

If none is usable, create one plugin-named key in the sole eligible or selected OpenAI group. “Create a key during sign-in if none is usable” defaults on and can be disabled for reuse-only mode; the login label discloses creation. Quota reads, model calls and check-in never provision keys. No deletion, rebinding or limit increases.

有效 Key 被遮罩时提示手填，不当成不存在。创建前持久化 pending，未知结果记 uncertain。下次登录先查已有 Key，仍无法确认则停止自动创建，不重复开 Key。

Masked active keys require manual input and are not treated as absent. Persist pending before creation and uncertain for unknown results. On the next login read existing keys first; stop automatic creation if unreconciled instead of provisioning duplicates.

## 每日签到和管理 / Check-in and management

开启插件选项“各账号每日自动签到”，并在 Magpie Settings → Usage → Plugins 开启供应商签到。Magpie 调度已登录账号，每账号每站点日最多一次，应用需保持运行。添加、别名、重登录、路由和移除都使用 Magpie 管理。

Enable “Automatic daily check-in per account” in plugin options and the provider under Settings → Usage → Plugins. Magpie schedules signed-in accounts at most once per site day each; it must remain running. Use native Magpie management for adding, aliases, reauthentication, routing and removal.

### 补给箱 / Supply boxes

插件选项“签到后自动开补给箱”默认开启。每次签到后（包括签到失败、或当天已签到），读取网页显示的已有补给箱（Mark I / II / III），逐个打开，每次最多 30 个；任何错误或不明确回执立即停止，不重试。需要开启每日自动签到并导入网页会话，仅有 API key 的账号不会开箱。开出的额度直接入账，不可撤回；不想自动开箱可关闭此选项。

“Open supply boxes after daily check-in” is on by default. After every check-in attempt — even a failed one, or a day already claimed — the plugin opens the boxes the site shows the account holding, at most 30 per run, stopping at the first error or unclear receipt without retrying. It needs daily check-in on and an imported web session; API-key-only accounts never open boxes. Opened credit is final; turn the option off to keep boxes unopened.

仅使用你有权使用且符合站点规则的账号。无批量注册、凭据导入脚本或邀请自动化；CAPTCHA 转人工处理，403/429 和超时不重复写请求。

Use only authorized accounts consistent with the site's rules. There is no bulk registration, credential-import script or invitation automation. CAPTCHA requires manual action; 403/429 and timeouts do not cause repeated writes.

## 数据与迁移 / Data and migration

凭据归 Magpie 存储。插件写宿主目录的 jarvisai-plugin/accounts/<账号 ID 的 SHA-256>.json，保存签到和 Key 创建状态，无明文 Key、令牌或邮箱；各账号独立 .lock。旧 state.json 原样保留，只把记录迁给原账号，pending/uncertain 同样保留。移除账号保留非秘密防重记录，防止同日重新添加后重复提交。

Magpie stores credentials. The plugin writes jarvisai-plugin/accounts/<SHA-256 of account ID>.json under its host directory, with check-in/key-provision states and no plaintext keys, tokens or email. Each account has its own .lock. Keep legacy state.json intact and migrate attempts only to the original account, preserving pending/uncertain. Nonsecret barriers remain after removal to prevent re-addition from submitting twice.

损坏记录或遗留锁需人工检查，不自动删除。Logo 归 JarvisAI 所有，用于非官方服务识别。额度图表由 Magpie 历史读数生成，不是网站图表嵌入。

Corrupt records or leftover locks need manual inspection, not automatic deletion. The Logo belongs to JarvisAI and identifies this unofficial integration. Charts show Magpie reading history rather than embedded site charts.

## 验证和发布 / Validation and release

    npm test
    npm run check
    npm run verify:sandbox
    npm pack --dry-run

隔离脚本验证真实 tarball 与独立 HOME 下的 Magpie 加载，不登录真实账户。MAGPIE_TEST_RUNTIME_CACHE 可指定已有 Bun 二进制缓存。详见 docs/design.md、docs/verification.md、docs/publishing.md。

The sandbox script verifies the real tarball and Magpie loading in an isolated HOME without signing into real accounts. MAGPIE_TEST_RUNTIME_CACHE can name an existing Bun binary cache. See docs/design.md, docs/verification.md and docs/publishing.md.

## 致谢和许可证 / Credits and license

参考 Magpie 契约及星驰、TokenHarbor 钩子设计；JarvisAI 接口和账号隔离独立实现。 / Informed by Magpie's contract and Xingchi/TokenHarbor hook design; JarvisAI integration and isolation are independently implemented.

- [Magpie 社区 / community](https://github.com/magpie-community/plugins).
- [星驰 / Xingchi — postdare and contributors](https://github.com/postdare/magpie-plugin-xingchi).
- [TokenHarbor — m0eak and contributors](https://github.com/m0eak/magpie-plugin-tokenharbor).

MIT，见 LICENSE；网站 Logo 归属不变。 / MIT; see LICENSE. Website Logo ownership remains unchanged.

[GitHub](https://github.com/sandro1123/magpie-plugin-jarvisai) · [npm](https://www.npmjs.com/package/magpie-plugin-jarvisai) · [Issues](https://github.com/sandro1123/magpie-plugin-jarvisai/issues)
