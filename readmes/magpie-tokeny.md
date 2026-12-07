# magpie-tokeny

把本机 **Tokeny**（Tokeny Agent 桌面端）的「内置模型」网关，反代成 magpie 的一个供应商。
登录态直接复用本机 Tokeny 的登录（DPAPI 解密），请求走 Tokeny 的 **DPoP + PKCE** 授权链，令牌 5 分钟一换、自动续期。

## 提供的模型

- `deepseek-flash`（DeepSeek-V4.1-Flash）
- `deepseek-v4-pro`（DeepSeek-V4-Pro）
- `MiniMax-M3`
- `MiniMax-M3.1-Flash`
- `glm-5-3-flash`
- `glm-5.3`
- `kimi-k3`
- `kimi-k3.1-pro`

在 agent 里用 `tokeny/<model>` 访问，例如 `tokeny/deepseek-flash`。

## 原理

1. 读取 `%APPDATA%\tokeny\Local State` 的 `os_crypt.encrypted_key`，用 Windows DPAPI 解出 AES-256 密钥；
2. 解密 `%APPDATA%\tokeny\platform-authorization.enc` → 设备 EC 私钥（P-256）、userId、origin；
3. 从 `%APPDATA%\tokeny\data\tokeny.db` 的 `settings.auth:accessToken` 读取账户 JWT（同样 `enc:v1:` 解密）；
4. 用 DPoP(ES256) 证明调用 `POST /api/v1/model-authorizations/session`（PKCE, client_id=`tokeny-desktop`）拿 code，再 `POST /oauth/token` 换出 `token_type=DPoP` 的推理令牌；
5. 转发到 `https://api.tokeny-ai.com/api/v1/gateway/openai/chat/completions`，`Authorization: DPoP <token>` + `DPoP:` 证明（`ath`=令牌哈希，处理 `use_dpop_nonce`）；
6. 令牌过期前用 refresh_token 静默续期；失败则回退到第 3~4 步重新 PKCE。

### 登录态来源（自动，双通道）
- **首选：桌面端 Tokeny**（第 3 步的 DB 令牌）——最稳。
- **兜底：浏览器登录**——Tokeny 网页登录**不用 cookie**（cookie 只有 `acw_tc`/主题/语言），登录令牌存在浏览器 **localStorage** 的 `accessToken` 里。插件会扫描 Chrome / Edge / Brave 的 `Local Storage` / `Session Storage`（LevelDB，明文）抠出 JWT，用 `GET /api/v1/users/me` 验证有效后当账户令牌用。
- 桌面端没装/没登录时，若浏览器登录过 `tokeny-ai.com` 也能用；此时 DPoP 用**临时 P-256 密钥**（PKCE 会把新授权绑定到该密钥，已实测服务端接受）。

## 安装 / 使用

```bash
magpie plugin add "D:\项目\反代\magpie-tokeny"
printf 'local\n' | magpie plugin login tokeny     # 任意输入（如 local）即可
magpie provider test tokeny                        # 应输出 ✓ chat ... · <model>
```

图形界面：插件 → 添加插件 → 填本目录路径 → 在该供应商行点登录 → 随便输入 `local` 回车。

## 依赖与注意

- 运行在 magpie 的 Bun 宿主；只用 `node:*` 与 `bun:sqlite`。
- **需要本机已安装并登录 Tokeny**；首次取令牌需要 Tokeny 处于登录状态（之后靠 refresh_token 续期）。
- DPAPI 解密通过 `powershell.exe` 调用，Windows 专用。
- 仅本机使用：私钥/令牌只在本进程内存里流转，不落盘。
