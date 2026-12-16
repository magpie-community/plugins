# 100milionseek

[100milionseek](https://100milionseek.top/docs) 的 Magpie Router 供应商插件。

```sh
magpie plugin add ./magpie-100milionseek
```

在 Magpie 的 Providers 中选择 `100milionseek`，输入 API Key。插件通过 `GET /v1/models` 验证 Key、读取模型列表，并从同一响应的 `x-quota-*` 头读取一次性免费 Token 额度。每个新账户注册时一次性获得 100M 免费 Token，用完不再补充。

模型能力与思考等级通过 `@opencode-ai/models` 从 models.dev 目录（`https://models.opencode.ai`）读取：`capabilities.input` / `output` / `reasoning` / `temperature`，以及 `deepseek-v4.1-flash-free` 的 `low` / `high` / `max` 三档思考等级都会写入 Magpie 的模型结构。`capabilities.toolcall` / `attachment` 是 OpenCode 的模型字段，Magpie 宿主的 `rowOf` 不读取，因此本插件不输出它们。插件不缓存目录数据，刷新频率由 Magpie 缓存模型列表的节奏控制。目录暂不可用时，插件仍按 `GET /v1/models` 返回上下文与输出上限，并保留已知模型的内置能力。

Magpie 使用账号的 Key 把 OpenAI 兼容聊天请求（含流式请求）发往 `https://100milionseek.top/v1`。插件和供应商均使用内置的官网 favicon。

本地测试：`npm test`。

## 免费模型与额度

`deepseek-v4.1-flash-free` 只是不收费，它的调用仍计入每个账号一次性 100,000,000 Token 的额度；判定接口每 Token 按 0.2 计。Magpie 的 `free` 标记表示“不消耗套餐额度”，所以插件不把该模型标成 `free: true`。

## 模型列表合并

Magpie 的 models hook 返回值会整体替换宿主已有的模型表：`internal/plugin/host.js` 的 `info()` 在 hook 返回后执行 `out.models = Object.fromEntries(...)`。因此列表成功时，用户手动添加到该 provider 的模型不会出现在模型列表中；按模型 id 发起请求仍可路由。这是 Magpie 宿主的行为，本插件保持现状。

## 路由判定（System One）

插件在 config 中声明 `decide: true`，并在模型列表中加入 `jev-1.13-free`（`decides: true`）。Magpie 会把路由组的判定请求发到 provider base 的 `/systemone`，即 `https://100milionseek.top/v1/systemone`；插件把服务返回的每题概率整理成 Magpie 读取的 `answers` 形状。判定模型不会出现在 agent 的模型选择中，只作为路由分类器使用。

## 发版

`.github/workflows/release.yml` 只接受 `main` 上的 `release.json` 推送，或仅限 `main` 的手动运行，不支持从其它分支发布。工作流会在本次推送（手动运行时为最近一个 `v*` tag 到当前 `main`）的提交范围内找出同时改动 `package.json` 与 `release.json` 的发版提交，校验该提交与 `main` 最终版本的版本号一致，然后对最终 `main` 状态运行 `npm test`，并对发版提交执行覆盖检查；rebase 合并把版本提交与其它提交拆开时仍按同一规则处理。tag 与 GitHub Release 指向本次推送/手动运行的 `main` 状态，确保不丢弃版本提交之后的其它已合并改动。配置 `NPM_TOKEN` 时同一工作流会执行 `npm publish`；没有配置则只发 GitHub Release。PR 阶段不会发布。
