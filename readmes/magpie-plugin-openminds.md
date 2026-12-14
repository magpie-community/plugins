# magpie-plugin-openminds

OpenMinds（[openminds.one](https://openminds.one)）的原生 Magpie provider 插件。支持浏览器与网站令牌登录、自动分组 API Key、单飞令牌续期、余额与 Astra 专属额度面板，以及领取后复核的每日补额。

## 安装

需要 Node.js 18 或更新版本。在 Magpie 中通过 GitHub 直接安装：

```sh
magpie plugin add github:loveliveao/magpie-plugin-openminds
```

也可以克隆后从本地目录安装：

```sh
magpie plugin add /path/to/magpie-plugin-openminds
```

安装后选择 OpenMinds provider，完成账号登录并选择模型。插件默认提供模型列表，也会通过 `/v1/models` 发现可用模型（过滤 `gpt-image*`）；多分组账号按模型路由到对应 API Key，包括独立 Astra 分组。

## 插件选项

```sh
magpie plugin options magpie-plugin-openminds
```

`autoCreateKeys` 默认为 `true`：登录时发现已有分组 API Key，并在需要时保守创建缺失的密钥。设置为 `false` 后，登录仍会发现已有密钥，但不会创建新密钥。运行时补查密钥不创建密钥。

## 三种登录方式

1. **浏览器登录（推荐）**：自动打开独立临时浏览器配置目录，登录并完成站点验证后捕获会话、关闭窗口。不会复用上一账号的浏览器会话；支持模型调用、额度查询和每日领取。
2. **网站访问令牌登录**：输入浏览器 `localStorage.auth_token`，可选输入 `localStorage.refresh_token` 以启用自动续期。支持额度查询和每日领取；并发请求共享单次刷新，保留令牌轮换恢复与持久化重试。
3. **API Key 登录**：使用已有 API Key 调用模型，不支持面板额度查询或每日领取。

前两种方式可填写账号备注；留空时使用站点邮箱或用户名。请仅在登录流程中输入凭据，不要把令牌、密钥或浏览器会话提交到仓库。

若 Chrome、Edge、Chromium 或 Brave 位于自定义路径，请在启动 Magpie 前设置浏览器可执行文件：

```sh
export OPENMINDS_BROWSER=/path/to/chromium
```

## Usage 卡片

使用浏览器或网站令牌登录后，Usage 卡片展示：

- **普通余额**：账号通用余额。
- **Astra 专属额度**：独立的 Astra 额度窗口。
- **每日领取**：当天补额领取状态。
- **今日消费**：当天已消耗额度。

额度读取会在需要时自动刷新会话；纯 API Key 登录会提示改用支持面板的登录方式。

## Daily Check-in / 每日领取

在 **Settings → Usage → Plugins** 中操作每日领取，也可使用命令：

```sh
magpie accounts checkin
```

插件先查询领取状态，再提交每日领取，最后重新核验结果：`GET /claim/api/status` → `POST /claim/api/daily` → 状态复核。不会仅凭提交请求成功就报告领取成功。

若余额已满，服务可能拒绝或暂缓发放；插件将其视为可重试失败，而不是虚报成功。消耗部分额度后再重试。纯 API Key 登录不支持每日领取。

## 开发与测试

```sh
npm test
```

测试使用 Node.js 内置测试运行器；入口通过 `createOpenMindsServer` 支持注入请求实现、浏览器登录实现及超时时间。默认导出为 Magpie 原生插件对象 `{ id, server }`。
