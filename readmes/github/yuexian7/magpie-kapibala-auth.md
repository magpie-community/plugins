# Kapibala for Magpie

把 [kapibala.asia](https://kapibala.asia) 的账号接进 [Magpie](https://usemagpie.ai) 的供应商列表：浏览器登录、按分组走模型、钱包与订阅余额、每日签到，一次装好。

这个包是社区插件，不是 Kapibala 官方出品。站点本身跑的是 [New API](https://github.com/QuantumNous/new-api)，所以本插件的登录、密钥和余额读取都按 New API 的接口来做。

---

## 为什么需要它

Kapibala 的网关只认 `sk-` 密钥，而钱包、订阅和签到在面板里。一个插件要同时照顾两头：

| 你想做的事 | 用哪个凭据 | 说明 |
| --- | --- | --- |
| 调模型 | API 密钥 `sk-...` | 一把 key 属于一个分组，比如 `default`、`vip` |
| 查钱包、订阅余额 | 面板访问令牌 `nap_...` | 在站点的「安全与访问」里创建 |
| 每日签到 | 面板访问令牌 `nap_...` | 站点要人机验证时插件会提示你去网页点一下 |

一把 key 就是一个 Magpie 账号。开了两把 key（比如 `default` 和 `vip` 各一把），就登录两次，两个分组各走各的 key，互不串线。

---

## 安装

### 从 GitHub 仓库装

在 Magpie 的 **Plugins（插件）** 页面 → **Add plugin（添加插件）**，填入：

```
github:yuexian7/magpie-kapibala-auth
```

或者用命令行：

```bash
magpie plugin add https://github.com/yuexian7/magpie-kapibala-auth
```

### 从文件夹装

1. 把仓库克隆或下载到一个固定位置，别再移动；
2. Magpie → **Plugins（插件）** → **Add plugin（添加插件）** → **from a folder（从文件夹）**，选中这个目录。

装好后到 **Providers（供应商）** 里会多出一个 **Kapibala** 卡片，点 **Sign in（登录）** 开始。

> 如果之前手写过 Kapibala 的自定义 provider，请先删掉，避免和插件抢同一个 `kapibala` id。

---

## 登录方式

插件提供两种登录方式，都在 Providers 页面里选。

### 方式一：浏览器登录（推荐，默认走邀请链接）

点「浏览器登录」后，插件用一个**自己的浏览器配置目录**打开 Kapibala：

1. 默认打开的是带邀请码的注册页 `https://kapibala.asia/sign-up?aff=rF0m`，新用户可以直接注册；
2. 已经有账号的话，在同一个窗口里登录即可；
3. 登录成功后，插件通过浏览器调试协议拿到面板会话，并用它自动创建（或复用）一把 API 密钥；
4. 拿到密钥后窗口自动关闭，账号出现在 Magpie 里。

整个过程不用复制粘贴任何密钥。用的是插件专属的配置目录（`~/.magpie-kapibala-auth/chrome-profile`），不会动你平时那个 Chrome 的窗口、书签和登录状态。

想改成普通登录页？到 **Providers → Kapibala → 插件选项**，把「以邀请链接登录」关掉即可。这个开关默认开启。

供应商卡片的「注册」操作也会遵循同一个开关；「充值」操作会打开 Kapibala 账户面板。

### 方式二：API Key 登录

已经有密钥的用户可以直接填：

| 字段 | 在哪拿 | 必填吗 |
| --- | --- | --- |
| API 密钥 `sk-...` | kapibala.asia → **API 密钥**（`/keys`） | 必填 |
| 面板访问令牌 `nap_...` | kapibala.asia → **安全与访问**（`/security`）→ **访问令牌** | 第一个账号必填 |

面板令牌负责钱包、订阅、分组识别和签到。**同一个 Kapibala 账号的第二把 key 可以留空**，它的额度和签到会跟着已经登好的那个账号走。

分组不用手填：登录时插件会拿面板令牌去查这把 key 属于哪个分组。

---

## 模型按分组走

不同分组里可能有同名模型。插件在列表里把模型显示成 `<分组>/<模型>`，例如：

```
vip/gpt-5
default/deepseek-chat
```

选哪个，请求就通过那个分组对应的 key 发出去。发往网关前，插件会把 `<分组>/` 前缀去掉，上游看到的是正常的模型名。

如果账号查不到分组（没填面板令牌），模型就按原名显示，不带任何前缀，避免声称一个它其实没有的分组。

模型列表来自 `GET /v1/models`。如果这把 key 在站点上限制了可用模型，接口只返回被允许的那部分；插件不会清掉你在 Magpie 里手动加过的模型，也不会在接口出错时把列表清空。

---

## 用量卡：订阅 + 钱包

用量卡按 Magpie 的订阅卡片样式显示：

- 有生效中的订阅时：第一行是订阅剩余（`已用 / 总量` 与占比），下面一行是钱包余额，卡片上还能看到订阅到期时间；
- 没有订阅时：只显示钱包余额。

同一个 Kapibala 账号的多把 key 共用一张卡：用量卡按面板令牌分组，同一账号不会在面板上重复出现好几份。

金额按 New API 的口径换算：`500000 配额 = 1 美元`。

---

## 每日签到

插件会在每天签到前先查一次今天签过没有，签过就不再重复请求。签到成功后 Magpie 会显示领到的额度。

Kapibala 的签到接口挂着 Cloudflare Turnstile，插件发不出那个验证票据，所以：

- 站点没开签到活动 → 只显示「暂无签到活动」，不会当成失败反复重试；
- 站点这次没要求验证 → 插件直接帮你签下来；
- 站点要求人机验证 → 插件返回「需要验证」，Magpie 会提示你去 `kapibala.asia/profile` 手动点一下签到。

---

## 插件选项

在 **Providers → Kapibala → 插件选项** 里可以改：

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| 以邀请链接登录 | 开 | 开：浏览器登录打开带邀请码的注册页；关：打开普通登录页 |

---

## 接口与凭据

| 用途 | 地址 |
| --- | --- |
| 模型网关 | `https://api.kapibala.asia/v1`（OpenAI 兼容） |
| 面板接口 | `https://kapibala.asia/api` |

凭据只保存在本机 Magpie 的 `plugin-auth.json` 里，不会发往其他地方。

---

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `index.mjs` | 插件入口：登录方式、模型、用量卡、签到、请求转发 |
| `api.mjs` | 面板与网关的接口封装、分组识别、密钥创建 |
| `browser.mjs` | 浏览器登录：专属配置目录、DevTools 协议取会话 |
| `opencode.mjs` | OpenCode 1.x 入口 |
| `opencode2.mjs` | OpenCode 2.x 入口 |

---

## 常见问题

**登录后模型列表是空的？**
先去 kapibala.asia 的 **API 密钥** 页看这把 key 允许哪些模型，没勾上的不会出现在接口返回里。勾上后重新登录一次刷新列表。

**用量卡没有数字？**
说明这个账号没有面板令牌。用浏览器登录会自动拿到；API Key 登录的话需要把 `nap_...` 填上。

**签到提示需要验证？**
这是站点的人机验证，去 kapibala.asia 的个人资料页点一下签到即可。

---

---

## 从本仓库安装

```bash
magpie plugin add https://github.com/yuexian7/magpie-kapibala-auth
```

克隆后用 `node --test` 可以跑测试。

---

## 许可证

MIT
