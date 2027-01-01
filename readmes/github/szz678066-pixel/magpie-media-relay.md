# Media Relay (影音中转) — Magpie 原生页面插件

把本地图片 / 视频模型收进一个与 Magpie 原生界面风格完全统一的中转控制台：统一创作台、渠道管理、账号移入/移出（支持「共用」）、模型管理、密钥、任务记录与接入指南。

## 两种使用形态（自适应）

1. **Magpie 原生侧边栏插件页（默认，推荐）**
   - 原生安装后，Magpie 侧边栏「插件」分组里会出现 **影音中转** 入口。
   - 页面通过官方 `magpie.page` 沙箱桥接跳转到插件自带的本地服务（`http://127.0.0.1:3481`），在 Magpie 窗口内直接呈现，采用与 Magpie 原生一致的浅色外观，实时跟随原生主题色与语言切换，切走时保持存活不闪烁。
   - 支持原生供应商右键菜单「在影音中转中打开」。
2. **独立窗口 / 浏览器直连**
   - 服务启动后，直接用浏览器或桌面 WebView 打开 `http://127.0.0.1:3481/` 即可使用完整控制台（相同前端、相同交互）。
   - 前端保留标准 `magpie.plugin("mediarelay", ...)` 原生 slot 注册契约，在原生 slot 容器中亦可直接挂载运行。

## 原生安装

```bash
magpie plugin add github:<owner>/magpie-media-relay
```

> 将 `<owner>` 替换为仓库所属的 GitHub 用户名。安装后 Magpie 会自动加载插件并启动本地服务。

### 避免重复入口

如果 Magpie 里已经开启了内置的「影音中转」页面，可执行官方命令关闭内置页，只保留插件入口：

```bash
magpie plugin builtin off mediarelay
```

### 自定义端口

默认监听 `127.0.0.1:3481`（仅本机回环地址，不对外暴露）。若端口被占用，可在插件选项里修改：

```bash
magpie plugin options magpie-media-relay '{"port": 3482}'
```

修改选项后 Magpie 会自动重启插件宿主进程。

### 更新

```bash
cd ~/.config/magpie/plugins
bun update --ignore-scripts magpie-media-relay
```

或在 Magpie 插件页点击更新。

## 核心特性与安全约束

- **原生视觉与零闪烁**：完整复用原生 CSS 变量与组件规范；自绘不透明下拉菜单（无系统深色弹层、无模糊透出、Esc 即关）；数据未变化不重绘。
- **绝不花积分探测模型**：没有任何后台或自检图片/视频生成请求。模型可用性只通过**本地只读**扫描网关 `usage.jsonl` 尾部的 HTTP `406` 记录被动识别（后续同模型 `200` 自动恢复），全程零联网探测、零积分消耗。图片/视频均不可用的账号自动过滤。
- **专线隔离**：自建渠道 ID 以 `mr-` 开头并带 `unlisted` / `listOff` / `mediaRelay` 标记，只出现在「影音中转 → 供应商」，不混入原生供应商页和聊天模型列表。账号支持「仅原生 / 共用 / 仅中转」三档。
- **数据目录不在 C 盘**：任务记录与生成产物默认存放于 `D:\MagpieData\video-image-relay`（可用环境变量 `MAGPIE_MEDIA_DIR` 覆盖到其他非 C 盘路径；显式拒绝 C 盘）。网关本身负责生成任务与文件落盘，本插件只读与代理透传，不重复写入任务台账。
- **安全边界**：
  - 服务只监听 `127.0.0.1`；严格校验 `Host` 头（防 DNS rebinding）与 `Origin`。
  - 每次进程启动生成随机 `X-MR-Token` 内联到页面，所有 JSON 读写接口均需携带，不开启跨域 `CORS`。
  - 响应头包含完整的 `frame-ancestors`（兼容 Windows `http://wails.localhost`、macOS/Linux `wails://localhost` 及本地源），不含 `X-Frame-Options` / `Cross-Origin-Resource-Policy`。
  - 登录流程只调用官方 `magpie plugin login` CLI 桥接，不手工修改凭证文件。

## 许可证

MIT
