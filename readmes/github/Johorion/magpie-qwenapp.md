# magpie-qwenapp

千问 Windows 客户端（聊天协议按 **5.2.7.307**，额度接口已按 **5.5.3.357** 自带前端 4.20.6 核对）的模型，在 magpie 里按 OpenAI Chat Completions 协议调用。登录有两条：手机短信（Beta），或导入 Windows 本机的登录态。跑起来以后既不起 `qianwen.exe`，也不加载官方 DLL、不读浏览器 DOM，magpie 的全局代理设置同样不动。

## 功能

- **手机短信登录（Beta）**：手机号 + 6 位验证码，纯 HTTP 完成，不需要二维码、浏览器或官方客户端；完整原生字段存在时才保存为原生账号。
- **一次导入，脱客户端运行**：本地解开 Chromium Cookie 与千问原生账号凭据，凭据只进入 magpie 的账号槽。
- **原生 API Key 风格**：标准 `messages`、`system`、`stream`、模型目录、非流式响应和真实 token usage。
- **两条协议分层**：原生 cowork WSG 与 Web Baxia/HMAC 独立实现，不混用签名或路由字段。
- **不注入客户端提示词**：插件不读取或添加官方 CMS persona、客户端身份句或工具提示词；调用方自己的 `system` / `user` / `assistant` 内容保留。
- **原生工具调用**：cowork 通道保留标准 `tools`、`tool_choice`、`tool_call_id` 与流式 `tool_calls` 分片，不做提示词模拟。
- **识图（图片输入）**：`content` 支持 `image_url` / `input_image` part，图片按官方格式转成 `ext.attachment` 投递（data URL 或 http(s) 均可），消息正文只保留文本。不支持的 part 类型显式报错，不静默丢弃。
- **真流式**：UTF-8 增量解码，处理 CRLF、多行 `data`、正文快照去重、提前取消与空闲超时；非流式复用同一状态机。
- **动态模型目录**：优先读取账号模型 panel，失败时使用受控回退，不用未知模型继承第一项元数据；上游返回的 `show:false` 隐藏模型也保留并标注“（隐藏）”。
- **真实额度**：读取千问积分/额度接口，显示 5 小时额度、7 天额度、各自重置时间和可用积分，不再写死“额度未知”。
- **安全默认**：固定 HTTPS origin/path allowlist、禁 userinfo 与非默认端口、`redirect: error`、有界错误/响应体、敏感头隔离、日志脱敏、按账号隔离的原子缓存。

## 环境与安装

- magpie ≥ `0.1.4342`（本机验收版本），Node.js ≥ `22.19.0`。
- 手机短信方式不需要官方客户端；Windows 导入方式才要求本机已有登录态，导入时为释放 Cookie 数据库锁需完全退出客户端，导入后不再需要客户端进程。

本地目录安装（已在主 magpie 0.1.4342 实测）：

```bash
magpie plugin add "D:\DeepSeek Harness\反代\qwenapp"
magpie plugin login qwenapp 1
```

通过 SSH 安装与追更：

```bash
magpie plugin add git+ssh://git@github.com/johorion/magpie-qwenapp.git
magpie plugin login qwenapp 1
magpie plugin update
```

访问者需要已配置的 GitHub SSH key；每位使用者导入自己的千问账号，不共享仓库维护者 johorion 的凭据或额度。

`dist/magpie-qwenapp-0.2.0-beta.2.tgz` 是标准 npm 打包交付物；当前 magpie CLI 对直接传入本地 `tgz` 的模块展开存在已知问题，不使用它做本机直装。

登录方式：

1. **手机号 + 短信验证码（Beta）**：`magpie plugin login qwenapp 1`。无需客户端、二维码或浏览器；依次输入手机号和 6 位验证码，输入 `0` 可重发。凭据完整后由 magpie 保存。**首次实网测试已完成 Web 短信登录，但原生字段签发返回不完整；第二次诊断由用户取消，因此此入口暂不保证所有账号能直接启用原生聊天。**
2. **导入千问 Windows 客户端（稳定）**：`magpie plugin login qwenapp 2`。自动解密本地账号并生成独立设备标识；不联网、不打印凭据，无需手填设备 JSON。
3. **粘贴 Cookie / 完整凭据（兼容）**：`magpie plugin login qwenapp 3`。纯 Cookie 需含 `tongyi_sso_ticket`、`tongyi_sso_ticket_hash`（`XSRF-TOKEN` 可选）；只有完整凭据才进入原生 cowork 模式。

