# 玻尔科学空间（Bohrium）Magpie / Agent2API 插件

面向 **Agent2API（内置 Magpie 脚本宿主）** 与兼容 OpenCode v1 的 **Magpie** 的独立提供商插件，用于接入玻尔科学空间模型，并管理账号、模型目录、余额用量与活动进度。

> 社区第三方插件，非玻尔官方产品。活动规则、奖励资格与到账结果以玻尔官方页面显示为准。
>
> **请务必低调使用**，那种跑去官方群贴脸开大、自以为是、装逼显摆的臭傻逼别装劳资的插件，滚远点。

## 功能

- **桌面客户端模型通道**：使用玻尔网页会话令牌 `brmToken` 直接调用玻尔桌面客户端同款模型接口（`https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm`），模型列表与对话均走该通道，OpenAI Chat Completions 协议。
- **浏览器一键登录**：自动打开独立临时 Chrome/Edge 配置窗口，提供国内版（中文登录页，支持手机号/微信等）和国际版（英文登录页，支持 Google/邮箱等）两个入口；登录完成后读取 `brmToken` 并关闭窗口、清理临时目录。
- **读取本机桌面端登录态**：在运行 Agent2API 的电脑上只读扫描已登录的玻尔桌面端 Cookie 与 Local Storage，自动校验会话并解析 `brmToken`，不启动、不修改桌面端，也不向插件目录写文件。
- **网页令牌 / Cookie 登录**：支持粘贴 `brmToken`、浏览器 Cookie、含 `brmToken` 的 JSON，或桌面端 `.cookies` 数组；支持自动续期、余额与进度查询。
- **模型目录**：优先读取桌面客户端模型目录（`/scix/llm/models?tag=shrimp-brain-v2`），失败时回落到内置目录；隐藏模型与仅支持非 Chat Completions 协议的模型会被过滤。
- **模型协议**：所有模型统一使用 OpenAI Chat Completions（`@ai-sdk/openai-compatible`，路径 `/chat/completions`），直接兼容 Agent2API 模型映射；每个请求自动附带客户端执行上下文请求头。
- **余额与用量**：主卡片直接显示光子余额、账户余额与近 24 小时用量；光子包明细（剩余数量、合计、7 天内到期、最近到期日）、会员等级、套餐信用值、新手任务与邀请奖励进度统一收在「额度详情」中查看。

## 安装

在 Agent2API 的插件页搜索 **“玻尔科学空间”** 或 **“Bohrium”** 安装；也可以在远程安装处输入：

```text
sudojia/magpie-plugin-bohrium
```

或直接使用仓库地址：

```text
https://github.com/sudojia/magpie-plugin-bohrium
```

兼容 OpenCode v1 JS 插件的 Magpie 版本也可直接加载该仓库或本地插件目录。

## 登录方式

### 1. 浏览器登录（推荐）

1. 在插件账号页选择 **“玻尔科学空间浏览器登录（国内版）”** 或 **“玻尔科学空间浏览器登录（国际版）”**。
2. 插件会用独立临时浏览器打开对应语言的玻尔官方登录页（`platform.bohrium.com/login`，`lang=zh-cn` 或 `lang=en-us`）；新用户完成注册，老用户直接登录。
3. 登录成功后插件自动读取 `brmToken`。
4. 浏览器自动关闭，临时配置目录会被清理。

### 2. 读取本机玻尔桌面端登录态

适合 Agent2API 网关和玻尔桌面端装在同一台电脑，且桌面端已经登录的情况：

1. 先打开并登录玻尔科学空间桌面端。
2. 在 Agent2API 账号页选择 **“读取本机玻尔桌面端登录态”**，无需填写字段。
3. 插件只读扫描本机桌面端数据目录（Windows 默认 `%LOCALAPPDATA%\com.bohrium.scix\.cookies` 和 `EBWebView\Default\Local Storage\leveldb`，并兼容 `com.bohrium.sci`、`%APPDATA%\com.bohrium.scix` 等候选目录），按 JWT 有效期选择最新会话。
4. 读取后会联网校验会话（必要时自动续期），成功后保存 `brmToken` 用于客户端模型通道与余额查询。

注意：读取的是**运行插件/网关的那台电脑**上的桌面端，不是浏览器打开 Agent2API 面板的电脑；如果 Agent2API 部署在远程服务器或容器里，请改用浏览器或网页令牌登录。

### 3. 网页令牌 / Cookie

适合直接粘贴浏览器会话：

- 直接粘贴 `brmToken`；
- 粘贴完整 Cookie 字符串（需包含 `brmToken=...`）；
- 粘贴含 `brmToken` 的 JSON。

## 模型通道说明

- 插件默认使用桌面客户端通道：`https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm`。
- 模型列表请求：`GET /models?tag=shrimp-brain-v2`，使用 `Authorization: Bearer <brmToken>` 与 `x-scix-runtime: client`。
- 对话请求：`POST /chat/completions?tag=shrimp-brain-v2`，除 Bearer 令牌外，插件会为每个请求生成 `x-scix-execution` 头（base64url 编码的执行上下文，`scenario: "local_agent"`，包含随机会话/运行/调用 UUID 与最后一条用户问题）。
- 模型目录按客户端返回的 `api` 字段与 `hidden` 标记过滤：仅保留 `chat_completions` 且未隐藏的模型（例如 `dsflash-high`、`dspro-high`、`kimi-k3`、`kimi-k3.1-pro`、`glm-5.3f`、`glm-5.4`、`qwen4-max`、`standard`、`advanced`）。

## 隐私与运行说明

- 插件不向自身目录写入任何运行时缓存；凭据由 Agent2API / Magpie 宿主保存。
- 插件不会在日志、错误信息或界面中输出完整的 `brmToken`。
- 浏览器登录每次使用独立临时配置目录，并在完成、取消或超时后关闭浏览器、清理目录。
- “读取本机玻尔桌面端登录态”只读运行插件的电脑上玻尔桌面端数据目录中的会话文件，不启动或修改桌面端，不上传本地文件，也不会把令牌写入插件目录。
