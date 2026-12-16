# magpie-lighthouse

> `0.2.5` · provider id：`lighthouse`

腾讯云 Lighthouse AI 的非官方 magpie / OpenCode 插件，支持扫码登录、自动续期和 9 个模型。与腾讯云官方无关。

```powershell
magpie plugin add github:nircikt/magpie-lighthouse#0.2.5
magpie plugin login lighthouse
magpie provider on lighthouse
magpie provider test lighthouse
```

从 0.2.3 升级后若模型被下架，运行一次 `magpie provider models lighthouse all`。

更新保留现有登录；旧版 `Free` 模型名继续作为兼容别名，列表只显示模型本名。

## 积分与倍率

官方 [AI 积分制公告](https://orcaterm.com/doc/notice/orcaterm-ai-change)：2026-12-09 起，OrcaTerm 普通版每月 **1,000 积分**，专业版 **3,000 积分**，月度刷新、不结转；用完后内置模型暂停。

**Lighthouse 与 OrcaTerm 不能直接视为同一积分池。** 2026-12-16 核查：`lighthouse` 积分查询返回“未找到 agent 对应的业务”；插件显示“未公布独立额度”，并列出同账号的 **OrcaTerm 月度积分（参考）**，含实际已用、剩余和重置时间。参考卡不参与 Lighthouse 路由；网络异常显示“额度未知”，不会伪造 0 用量。

下表倍率取自 [官方模型选择器配置](https://dnspod.cloud.tencent.com/ajax/rainbow?action=getRainbowConfig) 的 `orcaterm.内置模型` / `priceRate`，仅作 OrcaTerm 计费参考；Lighthouse 独立倍率未公开。插件模型列表会刷新倍率，断网时使用下表快照。倍率不是每次请求固定扣分，实际消耗取决于输入、输出和上下文复用。

<!-- BEGIN GENERATED:model-table 由 scripts/check.mjs 生成，勿手改 -->
| 上游 model | 展示名 | 思考 | 上下文 | OrcaTerm 参考倍率 |
|---|---|---|---|---|
| `TokenHub/deepseek-v4-pro` | Deepseek-V4-Pro | ✓ | `128000` | ×0.31 |
| `TokenHub/deepseek-v4-flash` | DeepSeek-V4-Flash | — | `128000` | ×0.06 |
| `TokenHub/deepseek-v4.1-flash` | DeepSeek-V4.1-Flash | — | `128000` | ×0.06 |
| `TokenHub/glm-5.3` | GLM-5.3 | ✓ | `200000` | ×0.77 |
| `TokenHub/glm-5.3-flash` | GLM-5.3-Flash | — | `200000` | ×0.08 |
| `TokenHub/glm-5.2` | GLM-5.2 | — | `200000` | ×0.77 |
| `TokenHub/kimi-k3` | Kimi-K3 | — | `256000` | ×1.61 |
| `Hunyuan3/hy3` | Hy3 | ✓ | `256000` | 未公布 |
| `Hunyuan3/hy4-preview` | Hy4-preview | ✓ | `256000` | 未公布 |
<!-- END GENERATED:model-table -->

Hy3、Hy4-preview 的官方配置已停用（权重 0），没有有效公开倍率，保留兼容模型但不标为零倍率。DeepSeek-V4-Flash、GLM-5.2 也已从官方选择器隐藏，表中保留配置公布的正倍率。

## 使用说明

优先扫码登录。控制台 `uin + skey` 等同整个腾讯云控制台登录态；对话发送至腾讯云，凭据仅由 magpie 保存。部分模型支持图片，接口可能变化。

开发：`node scripts/check.mjs`、`node --test --test-force-exit`。协议细节和环境变量见 [历史协议参考](docs/REFERENCE.md)，更新记录见 [CHANGELOG](CHANGELOG.md)。
