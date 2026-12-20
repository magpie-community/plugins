# bohrium-magpie-plugin

玻尔▪科学空间（Bohrium / SciX）的 Magpie 插件项目。

公开仓库：https://github.com/shen1950/opencode-bohrium-auth （MIT，provider id `bohrium-gateway`）。仓库已打 `magpie-plugin` topic，会出现在 Magpie「插件 → 发现 → 未审核」。社区仓库不接受外部新包，所以不走 registry PR；根目录 `package.json` 是 GitHub 安装入口，`plugin/` 是插件本体。

## 结论

- 初查 `packages/` 目录和 npm scope 时漏判了；继续查 `registry.json` 后确认社区已有两个相近条目：
  - `bohrium-bridge`：provider id `bohrium`，用 AccessKey 走模型网关，按密钥计费。
  - `magpie-bohr`：provider id `bohr`，用玻尔账号登录走 Sigma 网关。
- 本插件**不是重复实现**，差异是：同时支持账号登录与 API Key，直连玻尔开放平台模型网关，读取光子额度/会员到期并生成 Magpie 路由窗口，保留全协议模型目录（chat/images/embeddings/rerank/videos/audio/decision）。
- 社区 provider id 用 `bohrium-gateway`（`bohrium` 与 `bohr` 均已被占用）。

## 目录

```
plugin/          ← Magpie 插件本体（package.json / index.mjs / opencode.mjs / README.md）
scripts/
  selftest.mjs   ← 离线断言 + 真实账号/模型目录/API key 路径实测（node scripts/selftest.mjs）
```

## 用法

```sh
magpie plugin add ./plugin
magpie plugin login bohrium-gateway     # 1 读本机客户端登录态 / 2 粘贴 Token / 3 API Key
magpie quota                    # 看额度卡片（总光子 / 本月套餐光子 / 额外光子 + 到期日）
magpie provider test bohrium-gateway deepseek-v4.1-flash-1214
```

详细说明与实测数据见 `plugin/README.md`。

## 当前状态与遗留

- 插件本体已脱敏、可发布；provider id 为 `bohrium-gateway`，社区发布包准备在 `dist/community/bohrium-gateway/`。
- 本机 Magpie 已装好并登录两种方式：账号登录态（完整额度窗口）与 API Key（额度未知兜底）。账号名、uid、额度数字和 key 明文不写入公开文件。
- 旧的 `open-bohrium` 自定义 provider 仍在路由组里；是否迁移到 `bohrium-gateway/*` 属于用户配置，未在开源包中改动。
- 已知限制：`cpa_` 前缀的模型网关 key 无法查询账号额度/到期（玻尔未开放该接口）；玻尔账号方式（读本机客户端 / 粘贴 Token）才有额度与到期，并参与「额度优先」路由。
- Magpie 缺口（2026-12-16 查 main 源码）：`gateway.RetrievalModels`（嵌入/重排两栏与 `/v1/embeddings` 路由的数据源）只读 `catalog.LiveServing`（`<cache>/models/<provider>.json`）或 preset，没有 plugin 分支 → 插件型 provider 拿不到这两栏。workaround 是把同网关的 `open-bohrium.json` 复制为 `<cache>/models/bohrium-gateway.json`；清缓存后需重放。
- Magpie CLI 结束时偶尔会打印 `PROGRAM BLOCKED BY SECURITY POLICY ... wsl.exe`（Magpie 自己探测 WSL 被沙箱拦下，与插件无关）。
