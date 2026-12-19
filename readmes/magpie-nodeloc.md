# NodeLoc 中转站 · Magpie 插件

[nun.loc.cc](https://nun.loc.cc) 中转站的 Magpie 提供商插件。provider id 是 `nunloc`。

## 能做什么

- 浏览器登录（NodeLoc / FreeDNS OAuth）：在系统默认浏览器打开登录页，再粘贴网页 Cookie
- 网页 Cookie 登录：直接粘贴 DevTools 里的 Cookie
- API Key 登录：只用于模型调用，无法查询余额
- 登录后自动读取 / 创建账号的 API Key，并从 `/api/me` 取得该账号专属的网关地址
- 自动从网关 `/v1/models` 同步模型列表
- 在账号卡片展示余额、已用余额与请求次数

## 安装

本地目录直接导入：

```sh
magpie plugin add ./nunloc
```

或从 npm 安装：

```sh
magpie plugin add magpie-nodeloc
```

也可以使用 GitHub 仓库地址：

```text
hooweiwei/magpie-nunloc
```

## 登录方式

### 1. 浏览器登录

点击「NodeLoc 浏览器登录」，插件会在系统默认浏览器中打开 `https://nun.loc.cc`。完成 NodeLoc / FreeDNS 授权后，按下一节的方法复制 Cookie 并粘贴回来，插件会自动读取或创建 API Key。

### 2. 网页 Cookie 登录

在浏览器登录 `nun.loc.cc` 后，打开开发者工具：

- Network → 任意 `nun.loc.cc` 请求 → Request Headers → `Cookie`，复制整段；
- 或 Application → Cookies → `https://nun.loc.cc`。

把 Cookie 粘贴到插件的输入框即可。支持 `name=value; name2=value2`、带 `Cookie:` 前缀，或 `{"cookie":"..."}` 形式的 JSON。

### 3. API Key 登录

只填写网关 Key（`om-...`）。这种方式不能查询余额，也不能使用面板功能。若网关地址不是默认值，可以填 JSON：

```json
{ "key": "om-...", "baseUrl": "https://api.nun.loc.cc/<账号路径>/v1" }
```

`baseUrl` 可以在面板登录后的 `/api/me` 响应里的 `site.base_url` 找到。

## 说明

- 面板：`https://nun.loc.cc`（Cookie 会话）
- 网关：OpenAI 兼容接口，地址由面板下发，不同账号路径不同
- 网页会话过期后，插件会提示重新登录；有 Cookie 时会在刷新时自动续期
- 零运行时依赖，仅使用 Node/Bun 内置模块与 `fetch`

## 开发

```sh
cd nunloc
node --test test/nunloc.test.mjs
```
