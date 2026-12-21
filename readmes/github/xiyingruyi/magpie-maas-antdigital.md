# maas-antdigital

蚂蚁数科 MaaS（`maas.antdigital.com`）的 Magpie / OpenCode 供应商插件。

> 本插件基于 [SnarkyGhost/maas-antdigital](https://github.com/SnarkyGhost/maas-antdigital)（MIT）复刻并由 AI Agent 生成改造，项目仅供个人自用。

## 功能

- **模型推理与目录**：对接 `https://maas-api.antdigital.com/v1`，自动拉取并过滤非对话模型。
- **API Key 与 Cookie 解耦**：Cookie 仅用于查询积分与余额并设为可选项，留空照常对话；Cookie 过期只影响实时额度查询，不会将账号标红下线，并保留上次额度缓存快照。
- **默认浏览器自动获取 Cookie**：按系统默认浏览器内核自动适配（Chromium 系 CDP、Firefox 系 WebDriver BiDi、macOS Safari 原生 WebKit），不强制启动 Google Chrome。
- **账号名显示**：在 Magpie 中展示脱敏账号名，而非 API Key。

## 安装

```bash
magpie plugin add github:xiyingruyi/magpie-maas-antdigital
```

安装后在 Magpie 添加 `Maas AntDigital` 账号，按需选择：
- **API Key 登录（Cookie 仅用于额度查询，留空照常对话）**
- **API Key + 默认浏览器登录控制台（自动获取 Cookie）**
