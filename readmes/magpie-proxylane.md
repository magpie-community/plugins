<p align="center">
  <img src="docs/banner.svg" alt="ProxyLane for magpie：每个 AI 账号一个静态 IP" width="100%" />
</p>

<p align="center">
  <a href="https://youtu.be/3dix9-KkTjs"><img src="https://img.shields.io/badge/演示-30%20秒视频-ff0000" alt="演示" /></a>
  <a href="https://proxylane.dev/go/magpie"><img src="https://img.shields.io/badge/官网-proxylane.dev-111418" alt="官网" /></a>
  <a href="https://www.npmjs.com/package/magpie-proxylane"><img src="https://img.shields.io/npm/v/magpie-proxylane?color=00b3a1" alt="npm" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8a94a3" alt="license" /></a>
</p>

<p align="center"><b>中文</b> · <a href="README.en.md">English</a></p>

---

# ProxyLane for magpie

**每个 AI 账号一个静态 IP，不用离开 [magpie](https://usemagpie.ai)。**

从本机直连、或多个账号共用一个 IP 的 Claude、Codex、ChatGPT 账号最容易被风控。这个插件告诉你每个账号实际从哪个 IP 出去，给每个账号分配独立的干净静态 IP，IP 不够时直接在页面里购买。

<p align="center">
  <a href="https://youtu.be/3dix9-KkTjs"><img src="docs/demo-poster.png" alt="插件页面：账号、出口 IP 和为每个账号分配的静态 IP。点击观看 30 秒演示" width="100%" /></a>
</p>

## 安装

```sh
magpie plugin add magpie-proxylane
```

然后在 magpie 里打开 **插件 › ProxyLane 代理**。

## 功能

| | |
|---|---|
| 🔍 **检查** | 打开页面时检查每个账号的真实出口 IP 和国家，标出无代理和共用 IP 的账号。 |
| 🔗 **连接** | 在浏览器里登录一次 ProxyLane，不需要 API Key。 |
| 🎯 **分配** | 一键给每个需要的账号挑一个空闲静态 IP，复制后粘贴到 magpie 里该账号的代理。 |
| 🏷️ **标签** | 列出你的静态 IP、标签和使用者。分配给账号的 IP 会以账号命名，你自己起的标签保持不变。 |
| 🛒 **购买** | IP 不够？在页面里报价、确认，用 ProxyLane 余额支付。 |

已有其他来源的代理？在 **有其他来源的代理？** 里粘贴列表，插件会逐个检查，并按一账号一 IP 自动匹配。

## 隐私

- 账号邮箱、密钥和对话内容不会离开你的电脑。
- 出口 IP 通过每个代理访问 `proxylane.dev/tools/api/my-ip` 获得。
- 登录后，插件通过 ProxyLane 的 MCP 工具读取你的静态 IP、标签和订单。登录令牌保存在 magpie 的配置目录里，只有你本人可读。
- 页面服务运行在 `127.0.0.1:3519`（选项 `port`），只接受本机访问。

## 干净的静态 IP

整个周期内不变的家庭宽带 IP，一个账号一个：[proxylane.dev/go/magpie](https://proxylane.dev/go/magpie)。

## 开发

```sh
bun test
magpie plugin add ./
```

设置 `PROXYLANE_ORIGIN=http://127.0.0.1:8096` 可让插件连接本地的 ProxyLane。

MIT 许可证。
