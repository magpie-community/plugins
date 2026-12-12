# magpie-XiaoyiWork

把小艺Work 桌面端的模型能力接进 magpie，复用本机登录态，不需要 API key。

## 能力

- 两种登录：华为账号浏览器登录，或从本机小艺Work 客户端导入（Windows / macOS / Linux）
- 模型目录运行时从厂商接口拉取，每个账号 10 分钟缓存；目录条数与上游返回逐条对账
- 显示点数：额度接口给了总量就画一个汇总进度条，只有余额就给 `balance` + `balanceText`，两者都缺失时显示「未提供额度数据」（不读点数明细）
- 凭据自动续期，并同步回客户端，避免把客户端顶下线
- 不注入系统提示词，不改动你的消息
- 卡片上有「导出账号」按钮，把该 provider 全部账号导出到 `~/Downloads/`

## 使用

```bash
magpie plugin add github:baijiu666/magpie-xiaoyiwork
```

作为 magpie 插件加载后，在 provider 列表里选择「小艺Work」，按提示登录。

## 模型与计费

- 模型 id 与显示名逐字取自接口：`Auto-Model`、`DeepSeek-V4-Flash`、`DeepSeek-V4.1-Flash`、
  `openPangu-2.1-Pro`、`MiniMax M4`、`GLM-5.3`、`GLM-5.3-Flash`、`GLM-5.4`、
  `MiniMax M3.1 Flash`、`Kimi K3.1 Pro`。
- `rate` 取自接口 `aiPointConsumptionRatio`（`消耗1x` → 1）。没有倍率的模型不写 `rate`，也没有免费模型。
- `gray: true` 只表示桌面端选择器置灰，网关仍可调用；插件不把它映射成不可用。
  2026-11-22 用同一免费档账号实测 `gray:true` 的 `GLM-5.3` 返回 HTTP 200。
- 上下文与最大输出来自本机实测；`MiniMax M4` 与 `GLM-5.4` 是 2026-12-09 新出现的模型，未实测，
  取同族实测值（见 `docs/reverse/xiaoyiwork/protocol.md` §1.3）。
- 点数：余额取 `aiPoints.totalPoints`（缺失时求五个分项）；总量只取 `privilegeList[].total|quota`（旧套餐额度包）。
  多个额度包同单位，汇总成一个「点数」窗口，不并列多条；没有总量时给 `balance` + `unit: "点数"` + 纯数字 `balanceText`，
  不拿任何明细记录凑分母；余额与分项都缺失时显示「未提供额度数据」，不写 0。
- 计费以厂商账本为准；插件直连网关不写 `fulfillment` 回执，所以 magpie 的对话不消耗点数。

## 已知限制

- 文件附件看不到内容：宿主把文件块拍平成 `[attachment <mime>]` 占位文本。
- `Auto-Model` 的图片输入按目录声明标记；2026-11-22 实测它会丢图，本次未复测。
- 插件保留 20 秒（业务接口）/ 10 分钟（聊天）的本地超时，与 skill 11.3 第 13 条不一致；
  408 重试沿用旧行为。

## 额度为 0 时的行为

账号点数为 0 时，上游对任何模型都返回 `HTTP 200` + SSE `{"error":{"code":"111110","message":"用户权益校验失败"}}`。
插件把它转成 402 `insufficient_quota` 并保留原文。这是额度不足，不是模型不可用，也不是插件故障。
该渠道没有签到、任务或领取入口，点数只能购买/升级会员或厂商发放。

## 测试

```bash
node scripts/check.mjs
node --test tests/*.test.mjs
node scripts/smoke.mjs
```

## 许可

MIT。
