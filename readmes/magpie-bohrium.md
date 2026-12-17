> 本仓库是本地分支：代码与 `github:baijiu666/magpie-bohr` **0.5.3** 对齐合并，
> provider id 保留 `bohrium`（另有 `bohrium-key`），原有账号不用重登。
> 与上游的差异只有 id 与图标；上游新功能（MatMaster、Key 双通道、Sigma 并发 25 等）全部并入。

# 玻尔·科学空间 · magpie 插件

把玻尔（Bohrium）接进 magpie：Sigma 桌面光子通道，以及按账户余额计费的模型网关 Key 通道。

## 使用须知

- 如原作者、权利人或其他任何人认为本插件/仓库内容侵权、不妥或不愿被使用，请通过本仓库 Issues、提交 PR、GitHub 私聊或其他能联系到维护者的方式告知，核实后将删除或下架相关内容。
- 本插件仅供个人学习、研究与自用，仅限本人真实账号及已授权的账号；请勿用于商业转售、共享/出售账号、批量注册或刷取奖励。
- 请遵守玻尔与 Magpie 的服务条款，控制请求频率，规避平台风控与账号限制；因使用或违反平台规则导致的账号、额度与数据风险由使用者自行承担。
- 若本仓库基于他人仓库修改或 fork，README 会注明原仓库链接、原作者与许可，并保留原仓库的 LICENSE / NOTICE；转载或二次修改请同样保留来源。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-bohr
```

## 登录

- `bohr`（Sigma）：只能用浏览器登录或从本机导入；登录成功后显式写入账号库。
- `bohr-key`（模型网关）：支持 `cpa_`（按量）与 `cpk_`（套餐）Key 登录，只提供 Key 通道的模型；Key 按 API 密钥保存（界面「密钥」「添加另一个密钥」，账号显示 Key 尾 4 位）；按量额度卡显示 `账户余额` 与 `光子`，套餐显示 `套餐额度`（`plan_id` · 剩余 %）与到期时间；余额不足时聊天返回 402。
- `bohr-key` 默认并发 25（官方每账户 25 并发 / TPM 1000 万，按量+套餐 Key 共享）；聊天类请求缺省 `auto_fallback: true`（可显式 `false`），`x-magpie-session` 映射为网关 `X-Model-Session-ID`；429 按 `Retry-After` 等待；长非流式请求建议改流式（单请求最长 2 小时，流式 10 分钟无输出会断）。

## 模型与通道

- Sigma：`https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm`，目录 16 条；插件暴露 14 条 = 7 个可见模型 + `advanced` / `vision` + 2 个 `gpt-image-2.5` 生图模型 + MatMaster 3 条。`advanced` / `vision` 最小请求返回 402，未实测保留。
- MatMaster：`matmaster/qwen4.0-max`（991K 上下文 / 65536 输出 / `low,medium,xhigh`）、`matmaster/deepseek-v4.1-flash-1017`（1M / 384000 / `low,high,max`）、`matmaster/hy4`（1M / 65536 / `high`），走 `agentId=matmaster`；Qwen-4.0-Max、Hy4 支持图片输入（先上传到工作区，再随 `fileIds` / `fileAttachments` 发送），DeepSeek 仅文本；流式边收边出，非图片附件与不支持图片的模型本地 400。
- Key：`https://open.bohrium.com/openapi/model-gateway/v1`，目录 47 条（2026-12-17 宿主显示，上游有新增；排除 `dp-kev` 决策模型）；余额不足时上游返回 402。

## 光子到期与节流（本地新增）

- **限时光子（按到期）**：读 `/bohrapi/v1/account/user/integral` 与 `integral_page`，按“先到期先消耗”重建批次，
  上报 `runsOutAt` / `runsOut` 给 magpie 路由，快过期的账号会被优先用掉；另附「光子明细」（剩几个包、7 天内到期多少）。
  这是估算值，不是官方财务口径；流水拿不到就回退原来的套餐/额外光子窗口。
- **Sigma 节流**：每账号 2 并发、全局 6、起始间隔 1s ±30%，429 按 `Retry-After` 冷却（≤10 分钟）。
- 可调环境变量：`MAGPIE_BOHR_SIGMA_CONCURRENCY`、`MAGPIE_BOHR_SIGMA_GLOBAL_CONCURRENCY`、
  `MAGPIE_BOHR_SIGMA_MIN_INTERVAL_MS`、`MAGPIE_BOHR_SIGMA_JITTER_PCT`、`MAGPIE_BOHR_SIGMA_MAX_COOLDOWN_MS`。

## 额度与签到

`bohr` 卡片显示本月套餐额度、额外光子、账户余额与 MatMaster 免费额度（含刷新日期），并提供「导出账号」「复制 Key」；`bohr-key` 卡片显示账户余额与光子，并提供自己的「导出账号」。邀请进度不在卡片，写入 `checkin` 消息（`邀请进度 x/y`）。`checkin` 只作用于 `bohr`：每日任务、新手任务、客户端注册赠送、学术写作赠送与邀请活跃档并行执行。

界面「测试模型」/ `magpie provider test`：Magpie 0.1.6645+ 未指定账号时，遇到 429/402 或额度类 400/403 会自动换到下一个可用账号；指定账号测试只测该账号。旧版 ≤0.1.6644 只测账号池第一个账号。真实网关请求由宿主自动选可用账号；测试遇 402 时以 `usage.jsonl` 的 `providerAccount` 判断是哪个账号。池顺序可用 `magpie provider pool bohr --accounts ...` 调整。2026-12-17 实测 12 个模型（含生图）在有额度账号上可用；模型勾选 12 个（除 `advanced`/`vision`）。

## 许可

MIT
