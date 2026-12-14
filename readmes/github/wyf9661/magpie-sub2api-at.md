# magpie-sub2api-at

把 Sub2API 站点接成 Magpie 的模型 provider：**账号级登录**（访问令牌 AT 或邮箱密码），
读取钱包余额和账号下的全部 API Key，按 Key 的分组合并模型，并保留每日签到钩子。

## 功能

- **账号级登录**：站点 + `accessToken`（+ 可选 `refreshToken`），也兼容上游的邮箱 + 密码登录。
- **余额**：`GET /api/v1/auth/me`，按钱包余额而不是单个 Key。
- **多 Key**：`GET /api/v1/keys` 读取账号下所有 Key；每个 Key 的模型分别读取后合并；
  跨分组同名模型带 `@sub2api:g<组>` 后缀，避免路由到错误的分组。
- **模型**：`/v1/models`；按模型名和分组选择协议（Anthropic Messages / OpenAI Responses /
  Chat Completions / Gemini）。
- **旧账号**：只有 API key + `baseURL` 的账号仍可用于推理（site 回退 `baseURL`）。
- **每日签到**：Pro 站点走 `/api/v1/redeem/checkin`，普通分支走 `/api/v1/user/checkin`。

## 登录

```sh
magpie plugin login sub2api 1   # 邮箱 + 密码（上游方式）
magpie plugin login sub2api 2   # 访问令牌 AT + refresh token（本项目新增）
```

方法 2 的提示：站点根地址 → `accessToken` → `refreshToken`（可选）→ 协议。
令牌可在站点登录后从浏览器 Local Storage 复制；`accessToken` 过期时插件用
`refreshToken` 续期（刷新会轮换 refresh token，插件会写回）。

## 安装

```sh
magpie plugin add github:wyf9661/magpie-sub2api-at
# 或本地目录
magpie plugin add ./plugins-local/sub2api-account
```

provider id 仍是 `sub2api`，模型名 `sub2api/<model>`。

## 与上游的关系

本项目基于 [gufeng0/sub2api-magpie-plugin](https://github.com/gufeng0/sub2api-magpie-plugin)
（MIT，基准提交 `c16b0d7`）。只改了登录入口和旧账号的站点回退；Key 同步、分组路由、
模型合并、余额和签到逻辑未改。详见 [ATTRIBUTION.md](./ATTRIBUTION.md)。

## 许可

MIT。上游版权声明保留在 `LICENSE` 和 `ATTRIBUTION.md`。
