# magpie-trae-cn-enterprise

> 非官方项目，与字节跳动 / TRAE 无关，仅调用 Trae 官方接口。

Trae CN（trae.cn）Magpie 插件，基于官方社区插件 [@magpie-community/opencode-trae-auth](https://github.com/magpie-community/plugins/tree/main/packages/trae)（MIT，v0.2.85 / main 6ce28f0）改造，用于 TRAE 企业版（SaaS，如"豆包企业订阅 - 领航套餐"）账号。

## 修了什么

1. **授权链接改用 TRAE CN 3.4.42 官方参数**：`auth_from=trae`、`plugin_version=2.3.122315`、`x_app_version=3.4.42`、PKCE（`code_challenge` S256）、企业版 `loginScope=tob`，去掉 `hide_saas_login`。旧参数（solo / 2.3.24254 / 3.3.65）会被控制台判为旧版 TRAE，提示"TraeWork 已升级为全新的 TRAE"。
2. **企业版新增"粘贴回调链接"登录**：Magpie 跑在云端时 `127.0.0.1` 回调收不到，改为在用户自己的浏览器完成豆包登录，再把跳转后的 `http://127.0.0.1:<port>/authorize?…` 链接粘贴回 Magpie。
3. **企业版续期改到控制台**：SaaS refresh token 只能在 `https://console.enterprise.trae.cn/cloudide/api/v3/trae/oauth/ExchangeToken` 续期（api.trae.cn 会答 20101 refresh token is invalid）。
4. **企业版对话走 Agent 任务通道**：新流程签发的 token 不带控制台网页会话，控制台自己的 `llm_utils_chat` 对它答 4216 Session expired；改为模型列表/对话走 `trae-api-cn.mchost.guru`，企业账号优先走 `create_agent_task`（该账号的 `llm_utils_chat` 一直答 4011）。
5. 解析控制台回调里嵌套的 `UserInfo`（姓名/UID）。

## 安装（Magpie）

- 云端 / 任意环境：`magpie plugin add github:jdfsdy24/magpie-trae-cn-enterprise`
- 本地 Magpie：也可用插件文件夹路径安装

## 登录

供应商面板选择 **Trae CN enterprise account (paste callback)**：

1. 打开给出的链接（建议中国大陆网络）。
2. 点「豆包飞书账号登录」，登录后选择你的企业。
3. 浏览器跳到 `http://127.0.0.1:…/authorize?…` 并提示打不开，这是正常的。
4. 复制地址栏完整链接，粘贴回 Magpie 完成登录。

本地 Magpie 也可以用 **Trae CN enterprise account (browser)**，浏览器完成后自动回调。

## 数据安全

插件只请求 `console.enterprise.trae.cn`、`trae-api-cn.mchost.guru`、`api5-normal.mchost.guru`、`api.trae.cn`（Trae 官方域名），不含任何第三方中转地址；token 只保存在 Magpie 自己的账号存储里。
