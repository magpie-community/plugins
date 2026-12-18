# magpie-maas

蚂蚁数科 **DTMaaS**（[maas.antdigital.com](https://maas.antdigital.com)）的 Magpie 供应商插件。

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

```powershell
# 在插件目录（本目录）执行：目录就地加载
& "C:\Users\zaocan\Desktop\magpie-windows-amd64.exe" plugin add .
```

或把本目录路径给 `plugin add`。装好后到 Magpie「模型 → 供应商」能看到「蚂蚁数科 DTMaaS」，点登录。

## 登录（两种方式）

### 1. DTMaaS API Key

在 [maas.antdigital.com](https://maas.antdigital.com) 控制台 → API Key 页面创建，形如 `sk-...`。
保存后即可使用：`provider.models` 会自动拉取这个 Key 可访问的模型并刷新目录。

### 2. 浏览器登录（专用无痕窗口，自动获取 Cookie / 租户 ID）— 用于「剩余积分」

`auth.usage` 的控制台接口是 Cookie 登录态（AntCloud IAM）。选「**浏览器登录（在当前电脑的浏览器打开）**」这个登录方式。

云端 Magpie 跑在 Linux 服务器上，不能也不该在服务器上启动 Chrome。流程是：

1. 按提示填一次 DTMaaS API Key（和 API Key 登录用同一个 Key，成功后合并到同一个账号）。
2. Magpie 在**你当前电脑的浏览器**打开插件提供的 `/__maas_login/start?state=…` 页面；
   该页面调用本机的 **magpie-maas 登录助手**（`http://127.0.0.1:37841/start`）。
3. 登录助手在你电脑上启动一个**全新的专用无痕 Chrome/Edge 窗口**
   （`--incognito` + 临时 `--user-data-dir`，不共用平时浏览器登录态），打开
   `https://maas.antdigital.com/console/token-plan`。
4. 你在这个无痕窗口里正常登录。登录成功后助手通过 Chrome DevTools Protocol 自动读取：
   - `Network.getCookies` → 控制台会话 Cookie（含 HttpOnly）
   - `localStorage['dtmaas_user_info']` → `tenantId`（缺省回退 `userId`）
5. 助手把 `{tenantId, cookie, email}` POST 回云端 Magpie 的 `/__maas_login/result`；插件的 `callback()`
   用 `credit/plan/overview` 验证后写入账号 metadata（`consoleCookie` / `tenantId`），返回 `accountId: tenantId`
   （Magpie 按 accountId 匹配账号，避免多个账号/重新登录时串号）。`auth.usage` 马上显示 **Credits 剩余**。
   无痕窗口自动关闭，**不需要手输验证码或粘贴 Cookie**。

> ⚠ 已经用浏览器登录补好 consoleCookie 的账号，不要再用「改用 API 密钥」把同一把 Key 重新提交一遍：
> 普通 API Key 登录不带 metadata，会把该账号已有的 consoleCookie/tenantId 覆盖掉（显示「还没有控制台会话」）。
> 如果已经发生，点一次「浏览器登录（在当前电脑的浏览器打开）」即可补回；v0.1.6 起成功结果带 accountId 固定同一账号。

#### 本机登录助手

在用户电脑上运行（Node 18+，Windows 上会自动找已安装的 Chrome/Edge）：

```powershell
node client-helper/maas-login-helper.mjs
```

- 只监听 `127.0.0.1:37841`，不接受公网连接；CORS 只允许 Magpie 页面来源
- 日志：`%TEMP%\magpie-maas-login-helper.log`
- 可以加到 Windows 启动项（例如快捷方式放到 `shell:startup`）常驻；云端 Magpie 的登录页面
  会自动连它，不需要手动刷新或粘贴任何内容

#### 云端需要的配套

- 环境变量 `MAGPIE_PUBLIC_URL=https://<你的域名>:<端口>`，插件用它生成 `/__maas_login/start?state=…` 链接
- nginx 把 `/__maas_login/` 反代到插件在 `127.0.0.1:17842` 上开的登录中转服务（GET `/__maas_login/start`、POST `/__maas_login/result`）
- `MAGPIE_MAAS_RESULT_PORT` 可改结果服务端口（默认 17842）
- 若只是用模型，选「DTMaaS API Key」方式直接填 Key 即可；浏览器登录只是多显示 Credits 余额。

登录后账号卡片会显示 **Credits 剩余**（`balance` 窗口，magpie 显示“剩余 N 积分”，路由按剩余数决定先后），
下面还带「本月已消费 Credits」和每个生效套餐的明细（套餐名 / 已用 / 总量 / 到期日）。

> 旧的 `browserLoginAuthorize`（本机 Chrome CDP 自动登录，无需助手）仍保留供本机 Magpie 使用，
> 但云端页面的登录按钮走的是上面的客户端助手流程。

## 免费模型标记

`/v1/models` 本身不带价格/免费信息。插件在刷新模型列表时还会请求 DTMaaS 模型市场公开接口：

```
GET https://maas.antdigital.com/api/v1/model-service/public/page-list?free=true&page=1&pageSize=100
```

`data.items[].name` 是当前「限时免费」的模型 id。命中的模型在 Magpie 的模型元数据里写：

- `free: true` → Magpie 的「免费」筛选/排序会把它当免费模型
- `tag: "限时免费"` → 模型选择器里显示小标签

免费接口失败时不会让整个模型列表失败，并保留上一次的免费标记；免费名单变化后下一次刷新会更新。

> 另：`/v1/models` 的 `limit` 上限是 100（传 200 会 HTTP 400）。0.1.3 已改为 `limit=100`，
> 所以能拿到官方模型列表里的 `display_name`、上下文长度和最大输出；之前只能回退到 compatible-mode 列表。

## 数据口径

- `credit/plan/overview` 返回的 `totalRemainingCredit` → 窗口 `Credits.balance`（数值保持原精度，供路由用）；
  `balanceText` 用最多 2 位小数显示，如 `8999.9913 → 8,999.99`（不再四舍五入成 `9,000`）。
- `totalCredit` → `Credits.limit`；`monthlyConsumedCredit` → 「本月已消费 Credits」（`0.0087 → 0.01 credits`）。
- `activePackages[]` → 每条一个 `aside` 窗口。真实接口没有 `usedCredit`，用 `totalCredit - remainingCredit` 算已用
  （如 `2000 - 1999.9913 = 0.0087`），显示 `1,999.99 / 2,000 credits`，并给出百分比。
- 到期：有 `expireTime` 用它，否则用 `expireDays` 按当前时间换算 `resetsAt`。
- 其它：`totalConsumedCredit`；Magpie 读 quota 本身会按需刷新（约 1 分钟内缓存，可在 Usage 页点刷新/`magpie quota refresh dtmaas` 强制重读）。

## 开发 / 测试

```powershell
node --test test.mjs
```

测试用 mock fetch 覆盖：Anthropic 分页模型列表、OpenAI 回退、两者全失败时的 `magpie.fellBack`、
credit overview → usage 映射、无 Cookie 提示、403 提示。

可选冒烟（需要本机 Chrome / Edge，会弹专用浏览器窗口，跑完自动关）：

```powershell
node smoke-browser-login.mjs   # 用 CDP 模拟登录态，验证能自动读到 tenantId + Cookie
```
