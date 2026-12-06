# 元空AI · magpie 插件（账号密码登录版）

把元空AI 的两条产品线接进 magpie。v0.4.0 新增「账号密码登录」：**token 过期自动重登，再也不用手动换 token**。

## 渠道

| 渠道 | provider | 登录方式 | 模型 |
|---|---|---|---|
| 酷表 ChatExcel | `chatexcel` | 账号密码登录（推荐）、粘贴网址、浏览器登录、本机导入 | `deepseek-v4.1-flash` |
| E2Sci | `e2sci` | 粘贴网址登录、浏览器登录 | `e2sci-default` |

## 账号密码登录（推荐，永不过期）

ChatExcel 的 token 会失效，而且同账号每次登录会顶掉旧 token。用「账号密码登录」后，插件保存账号密码，token 由插件自己获取：

- 每次调用前用密码现登拿最新 token
- token 失效（401）自动重新登录重试
- magpie 的 `refresh` 钩子在 token 到期前也会自动重登

**密码不会过期，登录后永远不用再管 token。**

用法：添加供应商 → 元空AI（酷表 ChatExcel）→ 登录方式选「**账号密码登录（永不过期 · 推荐）**」→ 填账号（手机号或邮箱）+ 密码 → 确定。

一个号一个账号，可以加多个。密码只保存在 magpie 本地的 auth 记录里，用于自动重登。

## 其他登录方式

- **粘贴网址登录**：浏览器登录后把带 `?access_token=xxx` 的网址或 token 粘进来（token 会过期，需定期换）
- **浏览器登录**：需要桌面 Chromium，安卓 APK 用不了
- **从本机导入**：读桌面客户端登录态

## 安装

```
magpie plugin add https://github.com/kkix535/magpie-yuankongai-code
```

## 许可

MIT
