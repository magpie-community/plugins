# magpie-share

共享你的 magpie 给任何人使用 —— 无需公网 IP，无需 VPN，无需 frp。

## 工作原理

```
你的 magpie (家里)                云服务器                    用户
┌──────────────┐            ┌──────────────┐            ┌──────┐
│  magpie      │◄─ WS ────►│   relay      │◄─ HTTP ───►│ 用户  │
│ 127.0.0.1    │            │ :8443 (WS)   │            │      │
│  :3425       │            │ :9001 (HTTP) │            └──────┘
└──────────────┘            └──────────────┘
```

1. 你在家里装 magpie-share 插件，用手机号 + 短信验证码登录（没注册过会自动注册）
2. 插件通过 WebSocket 连接到云服务器的 relay
3. 别人访问云服务器上的 magpie（或其他消费者），请求通过 relay 转发到你家里的 magpie
4. 你家里的 magpie 调用 DeepSeek 等 API，结果原路返回

**不需要公网 IP，不需要 frp/ngrok 内网穿透，不需要 EasyTier/VPN 组网。**

## 安装

### 1. 部署 relay（云服务器，一台即可）

```bash
# 上传 relay.js 到服务器
scp relay.js root@你的服务器IP:/opt/magpie-relay/

# 创建 systemd 服务
cat > /etc/systemd/system/magpie-relay.service << 'EOF'
[Unit]
Description=Magpie Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/magpie-relay
ExecStart=/usr/local/bin/node relay.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now magpie-relay

# 开放防火墙端口
firewall-cmd --add-port=8443/tcp --permanent  # WebSocket
firewall-cmd --add-port=8444/tcp --permanent  # 注册/登录 API
firewall-cmd --reload
```

服务器需要 Node.js 18+ 和 `ws` 包：
```bash
npm install ws
```

### 2. 安装插件（你的电脑）

在 magpie 中打开「发现 → 非官方插件 → GitHub」，搜索 `magpie-share`，点击安装。

或通过 CLI：
```bash
magpie plugin add https://github.com/RunCodes/magpie-share
# 插件默认已内置 relay 地址；需要指定其他服务器时再加：
# magpie plugin add https://github.com/RunCodes/magpie-share \
#   --option relay=ws://你的服务器IP:8443
```

### 3. 登录

打开 magpie → 插件 → magpie-share → 点击 **登录 / 注册**

- 输入手机号，点击「获取验证码」，输入短信验证码后点「登录 / 注册」
- 平台里没有这个手机号的账号会自动注册再登录，已有账号直接登录
- 之后重启：自动用 token 连接，无需再次输入验证码

### 4. 配置消费者（云服务器上的 magpie）

云服务器上的 magpie 添加 remote-magpie provider，指向 relay：

```json
{
  "providers": [
    {
      "id": "该用户的手机号或账号",
      "name": "Remote magpie",
      "icon": "magpie",
      "preset": "remote-magpie",
      "chat": "http://127.0.0.1:9001/v1",
      "responses": "http://127.0.0.1:9001/v1",
      "anthropic": "http://127.0.0.1:9001",
      "decide": "http://127.0.0.1:9001/v1"
    }
  ]
}
```

端口号是 relay 分配给你的，登录成功后会显示。

## 端口说明

| 端口 | 用途 | 对外 |
|------|------|------|
| 8443 | WebSocket（插件连接） | 是 |
| 8444 | 登录、授权模型、退出登录 API | 是 |
| 9001+ | HTTP 代理（每个用户一个） | 否，仅 127.0.0.1 |

## relay API

账号是 11 位大陆手机号，登录/注册都要短信验证码。

```bash
# 发送验证码
curl -X POST http://服务器:8444/api/sms/send-code \
  -H "content-type: application/json" \
  -d '{"phone":"13800138000"}'
# 返回 {"ok":true,"challengeId":123,"expiresAtMs":...,"resendAvailableAtMs":...}

# 登录 / 注册：账号不存在会自动注册（每次登录会轮换 token）
curl -X POST http://服务器:8444/api/login \
  -H "content-type: application/json" \
  -d '{"phone":"13800138000","code":"123456","challengeId":123}'
```

