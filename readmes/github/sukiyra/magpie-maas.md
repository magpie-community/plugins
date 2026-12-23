# DTMaaS · Sukiyra

在 Magpie 里使用[蚂蚁数科 DTMaaS](https://maas.antdigital.com)，自动同步模型列表、标记限时免费模型并查看 Credits 余额。

**[在 Magpie 中安装](https://usemagpie.ai/p/github/sukiyra/magpie-maas)** · 维护者 [sukiyra](https://github.com/sukiyra) · [反馈问题](https://github.com/sukiyra/magpie-maas/issues)

- 供应商 id：`dtmaas` → 模型 id 形如 `dtmaas/qwen3.8-max`
- 统一接入端点：`https://maas-api.antdigital.com/v1`（OpenAI 兼容 Chat Completions）
- 鉴权：DTMaaS API Key（`Authorization: Bearer <key>`）

## 功能

| 功能 | 说明 |
|---|---|
| API Key 登录 | 在 maas.antdigital.com 控制台「API Key」页面创建的 MaaS API Key |
| **模型列表自动获取** | `provider.models` 实时调用 `GET https://maas-api.antdigital.com/v1/models`（Anthropic 兼容，支持游标分页 `after_id`）→ 自动映射 `display_name`、`max_input_tokens`、`max_tokens`、`created_at`；该接口不可用时回退 `GET https://maas-api.antdigital.com/compatible-mode/v1/models`（OpenAI 兼容，一次返回全量） |
| **剩余积分（Credits）** | `auth.usage` 调用 DTMaaS 控制台 `GET /api/v1/tenants/{tenantId}/credit/plan/overview`，返回总 Credits、剩余 Credits（`balance` 窗口，路由按它走）、本月已消费，以及每个生效套餐的已用/剩余 |
| 失败保护 | 模型列表全部失败时 `magpie.fellBack`，保留上一次的列表并注明原因；控制台 Cookie 失效（403）时给出提示，不把账号标记为失效 |

## 安装

打开[插件分享页](https://usemagpie.ai/p/github/sukiyra/magpie-maas)，点「Open in magpie」，确认发布者为 **sukiyra** 后点「安装」。也可以直接运行：

```powershell
magpie plugin add github:sukiyra/magpie-maas
```

装好后，到 Magpie「我的模型 → 供应商」选择 **DTMaaS · Sukiyra** 并登录。如果电脑上有多个 DTMaaS 插件，可在「插件 → 已安装」中指定本插件提供 `dtmaas`。

每个人都要使用自己的 DTMaaS 账号。API Key 和浏览器登录产生的会话由运行 Magpie 的主机保存在 `~/.config/magpie/plugin-auth.json`。分享插件时只发插件分享页，不要发送这个文件或带有 `state` 的登录地址。

## 登录（两种方式）

### 1. DTMaaS API Key

在 [maas.antdigital.com](https://maas.antdigital.com) 控制台 → API Key 页面创建，形如 `sk-...`。
保存后即可使用：`provider.models` 会自动拉取这个 Key 可访问的模型并刷新目录。

### 2. 浏览器登录（专用无痕窗口，自动获取 Cookie / 租户 ID）— 用于「剩余积分」

`auth.usage` 的控制台接口是 Cookie 登录态（AntCloud IAM）。选「**浏览器登录（自动打开专用无痕窗口）**」这个登录方式。

1. 按提示填一次 DTMaaS API Key（和 API Key 登录用同一个 Key，成功后合并到同一个账号）。
2. **本机 Magpie** 下，插件按需在后台无窗口地启动 **DTMaaS · Sukiyra 登录助手**并直接调用它（`http://127.0.0.1:37841/start`），
   由助手启动一个**全新的专用无痕 Chrome/Edge 窗口**（`--incognito` + 临时 `--user-data-dir`，不共用平时浏览器登录态），
   打开 `https://maas.antdigital.com/console/token-plan`。只会打开这一个窗口：插件返回 `opened: true`，
   Magpie 不会再额外打开默认浏览器的等待页。不开机自启、不常驻：登录结束且空闲 5 分钟后助手自动退出。
3. 你在这个无痕窗口里正常登录。登录成功后助手通过 Chrome DevTools Protocol 自动读取：
   - `Network.getCookies` → 控制台会话 Cookie（含 HttpOnly）
   - `localStorage['dtmaas_user_info']` → `tenantId`（缺省回退 `userId`）
4. 助手把 `{tenantId, cookie, email}` POST 回发起登录的 Magpie 的 `/__maas_login/result`；插件的 `callback()`
   用 `credit/plan/overview` 验证后写入账号 metadata（`consoleCookie` / `tenantId`），返回 `accountId: tenantId`
   （Magpie 按 accountId 匹配账号，避免多个账号/重新登录时串号）。`auth.usage` 马上显示 **Credits 剩余**。
   无痕窗口自动关闭，**不需要手输验证码或粘贴 Cookie**。

> 云端 Magpie 访问不到你电脑的回环地址，或本机直启失败时，会打开登录中转页 `/__maas_login/start?state=…`：
> 中转页调用本机助手打开专用无痕窗口，并轮询 `/__maas_login/status`。登录成功后页面显示「登录成功」并尝试自动关闭
> （浏览器不允许脚本关闭时手动关掉标签页即可），不会再一直停在等待状态。

> ⚠ 已经用浏览器登录补好 consoleCookie 的账号，不要再用「改用 API 密钥」把同一把 Key 重新提交一遍：
> 普通 API Key 登录不带 metadata，会把该账号已有的 consoleCookie/tenantId 覆盖掉（显示「还没有控制台会话」）。
> 如果已经发生，重新选择「浏览器登录」即可恢复余额显示。

#### 本机登录助手（按需启动，不用时自动退出）

本机 Magpie 不会开机自启登录助手，也不会让它长期常驻：只有在你点「浏览器登录」时，插件才会在后台
无窗口地启动它；登录结束（无痕窗口关闭）且空闲 5 分钟后助手自动退出，释放端口和内存。下次登录会再次按需启动。
助手会自动查找已安装的 Chrome/Edge，并且只监听 `127.0.0.1:37841`。

如果使用云端 Magpie、自动启动被安全软件拦截，或想手动常驻，可以在用户电脑上运行：

```powershell
node client-helper/maas-login-helper.mjs
```

- 默认只允许本机页面发起登录，回传地址必须与发起页面同源。助手不跟随回传重定向。
- 日志：`%TEMP%\magpie-maas-sukiyra-login-helper.log`
- 插件按需启动的助手默认空闲 5 分钟退出，可用环境变量 `MAGPIE_MAAS_HELPER_IDLE_MS`（毫秒）调整；设为 `0` 表示不自动退出
- 手动运行的助手默认常驻（适合云端 Magpie），设置 `MAGPIE_MAAS_HELPER_IDLE_MS` 也会在空闲后退出
- 设置 `MAGPIE_MAAS_HELPER_AUTOSTART=0` 可禁止插件自动启动助手（例如你自己管理助手进程）
- 误关专用无痕窗口后，可以直接点 Magpie 里的「Open again」或中转页上的「重新打开登录窗口」，不用重新填写 API Key；助手已空闲退出时，回到 Magpie 重新点「浏览器登录」会再次按需启动
- 云端 Magpie 的登录页面会自动连它，不需要手动刷新或粘贴任何内容

#### 本机与云端部署

- 本机 Magpie 默认**直启**登录助手并返回 `opened: true`，由助手打开唯一的专用无痕窗口；`http://127.0.0.1:17842/__maas_login/start` 中转页只作为 Magpie 里「Open again」/登录链接的回退入口，端口占用时自动改用空闲端口，不需要 nginx。请使用每次登录新生成的链接。
- 设置环境变量 `MAGPIE_MAAS_DIRECT_START=0` 可关闭本机直启，强制走中转页流程（排查问题时用）。
- 云端 Magpie 设置环境变量 `MAGPIE_PUBLIC_URL=https://<你的域名>:<端口>`，插件用它生成 `/__maas_login/start?state=…` 链接，不会尝试直启本机助手
- 仅在使用自己信任的云端 Magpie 时，在用户电脑上为助手设置 `MAGPIE_MAAS_ALLOWED_ORIGINS`，填入同一 HTTPS 来源（不含路径或结尾斜杠），然后重启助手。云端主机会收到并保存你的控制台会话。
- 云端 nginx 把 `/__maas_login/` 反代到插件在 `127.0.0.1:17842` 上开的登录中转服务（GET `/__maas_login/start`、GET `/__maas_login/status`、POST `/__maas_login/result`）。`/__maas_login/status` 只返回 `pending` / `verifying` / `completed` / `failed` / `expired` 状态与提示文字，不包含 Cookie、邮箱或 API Key
- `MAGPIE_MAAS_RESULT_PORT` 可改结果服务端口（默认 17842）
- 若只是用模型，选「DTMaaS API Key」方式直接填 Key 即可；浏览器登录只是多显示 Credits 余额。

登录后账号卡片会显示 **Credits 剩余**（`balance` 窗口，magpie 显示“剩余 N 积分”，路由按剩余数决定先后），
下面还带「本月已消费 Credits」和每个生效套餐的明细（套餐名 / 已用 / 总量 / 到期日）。

## 免费模型标记

`/v1/models` 本身不带价格/免费信息。插件在刷新模型列表时还会请求 DTMaaS 模型市场公开接口：

```
GET https://maas.antdigital.com/api/v1/model-service/public/page-list?free=true&page=1&pageSize=100
```

`data.items[].name` 是当前「限时免费」的模型 id。命中的模型在 Magpie 的模型元数据里写：

- `free: true` → Magpie 的「免费」筛选/排序会把它当免费模型
- `tag: "限时免费"` → 模型选择器里显示小标签

免费接口失败时不会让整个模型列表失败，并保留上一次的免费标记；免费名单变化后下一次刷新会更新。

## 数据口径

- `credit/plan/overview` 返回的 `totalRemainingCredit` → 窗口 `Credits.balance`（数值保持原精度，供路由用）；
  `balanceText` 用最多 2 位小数显示，如 `8999.9913 → 8,999.99`（不再四舍五入成 `9,000`）。
- `totalCredit` → `Credits.limit`；`monthlyConsumedCredit` → 「本月已消费 Credits」（`0.0087 → 0.01 credits`）。
- `activePackages[]` → 每条一个 `aside` 窗口。真实接口没有 `usedCredit`，用 `totalCredit - remainingCredit` 算已用
  （如 `2000 - 1999.9913 = 0.0087`），显示 `1,999.99 / 2,000 credits`，并给出百分比。
- 到期：有 `expireTime` 用它，否则用 `expireDays` 按当前时间换算 `resetsAt`。
- 其它：`totalConsumedCredit`；Magpie 读 quota 本身会按需刷新（约 1 分钟内缓存，可在 Usage 页点刷新/`magpie quota refresh dtmaas` 强制重读）。

## 开发 / 测试

在源码目录运行 `magpie plugin add .` 即可加载本地版本。运行测试：

```powershell
node --test test.mjs
```

测试用 mock fetch 覆盖：Anthropic 分页模型列表、OpenAI 回退、两者全失败时的 `magpie.fellBack`、
credit overview → usage 映射、无 Cookie 提示、403 提示，以及浏览器登录的本机直启/回退、云端流程、
状态轮询（pending → verifying → completed / failed）、等待页脚本和登录助手空闲自动退出。

可选冒烟（需要本机 Chrome / Edge，会弹专用浏览器窗口，跑完自动关）：

```powershell
node smoke-browser-login.mjs   # 用 CDP 模拟登录态，验证能自动读到 tenantId + Cookie
```
