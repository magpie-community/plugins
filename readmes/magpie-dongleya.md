# magpie-dongleya

magpie / OpenCode 供应商插件：把「懂了鸭」（dongleya.qq.com）的 AI 模型反代进 magpie。

## 它做什么

- **供应商 `dongleya`**：agent 用 `dongleya/<模型>` 发 chat completions，插件改写成懂了鸭的 `/api/v3/chat`（OpenAI 风格请求体），再把上游 SSE 事件流（`text-delta` / `reasoning-delta` / `finish`）转换回 OpenAI 格式。
- **登录态**：自动扫描本机 Chrome / Edge / Brave 的 Local Storage（leveldb），抠出 `eureka_token` JWT；也支持粘贴 token、浏览器登录后自动读取。
- **模型选择**：实时读取 `/api/models`，列出 11 个模型：`auto`、`deepseek-v4.1-flash-1017`、`deepseek-v4-pro-0813`、`hy4-flash`、`hy4`、`minimax-m4`、`minimax-m3.1-flash`、`minimax-m3`、`kimi-k3.1-pro`、`glm-5.4`、`glm-5.3-flashx`。在模型选择器里直接选。
- **额度**：读 `/api/credits`，卡片显示积分余额（含累计用）、赠送总额、下载额度、水印额度、蛋。
- **签到**：两层
  - `auth.checkin` 钩子：magpie 每个北京日自动为每个已登录账号签一次（可签到时）；
  - 插件内自动签到：每次加载账号作用域时后台检查，北京日一天一次，状态落在 magpie 配置目录的 `plugin-dongleya-checkin.json`；
  - 卡片按钮「立即签到」随时手动补签。

## 登录方式

1. **本机浏览器登录态（推荐）**：先在浏览器打开并登录 `https://dongleya.qq.com`，把插件装好后直接登录 `dongleya`，插件自动扫描。
2. **粘贴 token**：DevTools → Application → Local Storage → `dongleya.qq.com` → `eureka_token`，复制整段 `eyJ...` 粘贴。
3. **新开一个干净的浏览器窗口登录**：插件用 `--user-data-dir=<临时 profile>` 启动 Chrome / Edge，**不带你任何已有登录态**，打开 `https://dongleya.qq.com/create`。在那个窗口里用手机号验证码或微信扫码登录；登录成功后插件轮询该 profile 的 Local Storage 读到 `eureka_token`，校验 `/api/auth/me` 通过后自动关闭窗口并删除临时 profile。

> 干净 profile 的 Local Storage 写入落盘约 4–6 秒，插件每 3 秒轮询一次。实测：写入 215 字符 JWT 后 6 秒被扫到并通过校验。

token 有效期约 7 天；过期后重新登录一次即可。

## 安装

> magpie 的插件宿主在**中文路径**下编译插件会失败（`BuildMessage: Unexpected }`）。请把插件放到纯 ASCII 路径再安装。`install.ps1` 会代做这一步。

```powershell
# 默认复制到 D:\magpie-plugins\magpie-dongleya 并安装
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1

# 指定目录
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Dest D:\magpie-plugins\magpie-dongleya

# 或手动：复制到 ASCII 路径后再 add
magpie plugin add D:\magpie-plugins\magpie-dongleya
magpie plugin login dongleya
```

## 验证

```sh
magpie plugin --json     # providers[0].models 应有 11 个，id 为 dongleya
magpie quota             # 积分余额 / 赠送总额 / 下载额度 / 水印额度 / 蛋 + 立即签到
magpie provider test dongleya   # ✓ chat ... ms · hy4-flash
```

实测（2026-12-09）：`provider test` 返回 `✓ chat 3632 ms · hy4-flash`，额度卡片 `积分余额（累计用 9.91）190.09 积分 left ... 蛋 3 枚 left ▸ 立即签到`。

## 接口（实测）

| 用途 | 接口 |
| --- | --- |
| 登录校验 | `GET /api/auth/me` |
| 模型列表 | `GET /api/models`（公开） |
| 额度 | `GET /api/credits` |
| 签到 | `POST /api/credits/checkin` |
| 推理 | `POST /api/v3/chat`（OpenAI 风格 body，SSE 响应） |

上游校验请求的 `origin` / `referer` / `user-agent`（缺了返回 403 `Invalid client`），插件所有请求都带同源头。

## 已知问题与修复

**并发测试部分模型红叉（409 GENERATION_IN_PROGRESS）**

早期版本每次请求复用同一个上游 `sessionId`，上游对「同一会话同一时刻只能有一个生成」有限制，并发测试多个模型时除第一个外全部 409：

```
409 懂了鸭: GENERATION_IN_PROGRESS (HTTP 409, 30032, ...)
```

修复：每次请求开独立上游会话（magpie 每轮自带完整 messages，不需要上游线程记忆），并对 409 做最多 3 次短退避重试。修复后 11 个模型并发全部 200：

```
200 auto | 200 deepseek-v4.1-flash-1017 | 200 deepseek-v4-pro-0813 | 200 hy4-flash | 200 hy4
200 minimax-m4 | 200 minimax-m3.1-flash | 200 minimax-m3 | 200 kimi-k3.1-pro | 200 glm-5.4 | 200 glm-5.3-flashx
```

并发时上游仍有整体吞吐限制（单模型 5–10 秒，11 个同时跑会排队到 20–30 秒），慢模型在短超时的测试里可能显示超时；逐个测均通过。

## 许可

MIT