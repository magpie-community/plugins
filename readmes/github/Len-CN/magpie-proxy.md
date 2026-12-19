# Magpie 供应商代理

只为选定的 Magpie 模型供应商启用代理，不改变系统代理设置。导入 Clash/Mihomo 订阅后，可测试节点延迟并切换出口。需另行安装 Mihomo。

## 安装（Windows）

你需要 **Magpie、Mihomo 和一条 Clash/Mihomo 订阅链接**。插件已在 Windows 上的 Magpie 0.1.5057 和 Mihomo 1.19.34 验证。

1. 解压插件发布包，或在仓库页面选择 **Code → Download ZIP**，将插件放到一个固定目录。
2. 从 [Mihomo 官方发布页](https://github.com/MetaCubeX/mihomo/releases) 下载适合电脑的 Windows 版本，解压并将程序命名为 `mihomo.exe`。
3. 打开 Magpie 的 **插件 → 添加插件**，选择解压后含 `package.json` 的目录。
4. 在 **设置 → 插件 → 供应商代理** 填写 Mihomo 路径。如需通过本机 HTTP 代理下载订阅，再填写「订阅下载代理」，例如 `http://127.0.0.1:7890`。代理只用于下载订阅，不会用于模型流量。也可以先从代理客户端导出 YAML 文件，在插件页选择文件导入。

## 开始使用

1. 在 Magpie 侧栏打开 **供应商代理**，粘贴 HTTPS 订阅链接并点击 **导入订阅**；或选择本地 Clash/Mihomo YAML 文件后点击 **导入文件**。
2. 展开 **出口节点**。点击节点名称切换出口；点击同行的 **测延迟** 只测试该节点，不切换出口。**测全部** 最多同时测试四个，点击 **停止** 后不再开始新测试。结果显示在节点旁，只在当前页面保留。延迟是通过节点访问 `https://www.gstatic.com/generate_204` 的 HTTP 耗时；「不可达」只说明这次探测未成功。
3. 供应商开关默认关闭。打开后，该供应商使用所选出口；再关闭则设为直连。未操作的供应商保留原设置。

首页的总开关控制进入本插件的连接。关闭后，Mihomo 保持运行，新连接从本机直连；重新开启会恢复所选节点。开关状态随节点配置保存，重启后继续生效。「刷新状态」可重新读取内核状态和供应商配置。

每次启动 Magpie 后，先打开一次插件页来启动 Mihomo。插件不运行时，已开启代理的供应商**不会自动改走直连**。切换节点只影响新连接。

本插件声明为网关中间件，不提供模型或账号。Magpie 0.1.5568 中，插件列表按中间件分类；安装详情还会为提供本地页面服务的 Bun `main` 入口附加「供应商」标签。为保持桌面和 `magpie web` 的节点管理可用，保留该入口。配置面板使用 Magpie 的原生页面桥和样式；节点管理由插件提供，取色和字体跟随宿主。

## 遇到问题

| 问题 | 处理方式 |
| --- | --- |
| 找不到 Mihomo | 检查插件选项里的完整路径，再重新打开插件页。 |
| 页面服务端口被占用 | 从 0.1.0 升级时先完全退出 Magpie，再用新版启动一次。若仍冲突，在插件选项的「页面服务端口」填写空闲端口（例如 `35481`）并重新加载；不用结束占用端口的其他程序。不要选 `35472` 或 `35473`，它们分别用于 Mihomo 代理与控制接口。 |
| 导入失败或超时 | 确认这台电脑能访问订阅地址。订阅必须最终返回含 `proxies` 节点列表的 Clash/Mihomo YAML；支持最多 5 次 HTTPS 重定向，不支持 Base64 节点列表或仅含 `proxy-providers` 的配置。网络需通过 FlClash 时，在插件 JSON 选项中设置 `subscriptionProxy` 为其本机 HTTP/Mixed 端口。 |
| 供应商不在列表里 | 从 Magpie 原生供应商设置里保存一次，再回来打开插件页。 |
| 已开启代理但不生效 | 检查该账号或 API Key 有没有独立设置代理；它们优先于供应商设置。 |

节点不会自动更新；需要刷新时重新导入订阅即可。请勿分享订阅链接，或分享 Magpie 配置目录里的 `provider-proxy` 文件夹：插件不保存链接，但该文件夹可能包含节点凭据。

默认用系统 DNS，不需要提供订阅站的 IP。直连下载按解析结果错开尝试最多 4 个地址，较慢的连接仍有机会在总时限内完成；收到 HTTPS 响应后取消其余尝试。每一跳都校验原域名的 TLS 证书。使用订阅下载代理时，域名交给代理解析。

可选：如果确实需要独立 DNS，可以在插件 JSON 选项中设置 `subscriptionDns` 为支持 DNS JSON A 记录查询的 HTTPS 解析服务 URL。解析服务只收到域名和记录类型，不会收到订阅路径或凭据。

若 DNS 返回的地址不可达，可在 `subscriptionHosts` 里为具体订阅域名指定最多 4 个已验证的 IPv4 地址，例如 `{"subscriptionHosts":{"subscription.example.com":["192.0.2.10","192.0.2.11"]}}`。该域名会优先使用这些地址，仍按原域名验证证书。地址变更后需要更新或移除此配置。

## 停用或卸载

**先调整正在使用插件代理的供应商，再卸载插件。** 可以在插件里关闭相应供应商的开关以设为直连，也可以在 Magpie 原生设置中恢复原来的代理或继承全局代理。否则，供应商可能仍会尝试连接已停止的本地代理。

## 开发与许可

开发校验使用 Bun 1.4.x。`TEST_MIHOMO` 指向本机 Mihomo 可执行文件；测试只用本地测试节点，不读取日用 Magpie 配置。

```powershell
bun install --frozen-lockfile
bun run typecheck
$env:TEST_MIHOMO = 'C:/Tools/mihomo.exe'
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$env:TEMP/magpie-test-key.pem" -out "$env:TEMP/magpie-test-cert.pem" -subj '/CN=subscription.example.test' -addext 'subjectAltName=IP:127.0.0.1,DNS:subscription.example.test'
$env:TEST_TLS_KEY = "$env:TEMP/magpie-test-key.pem"
$env:TEST_TLS_CERT = "$env:TEMP/magpie-test-cert.pem"
$env:NODE_EXTRA_CA_CERTS = $env:TEST_TLS_CERT
bun test --timeout 25000 ./tests
```

插件源码采用 [MIT 许可证](LICENSE)。Mihomo 需单独下载，不随插件分发，遵循其自身许可证。
