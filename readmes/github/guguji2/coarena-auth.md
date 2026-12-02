# coarena-auth

> Coarena 接入 magpie / OpenCode —— 完成 Coarena 登录、自动签发 API Key，模型清单动态获取，每日额度显示。


---

## 能干嘛

- **模型清单动态获取**
- **两种登录**：浏览器一键登录（自动签发 key）或粘贴 `coa_` key
- **按模型能力声明**：context / max output / 视觉 / 推理档位都取自上游的 `capabilities`，host 能正确显示


## 安装

```powershell
# 从 npm
magpie plugin add coarena-auth

# 直接从 GitHub（仓库根就是包根）
magpie plugin add github:<owner>/magpie-coarena-auth

# 本地目录
magpie plugin add D:\path\to\magpie-coarena-auth
```

也可以在 magpie 的 **Plugins** 页里搜索安装，然后点卡片登录。

OpenCode 用户：包同时导出 OpenCode 1.x 的插件函数，入口是 `opencode.mjs`。

## 登录

```powershell
magpie plugin login coarena
```

卡片上给出两个方法。

### 方法一：浏览器登录（自动拿 key，推荐）

1. 插件启动一个**专用浏览器窗口**（Chrome 或 Edge，独立 profile + CDP 调试端口）
2. 窗口里就是 Coarena 登录页（Auth.js → Google），你点一下 Google 授权
3. 插件轮询到登录态后，**在 coarena.ai 页面内**同源调用 `POST /api/me/keys`
4. 签出来的 `coa_` key 直接写进 magpie —— 不用复制、不用粘贴

细节：

- 签发的 key 默认叫 `coarena-magpie`；签发前会先吊销同名的旧 key，避免撞上「10 个活跃 key」上限
- 有效期默认 **90 天**（上游只接受 `30` / `90` / `365`）
- 登录态记在 `%USERPROFILE%\.cache\magpie\coarena-profile`，**第二次点登录时窗口一开就是登录状态**，
  几秒就能签完，不用再登
- 窗口留着不关没关系，关掉也不影响已经签好的 key

### 方法二：粘贴 API Key（兜底）

`Coarena API Key（粘贴 coa_…）`：

1. 打开 <https://coarena.ai/account/api/keys>，用 Google 登录
2. **Create API key**（默认 scope 已含 `inference:read` + `inference:write`）
3. 复制 `coa_` 开头那串（只显示一次），粘回登录框



## English summary

Coarena plugin for Magpie and OpenCode: dynamic models, API key sign-in that runs in your
own browser, and daily quota visibility.

Models come from `GET /api/v1/models` after sign-in — nothing is pinned in the plugin.
Two sign-in methods: one launches a dedicated browser window (Chrome or Edge, separate profile,
CDP) and mints the `coa_` API key inside the coarena.ai page context so nothing is copied by hand;
the other pastes an existing key. The card reports today's quota the way the site does
(`9% left today`). Unofficial; not affiliated with Coasty Systems.

## License

MIT
