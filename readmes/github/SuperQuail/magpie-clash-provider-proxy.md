# magpie-clash-provider-proxy

为 Magpie 的每个供应商单独分配 Clash 代理出口的 Windows 插件。

如果你在 Magpie 里同时配置了多个 AI 供应商（例如 OpenAI 走美区、Claude 走日区、DeepSeek 走直连），这个插件可以让它们各自通过独立的本地端口分流到指定的 Clash **具体节点**、**代理组**或 **直连（DIRECT）**，即使共用同一个上游域名也不会互相干扰，也无需开启 TUN 模式。

## 主要功能

- **按供应商独立分流**：为每个供应商分配独立的本地代理端口与 Clash 选择组，互不影响。
- **灵活选择出口**：支持搜索与筛选所有具体节点、代理组以及 `DIRECT`（直连），支持随时切换或一键解除还原。
- **失效防漏流保护**：当订阅更新导致已选节点消失时，自动切换为 `REJECT` 并标记为「已暂停」，需手动重选后才恢复，防止流量悄悄跑到其他地区。
- **安全无侵入**：自动备份并增量合并 Clash Verge Rev 的全局脚本；写入失败会自动回滚，解除管理时恢复供应商原有代理配置。

## 前置条件

- **系统**：Windows
- **代理客户端**：Clash Verge Rev（Mihomo 内核），且满足：
  - 已有激活的订阅配置
  - 已保存过全局脚本（脚本内容可以为空）
  - 可访问本机控制接口（默认自动发现命名管道或本机外部控制器；若连接失败，请在 Clash 设置中开启「外部控制器」并保持仅监听本机）

## 快速开始

在项目目录中执行：

```powershell
npm ci
magpie plugin add (Get-Location).Path
```

安装完成后：

1. 打开 Magpie，进入侧边栏的 **「Provider Proxy」** 页面。
2. 在目标供应商卡片中选择出口（支持直接搜索节点或按代理组/节点/直连筛选）。
3. 点击 **「安装并连接」** 即可生效；后续可随时更换出口、切到「直连（DIRECT）」，或点击 **「解除」** 恢复插件接管前的设置。

> 如果你使用的是便携版或自定义数据目录，可以点击右上角 **「连接设置」** 手动填写 Magpie / Clash 配置目录及本机控制器地址。

## 注意事项

- **生效时机**：切换节点仅对新建连接生效，正在进行的流式响应或已复用的长连接可能会继续走原出口。
- **节点失效与暂停**：服务运行期间如检测到某供应商的出口从订阅中消失，会将其锁定为暂停状态（哪怕后续同名节点重新出现，也需手动确认重选才会恢复）。若重启过 Magpie，重新打开一次插件页即可恢复后台监控。
- **代理优先级**：本插件只管理「供应商级」代理；你在 Magpie 中为单个账号或 API Key 单独配置的专用代理仍然优先，卡片上会自动给出提示。
- **脚本冲突**：首次连接会保留你的原始全局脚本；如果手动改坏了脚本中由插件维护的片段，界面会提示冲突而不会强行覆盖。

## 开发与构建

前端界面基于 React + esbuild 构建，源码位于 `ui-src/`，编译产物输出到 `ui/`：

```powershell
# 构建生产版 UI
npm run build:ui

# 开发时监听变动自动构建
npm run watch:ui
```

## 运行测试

运行基础单元测试（不会改动本机配置）：

```powershell
npm test
```

### 可选：本地 Mihomo / Magpie 集成测试

如需验证真实 Mihomo 分流或完整的 Magpie 页面端到端流程，可通过环境变量指定对应可执行文件（均在临时目录隔离运行，不影响现有配置）：

```powershell
# 1. 使用真实 Mihomo 内核验证独立端口分流
$env:MAGPIE_CLASH_TEST_MIHOMO = 'D:\Applications\Clash Verge\verge-mihomo.exe'
npm test

# 2. 额外启用 Magpie 插件加载与浏览器端到端测试
$env:MAGPIE_CLASH_TEST_MAGPIE = 'C:\path\to\magpie.exe'
$env:MAGPIE_CLASH_TEST_BUN = 'C:\path\to\bun.exe'
$env:MAGPIE_CLASH_TEST_PLAYWRIGHT = 'C:\path\to\playwright-core\index.mjs'
$env:MAGPIE_CLASH_TEST_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm test -- --test-concurrency=1
```
