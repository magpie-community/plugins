# CoStrict for Magpie

> 让 Magpie 用上 CoStrict：扫码登录、多账号额度一览、额度按账号隔离、死 token 说清楚。
>
> 装上就能在 Magpie 里选 `costrict/*` 模型聊天；账号多了还有个本地面板看得清。

[![Magpie](https://img.shields.io/badge/Magpie-Plugin-3177d9)](https://github.com/yetone/magpie)
[![license](https://img.shields.io/badge/license-MIT-16845c)](./LICENSE)
[![version](https://img.shields.io/badge/version-0.1.2-a36207)](./package.json)

---

## 这插件解决什么

| 问题 | 本插件的做法 |
| --- | --- |
| 想在 Magpie 里用 CoStrict 的模型 | 标准 OpenAI 兼容供应商，`costrict/*` 直接出现在模型列表 |
| 登录太麻烦 | 浏览器扫码登录（与 CoStrict VSCode 扩展同一流程），也能直接读本机已登录凭据 |
| 多个账号，额度看不明白 | 本地面板列出每个账号的剩余额度、到期明细、健康状态 |
| **多账号额度显示串号** | 额度缓存按 `base + token` 分键，每个账号各算各的 |
| **同一个人登录两次被算成两份额度** | 从 JWT 解析 `sub`/`name`，交给 Magpie 按 `uid + accountId` 归并 |
| 账号失效了只显示"读取失败" | 死 token 会明确提示「登录已失效，请重新登录」 |
| 凭证散落在仓库/日志里 | AES-256-GCM 加密保存，密钥与密文都在插件目录之外 |

> [!IMPORTANT]
> 本插件需要你**自己的 CoStrict 部署地址**。它不内置任何厂商或内部域名：
> 通过环境变量 `COSTRICT_BASE_URL`，或先用本机 `~/.costrict/share/auth.json` 登录一次。

---

## 三步装好

### 第 1 步：在 Magpie 里安装

打开 Magpie → 顶部 **「插件」** → **「发现」** → 最底部输入框填入仓库地址：

```
https://github.com/chenjifa666/magpie-costrict-auth
```

点 **「安装」**，几秒完成。

### 第 2 步：登录

供应商 → **CoStrict** → 登录，选一种：

- **CoStrict (browser sign-in)**：跳浏览器扫码/登录，授权后自动回填
- **CoStrict desktop sign-in (local)**：直接读本机 `~/.costrict/share/auth.json`

> [!IMPORTANT]
> **第一次登录会先问你「CoStrict 服务器地址」**，填一次就记住了（存在
> `~/.magpie-costrict-auth/config.json`）。填错了可以用
> **「CoStrict（修改服务器地址）」** 重新填。

### 第 3 步：用起来

Magpie → 模型 → 选 `costrict/Auto` 或其它模型即可。

如果你要管多个账号：设 `COSTRICT_PANEL=1` 重启 magpie 后，
供应商 → CoStrict → **「打开账号池面板（多账号额度）」**，浏览器打开 `http://127.0.0.1:17741/`。

---

## 服务器地址怎么给

插件不内置任何厂商或内部地址。按下面的顺序自动找，前一个有了就不看后面：

| 顺序 | 来源 | 怎么设置 |
|---|---|---|
| 1 | 环境变量 `COSTRICT_BASE_URL` | 设置后重启 magpie |
| 2 | 本插件配置 `~/.magpie-costrict-auth/config.json` | 登录时填一次，自动写入 |
| 3 | 本机 CoStrict 客户端 `~/.costrict/share/auth.json` | 装过 VSCode 扩展/CLI 并登录过即可 |
| 4 | magpie 里已登录的 costrict 账号 | 之前登录过就自动带上 |

都找不到时，登录会直接告诉你「还没有 CoStrict 服务器地址」，**不会再报 `Invalid URL`**。

手动写配置也可以：

```json
{ "base_url": "https://your-costrict-host" }
```

---

## 账号池面板（可选，默认关闭）

> 面板是给"管一堆账号的人"用的，普通用户不需要。**默认不启动服务、也不显示入口**。
> 需要时设环境变量 `COSTRICT_PANEL=1` 并重启 magpie，登录菜单里才会出现「打开账号池面板」。

面板只监听本机回环地址，端口被占用会自动顺延。

能做的事：

- **扫码添加账号**：让对方在你机器上扫一次码即入池（拿到属于你自己的 refresh token）
- **从 magpie 导入**：把 Magpie 里已登录的 `costrict*` 账号收编进面板（只读）
- **导入本机 auth.json**：读 CoStrict CLI / 扩展的本机登录
- **单账号刷新**：额度作废后重新拉取
- **备注 / 设为主账号 / 移除**：给账号标"这是谁的"、置顶常用号

### 面板的四道安全闸

这是本机回环上的 HTTP 服务，能删账号、能改备注，所以挡住两类攻击：

| 攻击 | 防护 |
| --- | --- |
| **CSRF**（别的网页替你发请求） | 要求 `Origin` 缺失或为 `null`；任何真实站点一律 403 |
| **DNS 重绑定**（域名解析到 127.0.0.1 后读数据） | 校验 `Host` 头必须等于本机地址，否则 403 |
| 表单/纯文本简单请求 | 写操作必须 `Content-Type: application/json` |
| 页面被第三方脚本驱动 | 每次启动生成随机能力令牌，页面用 `X-Panel-Token` 回传 |

另外：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、
`Content-Security-Policy: default-src 'none'`、请求体上限 256 KB。

---

## 凭证怎么存的

```
~/.magpie-costrict-auth/          ← 插件目录之外，不进仓库
  master.key                      32 字节随机密钥，0600
  pool.enc.json                   AES-256-GCM 密文 {version, iv, tag, data}
  transfer.log                    操作流水
```

- **加密**：AES-256-GCM，每次写入随机 IV，认证标签校验完整性
- **原子写**：临时文件 + rename，断电不会留下半个文件
- **损坏保护**：解密失败**不返回空池**，而是抛错并把可疑文件改名为
  `pool.enc.json.corrupt-<时间戳>`——绝不会让下一次保存把真实数据覆盖掉
- **旧数据迁移**：首次运行发现明文 `pool.json` 会自动加密迁移，并把明文改名归档

> [!NOTE]
> 这不是硬件密钥链。同一个系统用户能同时读到 `master.key` 和密文，
> 我们只保证「凭证不会散落在仓库、日志、界面里」，不做更强的承诺。

---

## 配置

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `COSTRICT_BASE_URL` | 无（必填其之一） | CoStrict 部署地址 |
| `COSTRICT_AUTH_FILE` | `~/.costrict/share/auth.json` | 本机凭据路径 |
| `MAGPIE_COSTRICT_HOME` | `~/.magpie-costrict-auth` | 加密账号池目录 |
| `MAGPIE_COSTRICT_HOME` | `~/.magpie-costrict-auth` | 配置与加密账号池所在目录 |
| `COSTRICT_PANEL` | 未设置（关闭） | 设为 `1` 才启用账号池面板 |
| `COSTRICT_POOL_PANEL_PORT` | `17741` | 面板起始端口 |
| `MAGPIE_PLUGIN_AUTH_FILE` | `~/.config/magpie/plugin-auth.json` | Magpie 登录存储（只读） |

---

## 常见问题

**Q：装完没看到 `costrict` 模型？**
重启一次 Magpie；确认已登录，且 `COSTRICT_BASE_URL`（或本机 auth.json）能给出地址。

**Q：面板打不开？**
端口 17741 起可能被占用，插件会自动顺延；看 Magpie 登录项里给出的实际地址。

**Q：面板里的账号和 Magpie 里的是同一份吗？**
从 Magpie 导入的账号**不复制 refresh token**——两边各自刷新同一个 token 会互相踢下线。
这类账号过期后，面板会回读 Magpie 的最新 token；想要独立长期可用，用「扫码添加账号」。

**Q：额度显示 0 / 显示"登录已失效"？**
前者是服务端确实没给额度；后者是 token 已失效，重新登录即可。

**Q：会不会动我 Magpie 里原来的账号？**
不会。插件只读 Magpie 的登录存储，不改它。

---

## 开发

```sh
npm test        # node --test test/*.test.mjs（17 个用例）
npm run check   # 语法检查
```

覆盖：加密往返、明文迁移、密文篡改检测、损坏隔离、面板四道闸、安全响应头。

提交前会自动扫描暂存区，拦住疑似凭据（SSH 私钥、GitHub token、Google refresh token、
JWT 等）。误报时用 `SKIP_SECRET_CHECK=1 git commit ...` 跳过。启用方式：

```sh
git config core.hooksPath .githooks
```

### 目录

| 文件 | 职责 |
| --- | --- |
| `index.mjs` | 插件装配：config / auth / provider 钩子 |
| `api.mjs` | CoStrict API 客户端（端点契约的唯一真相源） |
| `pool.mjs` | 加密账号池（AES-256-GCM） |
| `panel.mjs` | 本地面板 HTTP 服务 + 鉴权 |
| `panel.html` | 面板界面（单文件，无依赖） |

---

## 不含的功能

本插件**不做账号之间的额度划转/归集**。这类操作在服务条款上风险较高，
且一旦被滥用，厂商往往会收紧或封禁该能力，波及正常用户。

---

## 许可

MIT。使用前请确认你的 CoStrict 部署条款允许第三方客户端接入。