返回 `{"ok":true,"token":"xxx","port":9001,"registered":false}`，`registered` 为 true 表示这次是新注册的账号。

```bash
# 上报当前已授权的模型（插件在认证成功、切换供应商/模型，以及每 15 秒检查到模型变化时都会自动调用，整份覆盖）
curl -X POST http://服务器:8444/api/authorizations \
  -H "content-type: application/json" \
  -d '{"token":"xxx","models":[{"provider":"anthropic","model":"anthropic/claude-opus-5-6","name":"Claude Opus 5.6"}]}'

# 退出登录：平台会把该用户的 magpie 渠道启用开关自动关闭并标记离线
curl -X POST http://服务器:8444/api/logout \
  -H "content-type: application/json" \
  -d '{"token":"xxx"}'
```

插件每 15 秒发一次心跳 ping，中继在认证成功和每次心跳时会把在线时间上报给平台，平台按 45 秒内是否有心跳判断连接状态。插件也会每 15 秒检查一次本机模型列表，发现新增供应商/模型会自动重新上报授权模型。登录运行期间插件会自动阻止系统进入自动睡眠（仍允许息屏），退出登录或插件停止时释放；电脑手动睡眠、合盖策略等仍由系统电源设置决定。退出登录会通知中继把渠道的“启用”自动关掉；之后用户重新登录并连上中继时，只有因为是“退出登录”被关掉的渠道才会自动恢复启用，超管手动关闭的不会被自动打开。

## 自建 relay

relay 代码在 `relay.js`，配置通过环境变量：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| RELAY_WS_PORT | 8443 | WebSocket 端口 |
| RELAY_API_PORT | 8444 | 登录、授权模型、退出登录 API 端口 |
| RELAY_USERS_FILE | users.json | 用户数据文件 |
| MAGPIE_PLATFORM_URL | http://127.0.0.1:3000 | 平台服务地址（账号同步、授权模型、在线心跳等内部接口） |
| MAGPIE_SHARE_INTERNAL_SECRET | config.json 的 internalSecret | 与平台共享的内部接口密钥 |

手机号账号保存在平台数据库表 `magpie_share_accounts`（字段：手机号、端口、token、创建/最近登录时间），由中继通过平台内部接口增删改查；老的用户名/密码账号仍保存在 `users.json`。

## 常见问题

**Q: 为什么要 relay，为什么不直接 P2P？**
A: 你家里的电脑大概率没有公网 IP，NAT 打洞不稳定。通过云服务器中转是最可靠的方案，延迟也就多几十毫秒。

**Q: relay 服务器配置要求？**
A: 最低 1C1G。relay 只转发流量不处理数据，带宽消耗等于实际 API 调用量。

**Q: 安全性？**
A: 手机号账号使用 token 认证，每次登录会轮换 token；老的用户名/密码账号保存在 `users.json`，密码使用 scrypt 哈希存储。生产环境建议用 HTTPS + Nginx 反代。

**Q: 网络断了或中继重启后，需要手动重启插件吗？**
A: 不用。插件每 15 秒给中继发一次心跳 ping，中继回 pong；超过 45 秒没收到任何回应就判定连接失效，自动重连。中继那侧也每 30 秒检查一次，连续无响应的僵尸连接会被直接断开。

**Q: 电脑自动息屏或睡眠会掉线吗？**
A: 只息屏不影响。插件在登录运行期间会自动阻止系统进入自动睡眠（仍允许息屏），退出登录或插件停止时释放；手动睡眠、笔记本合盖策略或断网仍可能导致暂时离线，恢复后插件会自动重连。

**Q: 一个 relay 能服务多少用户？**
A: 理论上数千。每个用户一个端口，每个请求一个 WebSocket 消息。