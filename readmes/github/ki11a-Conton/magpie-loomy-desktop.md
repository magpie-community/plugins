# Loomy Agent 插件 · 免费模型版

magpie / OpenCode 供应商插件，provider id `loomy-desktop`，版本 **0.7.7**。

## 安装

```powershell
magpie plugin add git+ssh://git@github.com/providers-aaaa/magpie-loomy-desktop-free
```

私有仓库安装需要对应 GitHub 仓库权限；也可将解压目录交给 `magpie plugin add`。

## 登录

- **短信验证码（推荐）**：手机号 → 6 位验证码；模型、积分查询、自动/手动签到与一键收菜共用账号令牌，无需网页 Cookie。
- **网页登录（自动捕捉 Cookie）**：打开系统默认浏览器完成 Loomy 网页登录（短信/微信 + 滑块），插件自动捕获回调并换取 `loomy_web_session`；有 Cookie 时两种鉴权都可用。
- **登录令牌**：网页授权后粘贴桌面端回调链接。
- **网页 Cookie**：粘贴 `loomy_web_session` 值或 Cookie 头。

短信模型会话固定有效期，缺少网页 Cookie 时无法自动续期。
每日签到奖励当前实测2000积分，按北京时间00:00重置并需领取；卡片区分每日剩余、永久及总积分。
自动签到与手动签到、一键收菜共用一条鉴权流程：账号令牌 `Authorization: Bearer` 或网页会话 `loomy_web_session` 任一即可，纯短信/令牌账号无需 Cookie。
遇到服务端强制的极验 Geetest V4 滑块（409 `FREE_REWARD_VERIFICATION_REQUIRED`）时，插件自动调用本地 Python + vendored PyPasser 求解（纯 HTTP，约 1–3 秒）并完成签到；无需人工拖滑块。需要本机 Python 3 与 `httpx cryptography numpy pillow`，缺失时自动退回打开人工验证页。

## 模型与能力

- 登录后读取官方模型目录，失败使用静态目录；本地目录查询不联网。
- 支持文本流、工具调用、图片与视频路由；实际权限以服务端为准。
- **免费 purpose 已下线**：`loomy-free` / `loomy-free-qwen` 默认明确报错；`LOOMY_DESKTOP_FREE_LEGACY_FALLBACK=1` 可启用低质量的 legacy 短补全回退。
- 账号卡片支持导出账号、签到、奖励任务和可选设备身份轮换；导出文件包含凭据。
- `LOOMY_DESKTOP_MODEL_TRANSPORT=auto|node|bun` 选择传输；默认优先匹配桌面端 Node 24 / undici 7.21。
- `LOOMY_SPOOF=1` 启用设备身份选项；`LOOMY_DESKTOP_AUTO_FARM=1` 启用签到后的奖励任务。

## 限制与验证

请求体上限、429 策略、各项能力实测及环境变量见 [协议说明](docs/PROTOCOL.md)。
长请求响应头立即转发，活跃请求不会被 sidecar 空闲退出误杀；不能保证上游首字生成时间。
完整测试、插件契约、加载与隐私检查是发布硬闸门；具体结果见 [更新记录](CHANGELOG.md)。

非官方项目，MIT 许可；与讯飞或 Loomy 官方无关。
