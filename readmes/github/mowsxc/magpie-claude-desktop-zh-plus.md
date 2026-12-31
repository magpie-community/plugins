![Claude 中文](icon.png)

# magpie-claude-desktop-zh-plus

Claude Desktop 中文汉化 magpie 插件。

## 两种模式

### 注入模式
从官方 Claude 入口启动。插件随包附带已校验的中文译文，即装即用；在 Claude 启动后把译文注入当前窗口：

- 使用已校验的 `zh-Hans` 译文，并合并 Claude 自带壳层译文。
- 当前随包完整提供 `zh-Hans`；未随包提供完整繁体基础译文，因此暂不开放 `zh-Hant`。
- Windows Store 与下载页的 MSIX 安装按 Appx 清单和实际包目录发现，不依赖固定 Publisher ID；旧版 per-user `AnthropicClaude/app-<version>` 安装也保留发现回退。
- 译文按 SHA256 校验，结构或内容被改动会跳过。
- 自动处理 Claude 升级后的安装路径变化。
- 官方版设置页（`setup-desktop-3p`）每次打开都是新页面，需要重新注入；这是 Claude 的 CSP 和页面内存态决定的。
- Claude 以管理员身份启动时，守护会请求一次 UAC 授权并改用管理员权限完成注入；取消授权会显示提示，可在「一键修复」重试。

### 副本模式
用插件的完整译文包复制并重打包一份 Claude：

- 启动即中文，所有页面都中文。
- 不弹文件框，不依赖窗口焦点。
- 不修改官方安装。
- 需要从副本入口启动（插件控制台提供启动按钮）。
- 官方版本更新后，副本会标记为需要重建。

## 平台支持范围

| 平台 | 官方安装资源 | 支持方式 |
| --- | --- | --- |
| Windows | Store/MSIX 与下载页 Setup.exe 的 Appx 包目录（`WindowsApps/Claude_<version>_<arch>__<publisher>`）；兼容旧版 `%LOCALAPPDATA%/AnthropicClaude/app-<version>` | 正式支持：Rattle exe 自动看守注入、中文副本 |
| macOS | 常见路径 `/Applications/Claude.app` 或 `~/Applications/Claude.app` | Node.js 宿主内 CDP 守护，可轮询连接并在断线后重连；需以调试端口启动 Claude。实验性，尚未完成 macOS 实机端到端验证 |
| Linux | 官方 Debian/Ubuntu 常见路径 `/usr/lib/claude-desktop` | Node.js 宿主内 CDP 守护，可轮询连接并在断线后重连；需以调试端口启动 Claude。实验性，尚未完成 Linux 实机端到端验证 |

macOS/Linux 守护运行在现有插件宿主 Node.js 进程内，不启动独立 watcher exe；宿主退出时守护也退出。它只发现启用了 CDP 调试端口的 Claude，不负责启动 Claude 或枚举普通进程。表中安装路径仍是候选布局，fixture 测试不等于目标系统验证。可用 `--remote-debugging-port=9229` 启动 Claude；开启自动汉化后由守护自动 attach，也可在插件控制台执行 `ui attach`。

- macOS：先退出 Claude，再运行 `open -a Claude --args --remote-debugging-port=9229`
- Linux：运行 `claude-desktop --remote-debugging-port=9229`

保持插件宿主运行，打开界面汉化开关后守护会等待并连接端口；Claude 重启后也会重新连接。

## magpie 侧栏

插件在宿主内加载时自动启动本机控制台，并把会话地址发布给 `page/` 侧栏入口。控制台只监听回环地址，令牌放在 URL 片段里，页面加载后从地址栏抹掉。

## 工具

| 工具 | 作用 |
| --- | --- |
| `claude_zh_plus_status` | 查看状态：`activeMode`（当前运行模式）、`suggestion`（建议动作）、注入/副本状态与最近一次注入结果 |
| `claude_zh_plus_toggle` | 开启/关闭注入模式 |
| `claude_zh_plus_diagnose` | 诊断 Claude 安装、译文、守护与最近注入 |
| `claude_zh_plus_diagnostic_package` | 导出诊断包：版本、模式、译文、副本、配置与最近日志 |
| `claude_zh_plus_repair` | 关闭残留 DevTools 并重新注入 |
| `claude_zh_plus_ui` | 同步/校验译文、立即注入、高级 CDP attach/detach |
| `claude_zh_plus_copy` | 构建/启动/移除中文副本 |
| `claude_zh_plus_config` | 读取或修改插件配置 |
| `claude_zh_plus_logs` | 查看最近日志 |
| `claude_zh_plus_console` | 打开/关闭本机控制台 |

`repair`、`toggle`、`ui apply`、`copy build`、`copy remove` 等操作需要显式 `confirm`。

## 配置

```json
{
  "ui": {
    "locale": "zh-Hans",
    "enabled": true,
    "autoApply": true,
    "debugPort": 9229
  }
}
```

## 开发与测试

```bash
npm test
npm run check
```

项目是原生 ESM，无运行时依赖。`catalogs/zh-Hans/` 随包附带基础译文（64,654 键，其中 64,210 个译文含中文字符，约 99.31%）与动态译文（52 键），首次运行无需从旧插件或网络获取。测试覆盖译文校验、asar 重打包、exe 哈希同步、注入回执、控制台权限和宿主状态缓存。

## 参考项目

- [polang233/claude-desktop-zh](https://github.com/polang233/claude-desktop-zh)
- [ANDY-JK/magpie-claude-desktop-zh](https://github.com/ANDY-JK/magpie-claude-desktop-zh)

本项目独立实现，不依赖上述插件在 magpie 中的启用状态。副本模式的 asar 重打包思路参考了第二个项目。

## 许可

见 `LICENSE.zh-upstream` 与上游项目许可说明。
