# magpie-mspeech-device

**马道智能设备** — [Magpie](https://usemagpie.ai) 的 **页面 + MCP 工具** 插件，用来查看和设置 MSpeech / SHOWCOME 鼠标、键盘与 USB 接收器。它移植自 [ai2088/dsh-mspeech-device](https://github.com/ai2088/dsh-mspeech-device)，共用同一套 `MSpeechDriver-rs` 设备桥、设备目录、电量规则和界面。

- 包名：`magpie-mspeech-device`
- Magpie 页面：`马道智能设备`（带独立的本机页面服务）
- MCP 工具：`magpie-mspeech-device_mspeech_device`
- 已验证：macOS arm64、Magpie `0.1.6651`、Magpie 自带 Bun `1.5.0`
- 平台：macOS arm64 / x64、Windows x64（与 DSH 版相同的原生桥）

## ⚠️ 当前蓝牙限制

**当前 Magpie 0.1.6651 的 `magpie-bun` 没有 `NSBluetoothAlwaysUsageDescription`。** 在这版 Magpie 上启用 BLE 扫描时，macOS TCC 会以 `EXC_BREAKPOINT` / `PRIVACY_VIOLATION` 终止 `magpie-bun`（系统日志明确要求该 Info.plist 键）。因此本插件的 `enableBle` 默认是 **`false`**，只做 USB 扫描；USB 鼠标/接收器可以完整使用。

等 Magpie 的 `magpie-bun` 加上蓝牙用途声明后，可以用 `magpie plugin options` 把 `enableBle` 设为 `true`。不要在当前 0.1.6651 上打开它。

## 安装

从 GitHub 安装（Magpie 的插件安装在当前机器）：

```sh
magpie plugin add github:ai2088/magpie-mspeech-device
```

也可以直接添加本机 checkout：

```sh
git clone https://github.com/ai2088/magpie-mspeech-device.git
magpie plugin add /absolute/path/to/magpie-mspeech-device
```

插件安装后会出现在 Magpie 侧边栏的「插件」组，页面名为 **马道智能设备**。打开页面时才会开始扫描并连接设备；切到其他页面后释放设备句柄。

查看已注册的 MCP 工具：

```sh
magpie tools
# magpie-mspeech-device_mspeech_device  ...

magpie tool magpie-mspeech-device_mspeech_device --action status --json
```

Magpie 的 Plugin tools 内置插件在启用时会把工具暴露给 agent 的 MCP 客户端；本机验证时该内置插件为启用状态。

## 页面

- 设备详情：官方产品图片、真实名称（例如 `AM60(ed:95)`）、同级排列的 **连接方式 / 电量 / MAC / 序列号 / 固件版本**。
- 电量按 MD-FastAPI `get_device_battery_level` 的机型规则计算，只显示四舍五入后的整数百分比；不显示电压、小数、电量条。
- **DPI**：按 Assistant5 permission 目录区分。`multi_level:true` 型号（AM50 Pro、AM60、AM50 Ultra 等）可自定义；`multi_level:false` 型号（AM30、M610 等）是固定档位，界面显示 DPI 标签、实际写入 `api_value` 索引。
- **回报率**：按 permission 配置和当前连接方式给出 USB / BLE / 有线选项。
- **灯光**：模板 2 的 RGB 灯效、颜色、亮度；关闭/单色/呼吸等选项来自 permission 目录。
- 所有离散控件即时写入，没有 Apply 按钮；自定义 DPI 按 Enter 或离开输入框生效；失败时回滚选择。
- 页面自带滚动容器，小窗口时内容可滚动。
- 型号/当前 DPI/当前回报率不在设备详情区重复展示，它们由相应设置卡显示。

页面是 Magpie `magpie.page` 插件：Magpie 托管 `page/index.html` + `page/boot.js`，读取页面服务端口、语言和明暗主题后把 iframe 导航到插件自己的本机服务。服务返回 React 页面（`dist/app.js`），页面跨源调用时使用带 token 的 JSON API。

页面可见期间（IntersectionObserver / visibilitychange）持有 Host 租约；切到其他页面时立即 `leave`，最后一个租约释放后 `DeviceService.dispose()` 停扫描、销毁 manager 并调用平台卸载 API。异常消失时 15 秒 TTL 兜底。agent 的每次 MCP 工具调用会另取一个短租约，不与页面租约互相关闭。

## MCP 工具

工具名是 `magpie-mspeech-device_mspeech_device`，参数与 DSH 版的 `mspeech_device` 一致：

```json
{"action": "status"}
{"action": "list", "waitMs": 3000}
{"action": "get", "device": "1042"}
{"action": "set_dpi", "device": "1042", "value": 1600}
{"action": "set_light", "device": "1042", "ledType": 3, "colors": [[0, 255, 255], [255, 0, 0]], "brightness": 2}
```

- `status` 不获取设备句柄。
- 其他 action 每次执行时临时 `acquire`，`finally` 释放；会话 key 只对本次打开有效，跨调用请用 `device=<MAC 或型号>`。
- 返回的 `list` / `get` summary 包含 `batteryPercent`（按机型规则；充电中约定为 120）。
- 动作参考：`status/list/get/refresh/request_work_mode/connect/disconnect/set_dpi/set_polling_rate/set_sleep_time/set_wheel_mode/set_flip_page/set_laser_mode/set_touchpad_sensitivity/set_light/set_backlight/set_led_intensity`。

## Magpie 插件选项

```sh
magpie plugin options magpie-mspeech-device '{"channel":"mspeech","enableBle":false}'
```

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `38471` | 页面服务端口；改后需与 `magpie.page.service.option` 同步（启动时 boot 会从 options 读取） |
| `channel` | `mspeech` | `mspeech` / `showcome` / `longwan`；SHOWCOME 等设备按需切换 |
| `enableUsb` | `true` | USB 扫描 |
| `enableBle` | `false` | BLE 扫描；**当前 Magpie 0.1.6651 请保持 false**（见上） |
| `pairedOnly` | `false` | Windows 系统已配对 BLE 过滤 |
| `autoConnect` | `true` | 发现后自动连接 |
| `usbScanIntervalMs` | `0` | USB 扫描间隔 |
| `deviceNames` | `""` | 追加 BLE 白名单 |
| `waitTimeoutMs` | `3000` | 等待设备就绪时间 |
| `sdkRoot` | `""` | 可选 SDK 根目录 |

> `magpie plugin options` 保存的是一次完整 JSON 选项；不写 `port` 时页面服务用默认 `38471`，不写其他选项时由设备服务使用默认值。

## 目录结构

```text
index.mjs             Magpie 插件函数：启动本机页面服务 + 注册 MCP tool
server.mjs            页面 HTML / app.js / token API / CORS / CSP
lib/service.js        DeviceService：设备管理器、写入、租约、开关
lib/battery.js        MD-FastAPI 电量百分比规则
lib/tool.js           mspeech_device action 校验和分发
lib/ui-service.js     页面租约、state/invoke、图片 data URL
lib/ui-protocol.js    页面请求 Zod schema
lib/device-catalog.json  permission 简化设备目录（69 型号）
assets/devices/       67 张官方产品图（每型号 1 张）
page/index.html       Magpie 托管入口页
page/boot.js          读取 magpie.ready / options / service 后导航
src/client/           React 页面源码（复用 DSH 版 view/controller/i18n）
dist/app.js           预构建页面 bundle
addon/, native/       Node-API 桥和 MSpeechDriver-rs 动态库
scripts/              测试和构建脚本
docs/                 设计/来源分析
```

## 安全与实现细节

- 页面服务只绑定 `127.0.0.1`，所有 API 需要随机 256-bit token（由页面 HTML 的 `<meta name="mspeech-token">` 注入，经 `x-mspeech-token` 头发送），token 不进入 URL 或磁盘。
- 允许 `Origin: null`（Magpie 的沙盒 iframe）和本机该服务端口的同源访问；其他 origin 返回 403。为沙盒 origin 提供 CORS 预检响应。
- 页面 CSP 允许本机服务端口（WebKit 沙盒下 `'self'` 会视为 opaque），带 `frame-ancestors * wails:` 以适配 Magpie 桌面 iframe；`Referrer-Policy: no-referrer`。
- Host service 在 Bun/Node 都可运行；Magpie 0.1.6651 的 Bun 1.5.0 已用 USB 模式实测。原生设备桥是 N-API `.node`，仍可被 Node 版本复用。
- 复用 DSH 版的设备目录、电量规则和界面；Magpie 侧只替换了页面宿主、主题变量和 API 传输（HTTP + token 代替 DSH Typert Remote）。

## 验证记录（2026-12-21）

- `magpie plugin add <local path>` 成功，插件页面出现在侧边栏，MCP 工具出现在 `magpie tools`。
- USB-only 模式（`enableBle:false`）下页面实际显示：`AM60(ed:95)`、连接方式 USB、电量 `90%`、MAC/序列号、固件版本、DPI/回报率/灯光卡；`ui.activeLeases=1`。
- 在 Magpie 页面点击当前 DPI 档位 `3200`：`ui.invokeRequests` 从 0 到 1，`recentWrites` 出现 `set_dpi 3200`；说明真实页面点击到 Host 写入链路成功。
- 通过 `magpie tool magpie-mspeech-device_mspeech_device --action set_dpi --device 1042 --value 3200` 做相同值的工具写入：返回 `ok/accepted`，`recentWrites` 新增记录；`list` 在页面隐藏时临时打开并随后回到 closed。
- 切到 Magpie 的「插件」页后：`lifecycle=closed`、`handleHeld=false`、`loaded=false`、`activeLeases=0`；回到页面后重新 acquire、再次扫描。
- 用 headless Chrome 在 900×600 加载同一服务页并检查 DOM：`.ms-root` 的 `scrollHeight=867`、`clientHeight=513`、`overflowY=auto`，设置 `scrollTop` 后从 0 到 354，确认小窗口可滚动到下方设置。
- `enableBle:true` 时 `magpie-bun` 被 TCC 终止；系统日志和 crash report 明确要求 `NSBluetoothAlwaysUsageDescription`。详细过程见 [docs/MAGPIE.md](docs/MAGPIE.md)。
- `npm test` 通过（电量规则、目录、工具租约、页面 HTTP/CORS/token、React 页面）。
- 已测 macOS arm64；Windows x64 和其他平台仅保留桥和库，未实机运行。

## 开发

```sh
npm install
npm run build          # 生成 dist/app.js
npm test
magpie plugin add "$PWD"
```

修改源码后 Magpie 的 path plugin 会自动重启插件 host；如页面短暂出现旧 token 的 unauthorized，页面刷新后会恢复（页面 API 客户端会在收到 `unauthorized` 时自动重载一次）。在 Magpie 里再次进入页面即可验证。

## 许可

本项目原创的插件桥接、页面、工具层和文档采用 [MIT License](LICENSE)。设备动态库、libusb、Microsoft VC runtime、Assistant5 permission 配置/产品图片和 `zod` 的具体条款见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [licenses/](licenses/)。