## 调用

通过 magpie 的 OpenAI 兼容端点调用，模型名以 `qwenapp/` 为 provider 前缀：

```bash
curl.exe http://127.0.0.1:3425/v1/chat/completions \
  -H "Authorization: Bearer <MAGPIE_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwenapp/qwen4-max",
    "messages": [
      {"role": "system", "content": "你是一个简洁的 API 助手。"},
      {"role": "user", "content": "用一句话介绍量子计算。"}
    ],
    "stream": true
  }'
```

模型目录：

```bash
curl.exe http://127.0.0.1:3425/v1/models \
  -H "Authorization: Bearer <MAGPIE_API_KEY>"
```

## 请求头与官方依赖

- 保留官方桌面 UA、Origin、Referer、Cookie、`X-U-SIGN-WG`、`X-U-KPS-WG`、`X-U-VCODE` 或 Web 路径的 `x-device-id`、`x-chat-id`、`x-platform`、`x-csrf-token`、`clt-acs-*`、`eo-clt-*`。
- [official/dependencies.json](official/dependencies.json) 固定所逆向官方构建的 SHA-256；[official/wsg-record.json](official/wsg-record.json) 保存非个人 WSG 常量及原生对照向量。
- 官方安装目录没有被修改或删除。插件使用纯 JavaScript 签名，因此不重复打包数百 MB 的无用 DLL，也不扩大原生攻击面。

## 明确边界

- 原生 cowork 的 `tools` / `tool_calls` 已做真实验证并原样映射；Web 备用路径没有已核实的原生 tools 协议，会返回 `400 unsupported_tools`，不会把工具 schema 注入 system 或静默丢弃工具结果。
- 图片、音频和文件 content parts 不会被静默丢弃；未支持时返回明确的 `400`。
- 上游限流、风控验证或登录失效按真实错误返回，不伪造成功文本。`401` 只用于明确登录失效；模型错误不会误停用整个账号。
- 额度读取失败或登录失效时返回明确错误，不把占位值伪装成真实用量；正常时显示接口返回的百分比、重置时间与积分。

## 安全说明

- Cookie、ticket、kps、签名、token、手机号、短信验证码、CSRF、`smsToken/contextToken` 不写入日志、报告或插件缓存。
- register 派生 token 缓存按账号指纹隔离，使用原子替换与最小文件权限。
- **账号显示名**：优先显示脱敏手机号（如 `199****0001`），其次非手机号昵称，最后 `千问用户-<uid 后四位>`；完整手机号、Cookie、ticket、token 绝不进入 accountId、metadata、日志或错误正文。
- **账号隔离**：缓存文件、会话映射与 token 池一律以完整登录 Cookie 指纹为键。即使两个账号带有相同 uid，也不会共用缓存或会话；同一账号重复登录只多留一份独立缓存，不会串号。
- 已有旧的 Windows/API 导入账号若缺少 `accountId`，首次读取额度或模型目录时会自动从原生账号信息补全并写回，显示名同步为脱敏手机号或可读名称；宿主已设置的自定义名称保持不变。
- 不修改 `~/.config/magpie/settings.json`，不把 magpie 全局 `proxy` 指向临时代理。
- 本地测试使用合成凭据；真实验证脚本必须显式设置 `QIANWEN_LIVE=1`，默认不访问账号或网络。

## 开发与验证

以下完整测试命令和 `reference/`、`recon/` 证据只在完整源码工作区可用；运行时 tgz 不含测试与研究材料，但包含 `npm run check` 所需的检查器和隐私扫描脚本。

```bash
node --check index.mjs
npm run check
node --test tests/*.test.mjs
node scripts/privacy-scan.mjs
npm pack --dry-run
```

逆向证据、开源轮子、精确协议限制和最终验收记录见 [HANDOFF.md](HANDOFF.md) 与 `reference/`、`recon/`。仓库为 johorion 的公开仓库，安装与更新由使用者在本机通过 Git/SSH 执行。
