# magpie-croli-budy

把 Croli 本机代理接入 magpie，附带一个任务面板。

![license](https://img.shields.io/badge/license-MIT-blue) ![platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)

## 特性

- 接入 Croli 免费模型，支持流式回复
- 每日自动签到、自动领取首聊奖励（仅真实对话成功后上报）
- 额度卡片：今日免费额度、积分余额
- 任务中心页面：今日任务、邀请码、额度

## 使用条件

需要 Windows x64 与已登录的 Croli 桌面端（验证版本 0.0.19）。客户端未运行时插件会尝试启动它，再等待代理就绪。插件复用客户端注入的本机代理，不实现设备注册。

## 安装

把目录放到 `~/.config/magpie/plugins/local/magpie-croli-budy`，在 `~/.config/magpie/plugins/package.json` 的 `dependencies` 中加入：

```json
"magpie-croli-budy": "file:./local/magpie-croli-budy"
```

运行 `bun install`，在 magpie 插件配置中登记 `magpie-croli-budy`，重新加载插件。供应商选择「Croli 免费模型」，用「从本机 Croli 登录态导入」。

## 模型

默认展示 5 个模型，按以下顺序排列，并与代理返回的目录取交集。Luna 默认隐藏，可在「显示不稳定模型」中开启。

| 模型 ID | 名称 |
| --- | --- |
| `gpt-6.1-sol` | GPT-6.1 Sol |
| `claude-opus-5.5` | Claude Opus 5.5 |
| `gpt-5.6-sol` | GPT-5.6 Sol |
| `claude-sonnet-5-5` | Claude Sonnet 5.5 |
| `DeepSeek-V4.1-Flash` | DeepSeek V4.1 Flash |
| `gpt-5.6-luna` | GPT-5.6 Luna（默认隐藏） |

模型目录存在不代表上游始终可用，额度与服务状态由 Croli 决定。

## 任务面板

侧边栏「插件」下的「Croli 任务中心」，显示今日任务、邀请码与进度、今日额度与积分余额。数据由 `budy.hooks.mjs` 每 60 秒写入 `page/tasks.js`，页面用 `<script>` 加载，不直连网络。邀请奖励需真实好友注册后由服务端结算，插件不伪造邀请。

## 测试

```text
node --test index.test.mjs
```

12 个用例，覆盖连接校验、请求转发、额度解析与首聊奖励的判定。不需要真实账号，不发出外网请求。

## 许可

MIT，见 `LICENSE`。

第三方非官方插件，与 magpie、Croli 的开发者没有关联。
