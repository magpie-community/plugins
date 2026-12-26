# Magpie Pet（Magpie 桌面萌宠插件）

真正的 **Magpie 插件**（`page + service + hooks` + 原生透明悬浮窗，**零 Python 依赖**，支持 Windows / macOS / Linux）：

- **60 FPS 活体骨骼小老虎**：圆耳、「王」字额纹、虎纹长尾与 4 款毛色皮肤（奶糖·奶油虎 / 云朵·白虎 / 墨影·紫墨虎 / 柚子·金橘虎）；全屏目光追随光标、自然眨眼与抖耳、11 种 Agent 实时动画（敲发光机械键盘、写代码星光气泡、挥手提醒、叼旋转齿轮跑动、开心跳起闪吊牌、耷拉耳朵、红牌抖动、躺平睡觉 `0%` 等）。
- **轻量点击交互**：单击萌宠在头顶弹出紧凑额度卡片（仅展示启用且有额度的供应商），点击任意卡片切换吊牌绑定，鼠标移出卡片与萌宠自动收起；滑过头顶可撸虎冒爱心，双击蹦跳，左键拖动，右键切换皮肤与演示动作。
- **Magpie 侧边栏控制面板**：在 Magpie 左侧边栏打开「桌面萌宠」即可换肤、开关悬浮窗、置顶、调刷新间隔、演示动作、给余额型供应商设置总预算。
- **Gateway Hook 实时状态**：只读 `onRequest` / `onResponse` 钩子，绝不改写任何请求。
- **本地隐私隔离**：偏好、Token 与会话均保存在用户本机目录（`%LOCALAPPDATA%\MagpiePet\`、`~/.openclaw/`），不随插件代码存储或上传。

## 安装到 Magpie

悬浮窗宿主按平台选二进制（`package.json` 声明 `os: ["win32", "darwin", "linux"]`）：

| 平台 | 二进制 | 宿主实现 | 备注 |
|---|---|---|---|
| Windows | `bin/magpie-pet-desktop.exe` | Go + WebView2（`desktop-host/main.go`） | 完整支持 |
| macOS | `bin/magpie-pet-desktop-macos` | Swift + WKWebView（`desktop-host/macos/main.swift`） | 完整支持（无 Dock 图标） |
| Linux | `bin/magpie-pet-desktop-linux` | C + GTK3 + WebKit2GTK（`desktop-host/linux/main.c`） | 需要合成器才能透明；位置控制仅 X11/XWayland，纯 Wayland 下不能拖动/走路 |

```powershell
magpie plugin add tjing07/magpie-pet        # 从 GitHub 安装
magpie plugin add <本地插件目录路径>          # 直接加载本地目录，不做安装
```

在 Magpie 里也可以从 **插件 → 发现 → 非官方插件 · GitHub** 搜到并点安装。

管理命令：

```powershell
magpie plugin list
magpie plugin off <名字或路径>
magpie plugin on <名字或路径>
magpie plugin rm <名字或路径>
```

## 目录结构

- `package.json` / `icon.svg`：Magpie 插件清单（`magpie.page` + `magpie.hooks`）
- `index.mjs` / `hooks.mjs`：Magpie `plugin-host` 入口与只读网关钩子
- `lib/`：`state.mjs`（状态与额度聚合）、`desktop.mjs`（原生桌面进程托管，按平台选宿主二进制）、`server.mjs`（`127.0.0.1:38425` 控制服务）、`sso-cloud.mjs`（可选本机配置驱动的 SSO 云空间额度适配）
- `page/`：`cat-rig.js`（60 FPS 小老虎骨骼引擎）、`pet.*`（透明悬浮窗页面）、`entry.*` / `ui.*`（Magpie 侧边栏页面）
- `desktop-host/`：三个平台的宿主源码，共用同一套 JSON 契约（`drag` / `resize` / `move` / `top` / `reset-pos` / `quit`，反向 `__setGlobalGaze` / `__onHostMoved`）
  - `main.go`（Windows Go + WebView2）、`macos/main.swift`（Swift + WKWebView）、`linux/main.c`（GTK3 + WebKit2GTK）
  - 编译产物 `bin/magpie-pet-desktop.exe` / `-macos` / `-linux` 由 `.github/workflows/build-hosts.yml` 自动构建并提交回 `bin/`
  - 本地重编：Windows `cd desktop-host && go build -trimpath -ldflags="-s -w" -o ../bin/magpie-pet-desktop.exe .`；macOS `swiftc -O desktop-host/macos/main.swift -o bin/magpie-pet-desktop-macos -framework Cocoa -framework WebKit`；Linux `gcc -O2 desktop-host/linux/main.c -o bin/magpie-pet-desktop-linux $(pkg-config --cflags --libs gtk+-3.0 webkit2gtk-4.1) -lm`
