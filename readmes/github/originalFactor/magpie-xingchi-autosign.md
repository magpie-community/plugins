# magpie-xingchi-autosign

星驰自动任务插件，参考 `magpie-plugin-xingchi` 的面板接口实现，仅保留：

- 手动导入网页登录会话（支持多账号与 refresh_token 续期）。
- 自动签到。
- 自动转盘抽奖。
- 自动开盲盒，优先于转盘。

**没有模型、gateway、请求协议改写、API Key 登录、API Key 查询或创建、分组管理、消费追踪。** 仅请求 `https://api.xingchiapi.com/api/v1` 下的任务与会话接口。

## 为什么不使用 iframe

实测星驰登录页返回 `X-Frame-Options: DENY` 和 CSP `frame-ancestors 'none'`；同时 [Magpie 插件页面](https://usemagpie.ai/docs/zh/plugins) 不允许嵌套 iframe，也没有向页面提供读取/写入账号凭据的桥接接口。普通 iframe 无法嵌入登录页或读取其跨域 localStorage。

本插件不剥除这些安全策略，不关闭浏览器安全检查，不使用 CDP 或调试端口。选择手动导入会话，密码与验证码只在星驰网页输入。

## 要求与安装

- Magpie **v0.1.684 或更新版本**，需要 Bun 和宿主的账号锁 / 凭据存储接口。
- Node.js 22+ 用于开发测试；无 npm 依赖，无编译步骤。

在当前项目目录执行：

```sh
magpie plugin add .
magpie plugin login xingchi-autosign
```

登录入口会打开普通浏览器中的星驰面板。正常登录后，在 **`https://xingchiapi.com` 页面自身**的开发者工具控制台执行以下命令（先确认命令仅复制会话字段）：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

将 JSON 粘贴到 Magpie 登录流程的验证码 / code 输入框。它不是邮箱验证码，而是此插件的会话导入内容。插件先请求 `/auth/me` 验证会话，再按服务器返回的邮箱或用户 ID 保存账号。

**这些令牌具有账号访问权限。只粘贴到本地 Magpie，不要发到聊天、工单、截图或代码仓库；导入后清除剪贴板。** 不要在不可信网页的控制台执行任何代码。没有 `copy()` 辅助函数的浏览器可以先计算该 JSON，再手动复制输出。

也接受单独的 `auth_token`，但没有 `refresh_token` 时过期后需要重新导入。不接受 `sk-` API Key。再次执行登录命令可添加其他账号；同一账号按 Magpie 的账号规则更新。

独立的账号标识为 **`xingchi-autosign`**，不会覆盖参考插件的 `xingchi` 账号；已有账号需重新导入一次。

## 自动化如何触发

### 签到

在 Magpie 中开启该提供商的每日自动签到。Magpie 按北京时间每天为每个账号调用 `auth.checkin`。本插件先查当天状态，未领取才提交；已签、活动未开启、会话过期和领取失败分别返回对应结果。

### 抽奖与盲盒

由 Magpie 的 `auth.usage` **账号用量刷新**驱动，不依赖任何模型请求或消费记录：

1. 首次刷新检查机会，优先开一个盲盒，没有可开盲盒才抽一次转盘。
2. 每轮最多一个领取动作；还有待办时至少间隔 **3 分钟**，没有待办时至少间隔 **30 分钟**再检查。
3. 达到转盘日上限时不再抽奖，但仍可处理盲盒。
4. 忙碌、超时和网络失败不立即重试领取，至少等 3 分钟再读服务器状态，避免不确定的 POST 被重复提交。
5. 每个账号独立保存冷却状态，重启后仍生效；先成功保存冷却时间，再发任务请求。状态文件损坏或无法保存时暂停自动抽奖，不假装成功。

**不是独立的后台定时器。** Magpie 未运行、不刷新账号用量，或宿主未对空模型提供商进行轮询时，不会自动处理抽奖 / 盲盒。可用 `magpie quota xingchi-autosign` 主动刷新；实际自动刷新频率由 Magpie 决定。签到仍需打开宿主签到开关。

不要设置 `MAGPIE_NO_ACCOUNTS=1`：实测它会同时隐藏本插件的账号，使 `quota` / 账号轮询无法调用任务。若已经登录但提示不存在此提供商，先检查该变量和 Magpie 的账号发现设置。

可分别关闭抽奖或盲盒（不会影响自动签到）：

```sh
magpie plugin options magpie-xingchi-autosign '{"autoLottery":false,"autoBlindBox":true}'
```

两项的插件默认值均为 `true`；选项变更后可能需在 Magpie 中关闭再启用插件。都设为 `false` 时仅查询活动状态，不领取奖励。

## 凭据、状态和并发

- 会话由 Magpie 的账号凭据存储保存；不写入插件任务文件。
- 任务状态位于宿主配置目录的 `xingchi-autosign-state/` 下，文件名为账号作用域的 SHA-256，不包含邮箱或令牌。
- 账号任务使用进程内串行队列，并由宿主 `client.auth.lock` 保证账号范围的跨进程互斥；缺少该接口时拒绝执行任务。
- 续期保存完整账号对象，保留 accountId，避免轮换令牌丢失。保存失败会报告错误，不继续使用未保存的令牌领取。
- 不跟随面板接口重定向，避免向其他地址发送凭据；只允许固定的八个任务 / 会话路由。
- 用量刷新总请求预算为 3 秒，签到和主动续期为 10 秒。超时不代表服务器一定未执行操作，下轮会先读取最新状态。
- 本插件无模型，不应用于模型请求。空模型提供商在不同宿主版本的展示和自动轮询行为须以实际 Magpie 为准。

## 验证与开发

```sh
npm run check
npm test
npm pack --dry-run
```

测试只使用模拟面板响应，不使用真实账号、不领取真实奖励。已在本机真实 Magpie CLI 的隔离配置中验证：插件加载、拒绝 API Key、手动会话导入、无模型账号展示、账号锁、用量刷新触发抽奖、冷却防重复，以及冷却到期后开盲盒。

可复现的真实宿主冒烟脚本（需要 Python 3，临时配置自动清理，全部星驰请求在测试包装插件中模拟）：

```sh
python -I scripts/smoke-magpie.py /path/to/magpie
```

Windows 请传入 `magpie.com` 的路径。脚本会让隔离的 Magpie 使用自己的临时 Bun 缓存，首次可能下载 Bun。真实账号登录、宿主每日签到调度、GUI 周期轮询与奖励到账仍需用户在自己的环境验证。

`index.mjs` 仅导出插件函数；其他模块不是插件入口。发布前审查打包文件，按需移除 `private: true`。

## 致谢与许可证

面板接口和任务语义参考本机的 `magpie-plugin-xingchi`（MIT，Copyright © 2026 postdare）。沿用其 MIT 许可，见 `LICENSE`。Magpie 集成约定见 <https://usemagpie.ai/docs/zh/plugins>。
