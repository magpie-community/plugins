# Quota Pulse · 额度脉搏

Magpie 独立开源插件，专注**官方临时自动重置和赠送 Reset**。普通的日、周、月周期刷新、收费重置和额度倍增政策不计入预测。不读取用户账户、聊天记录、API Key 或本地网关数据，不消耗模型额度。

## 安装

Magpie → 插件 → 发现 → 搜索 `magpie-quota-pulse`（GitHub 社区、非官方审核插件）。若索引尚未刷新，可在插件安装入口输入：

```text
github:hawchou1995/magpie-quota-pulse
```

Windows 已在隔离 Magpie Web 实测；使用 Magpie 官方 Page Service，只监听 127.0.0.1:19183，无额外终端窗口。端口冲突时通过插件自身 port 配置选择空闲端口。

## 数据与预测

- Codex、Claude：基于 [Retro AI Tracker 公共 API](https://retroaitracker.com/api)，[Codex](https://retroaitracker.com/codex-resets)、[Claude](https://retroaitracker.com/claude-resets)，CC BY 4.0 授权。带原帖链接（如 Tibo），并明确说明属于第三方索引，不冒充已独立核验的原帖；10 分钟检查一次。
- 官方事件表：独立核验的公开公告及有据可查的临时重置，30 分钟检查本仓库的 `data/official-events.json`；表由维护者/贡献者审查更新，不自动将网页变化、传言或正常周期标为重置。当前阿里云百炼已录入两项官方历史事件。
- 19 家服务查证入口，包括 Gemini、Antigravity、Kimi、MiniMax、GLM、Qwen、Copilot、Ollama、OpenRouter、WorkBuddy 国际、TRAE 国际、火山方舟、StepFun、OpenCode Go、Cursor、Grok、DeepSeek、Codex、Claude。仅 Codex/Claude 有实时授权历史索引；其它厂商若暂无可验证样本，显示没有记录/暂不可预测。
- 自动重置和赠送重置分别统计，先排除预告、普通配额周期和规则变化，再按 UTC 独立事件日期去重。最近 90 天最后六个日期，至少五个且最近事件在30天内，应用中位数和历史间隔的第25/75百分位形成**低置信度参考区间**，同时显示完整最短/最长间隔；区间已过则显示暂不可预测。不是官方周期、概率保证或个人到账说明。
- 上游不可达使用最近的内存缓存或随包数据；时间戳、来源与状态明确显示。第三方数据 CC BY 4.0，已过滤、重排、去重并生成统计。原帖归各作者所有，无原帖正文复制。官方事件表为事实摘要与原文链接。
- 网络请求固定 HTTPS 公开地址，不传账户/密钥；无自动兑换、购买、后台模型请求或账户读取权限。

## 开发与贡献

Node 22+ / Bun（无运行时依赖）。`npm test`、`bun test`、`npm pack --dry-run`。通过隔离 HOME 测试 Magpie；更改生产插件会重启插件宿主，请不要中断进行中的请求。新增厂商或临时事件需提供官方原文、适用范围、发布时间、状态；普通配额刷新不提交。参见 [验收记录](docs/validation.md)。

MIT 源代码；第三方历史数据 CC BY 4.0。独立开发，与 ResetBell、Retro AI Tracker 及各平台无从属或官方合作关系。
