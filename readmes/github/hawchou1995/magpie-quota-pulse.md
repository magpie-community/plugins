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
- 默认关注 OpenAI/Codex、Claude、Kimi、Grok、MiniMax、Gemini / Antigravity 与有官方事件的阿里云百炼；DeepSeek 收在待核验入口。公开原帖线索与公告、执行中、确认完成分开，未核验不计入完成或预测。其他供应商只有核验临时重置证据后才加入。
- 自动重置和赠送重置分别统计，先排除预告、普通配额周期和规则变化，再按 UTC 独立事件日期去重。近180天至少10条精确、可比、去重事件，观察跨度至少30天，最近事件不超过30天，来源更新时间不超过48小时；以相邻确认帖时间口径计算中位间隔与中间50%参考范围。展示样本数、最短最长间隔和滚动回测，过期窗口不推算。不是官方周期、未来概率保证或个人到账。
- 原生桌面先显示完整随包总览（全部关注供应商、时间线），预热后自动切换实时数据；页内不再按供应商跳转；原文通过 Magpie 官方系统浏览器打开，页面沙箱禁止主动网络探测，保留原生服务预热期；Web 使用 Magpie 自带服务代理与重试；上游不可达使用最近的内存缓存或随包数据；时间戳、来源与状态明确显示。第三方数据 CC BY 4.0，已过滤、重排、去重并生成统计。原帖归各作者所有，无原帖正文复制。官方事件表为事实摘要与原文链接。
- 网络请求固定 HTTPS 公开地址，不传账户/密钥；无自动兑换、购买、后台模型请求或账户读取权限。

## 开发与贡献

Node 22+ / Bun（无运行时依赖）。`npm test`、`bun test`、`npm pack --dry-run`。通过隔离 HOME 测试 Magpie；更改生产插件会重启插件宿主，请不要中断进行中的请求。新增厂商或临时事件需提供官方原文、适用范围、发布时间、状态；普通配额刷新不提交。参见 [验收记录](docs/validation.md)。

MIT 源代码；第三方历史数据 CC BY 4.0。独立开发，与 ResetBell、Retro AI Tracker 及各平台无从属或官方合作关系。

- 可选 AIHOT 本地个人非商业/组织内部直连接口：Magpie 插件选项 aihotPersonalUse 默认为 false，符合其使用条件时设为 true，即启用 Antigravity、MiniMax、Grok Bot 的 10 分钟索引更新。首次读取完整历史，其后轮询 recent 并条件请求，日级完整校验；不把其数据集中上传、镜像或随包分发。参考 https://aihot.news/openapi-v1.json 与 https://aihot.news/terms。索引确认帖时间不等于个人到账或精确执行时间。

- Kimi 与百炼自动读取 VenHub 的公开、授权使用 JSON 历史（https://venhub.dev/connect），单请求共享缓存、10分钟条件刷新。Data from VenHub（https://venhub.dev）；按日期和事件类型去重官方记录，不复制原帖正文。供应商公开索引可能存在漏报或延迟，人工补核公告仍单独注明。
- 实时视图10分钟自动刷新，浮层打开时推迟刷新；所有详情通过浮层显示，原文按钮不展示长URL，固定列宽。
