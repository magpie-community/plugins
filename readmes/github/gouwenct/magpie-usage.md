<p align="center"><img src="page/icon.svg" width="112" alt="magpie-usage"></p>

<h1 align="center">magpie-usage</h1>

<p align="center">把多台设备上的 AI 账号额度放到一条赛道上看，<b>让额度在重置前花干净</b>。</p>

<p align="center"><a href="https://github.com/yetone/magpie">Magpie</a> 页面插件「剩余额度」 · 零运行时依赖 · MIT</p>

![单赛道总览](assets/overview.png)

> 截图中的账号标识均已打码。

## 特点

### 1. 本地与远程，多台主机的余额一页看完

通过 Magpie 汇总本机和远程多台主机上登录的账号。同一账号在两边都登录时合并成一行，标为「本机 · 远程」。

- **账号需要先在 Magpie 中登录。**
- **本机账号可以不启用。** 如果担心账号风控，登录后在 Magpie 里把它关闭即可：请求不会路由到它，插件仍然能显示它的额度。

  关闭的账号由插件用本机命令行工具的现有登录，直接向厂商读取额度，目前支持 Claude Code、Codex CLI、Antigravity CLI 和 ZCode。本机工具的登录邮箱须与 Magpie 中的账号一致。读取只读、限频、不刷新令牌，也可以在设置里按厂商关掉；其他厂商的关闭账号只显示 Magpie 的上次读数。

### 2. 远程 Magpie 的账号也能看

看远程主机上的账号，需要同时满足：

- 远程 Magpie 里，**这些账号必须启用**；
- 远程 Magpie 的**网关密钥必须有查看额度的权限**，详见[查看远程账号](#查看远程账号)。

### 3. 一条赛道看清谁先重置

账号按距离重置的时间排在轨道上，越靠右越快重置。下方明细列出每条额度的剩余、重置倒计时和出字速度。

- 进度条上的竖线是「均匀消耗时此刻应有的位置」。填充超过竖线，说明用得偏慢，重置前可以多用一些。
- 周额度下方的小字直接给出结论：偏慢、偏快、预计提前多久用完。

### 4. 重置卡不再白白过期

Logo 下每个圆点是一张重置卡，鼠标移上去可看具体到期时间。

| 圆点 | 含义 |
|---|---|
| 🔴 红 | 3 天内到期 |
| 🟡 黄 | 3～7 天内到期 |
| 🟢 绿 | 7 天以后到期 |
| ⚪ 空心 | 来源没有提供到期时间 |
| 无圆点 | 没有重置卡 |

![展开详情与重置卡](assets/detail.png)

### 5. 自动、单赛道、按周期、自定义分组

5 小时、日、周、月、积分都支持。账号多时按周期分赛道，也可以新建分组，只看勾选的几个账号。支持亮色和暗色主题。

![暗色主题](assets/dark.png)

## 安装

需要 Magpie 0.1.4946 或更高版本。

在 Magpie 的插件页 → 发现（Discover）→ 非官方（Unofficial, on GitHub）里找到「剩余额度·Usage Left」安装，或运行：

```sh
magpie plugin add github:gouwenct/magpie-usage
```

启用后从侧栏打开。仓库有新提交时，Magpie 最迟一小时内会在插件页提示，点一下即可更新。

服务只监听 `127.0.0.1:3497`。端口冲突时：

```sh
magpie plugin options magpie-usage '{"port":3498}'
```

## 查看远程账号

以「在 A 电脑上看 B 电脑的账号」为例。

**B 电脑（被查看）**

1. 启用要查看的账号。
2. 打开局域网共享：设置 → Network and sharing → Share on local network，或运行 `magpie lan on`。
3. 新建一把网关密钥给 A：`magpie gateway-key add <名称>`。
4. 如果这把密钥设了预算、模型或账号限制，要另外允许它查看额度：

   ```sh
   magpie gateway-key quotas <密钥 id> on
   ```

**A 电脑（查看）**

1. 在 Magpie 里把 B 添加为 Remote Magpie 供应商，填写 B 的地址和密钥。
2. 安装本插件，B 的账号会标为「远程」。

不在同一局域网时，建议用 Tailscale 等方式组网，不要把网关端口直接暴露到公网。

## 隐私与安全

- 不读取 Magpie 的登录文件，不保存、不输出任何令牌。
- 除「直接向厂商读取额度」外，不向外部发送数据。
- 邮箱默认打码；打开「隐私打码」后完全隐藏。

## 已知限制

- 速度只统计 Magpie 用量和本机 Claude Code 日志中能归属到账号的请求；归属不明的不计入。
- Antigravity 的本机令牌约 1 小时过期，过期后打开一次 agy 即可恢复。
- 远程账号的新鲜度取决于远程 Magpie 上次读取的时间；点「刷新」可让远程立即重新读取。
- 尚不支持 GLM Coding Plan 的直读。

## 开发

```sh
node --test
node serve.mjs --fixture test/fixtures/single-5.json
```

兼容 Node 22 和 Bun。

## 许可

[MIT](LICENSE)。厂商图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，详见 [NOTICE](NOTICE)；商标归各自所有者。本项目与 Magpie 及各模型厂商没有隶属关系。
