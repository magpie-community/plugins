# Magpie 额度悬浮窗

一个面向 Windows 11 的 [Magpie](https://usemagpie.ai) 社区插件：在桌面上用通透的 WPF 悬浮窗实时显示每个 Magpie 账号各额度周期的剩余比例和重置时间。

## 截图

截图中的账号标识、余额和额度读数已遮盖。

| 展开卡片 | 侧边竖条 |
| --- | --- |
| ![卡片](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/card.png) | ![侧边竖条](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-right.png) |

| 钉住前的实时模糊 | 钉住后可透过窗口操作下层按钮 |
| --- | --- |
| ![钉住前](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/pin-off.png) | ![钉住后](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/pin-on.png) |

**侧边竖条钉住**

![侧边竖条钉住后仍可看到下层应用](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-right-pinned.png)

**顶部横条钉住**

![顶部横条钉住后仍可看到下层应用](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-top-pinned.png)

## 功能

- 卡片、顶部/底部横条、左侧/右侧竖条和圆环四种形态；单击贴边窗口展开卡片。
- 每 5 秒读取本机 Magpie 网关的 `GET /v1/magpie/quotas?kept=1`，优先使用 `remaining`，缺失时按 `100 - used` 换算。
- 同时展示有余额的充值型 API 账户（如余额 ¥3.90）；展示哪些账户及排列顺序跟随 Magpie 托盘额度页（读取 `settings.json` 中的 `usageOrder` 和 `panelUsageHidden`，余额为 0 的充值账户默认收起）。
- 剩余额度不超过 10% 显示红色，高于 10% 且低于 30% 显示橙色，达到 30% 显示冷白色；超过 30 分钟没有更新的读数会标为旧读数，断线时保留最近结果。
- 可调背景浓度。未钉住时由系统合成器实时模糊，叠加冷石墨渐变、左上柔光带、细内缘高光和淡颗粒；Windows 10、关闭系统透明效果或远程会话下自动退回半透明深色底图。
- 靠近当前显示器工作区外缘 36 个逻辑像素内出现磁吸和落点轮廓，松开后缓出贴边。支持多显示器：可在屏幕间自由拖动，按指针所在屏幕计算边缘，两块屏幕相邻的公共边不吸附。
- 图钉一键置顶并让鼠标穿透图钉之外的区域。钉住后关闭实时模糊层并进一步降低底色不透明度，下层应用的按钮和文字保持清晰；再次点击金色图钉即可解除。
- 右键隐藏；托盘菜单可显示、切换置顶、切换侧边圆环、穿透和退出。窗口位置、边缘、侧边样式和设置均保存在本地。

## 环境

- Windows 10/11；实时亚克力模糊需要 Windows 11 且系统启用透明效果。
- .NET Framework 4.x（使用系统自带的 `csc.exe` 编译 WPF 窗口；仓库已包含构建好的 `widget/bin/QuotaWidget.exe`）。
- Node.js 22（本地设置服务和构建/开发脚本使用，无第三方 npm 依赖）。

## 安装与运行

### 作为 Magpie 插件从源码安装

先退出已经运行的独立悬浮窗，然后在本目录执行：

```sh
magpie plugin add ./magpie-quota-widget
```

Magpie 会在 **Plugins › Quota Widget（额度悬浮窗）** 中提供一个设置页，并在本机插件宿主内启动窗口。

发布到 npm 后也可以直接按包名安装：

```sh
magpie plugin add magpie-quota-widget
```

在 Magpie 的 **Plugins › Discover** 应用市场中上架，需要先完成 npm 发布，再向 [`magpie-community/plugins`](https://github.com/magpie-community/plugins) 的 `registry.json` 提交包含包名、图标和中英文简介的条目。

### npm start / 独立设置服务

```sh
npm start
```

会启动 `http://127.0.0.1:3511/` 设置页并拉起窗口。独立服务与 Magpie 插件不要同时运行；服务只管理自己启动的窗口。

### 直接双击 EXE

双击 `widget/bin/QuotaWidget.exe` 即可独立使用。如果已经运行，再次双击会唤回同一窗口、恢复置顶并关闭鼠标穿透。

- 左键拖动卡片或贴边条。右键打开菜单，可嵌入任务栏、钉住或隐藏到托盘。隐藏后右键托盘小猫，选择「显示悬浮窗」或「显示任务栏额度条」。
- 单击横条、竖条或圆环展开卡片。窗口获得焦点后，方向键平滑贴到对应边缘，`Esc` 平滑展开，`P` 切换穿透。
- 每次启动默认关闭穿透。托盘取消勾选或再次双击 EXE 也能解除。
- 钉住时，鼠标附近的文字和底色会一起渐隐，移开后恢复。金色图钉始终可点击。
- 右键托盘小猫，选择「嵌入任务栏」，或取消钉住后把悬浮窗直接拖到 Windows 11 主屏横向任务栏上松手。单击额度条返回原桌面位置，右键可返回桌面、恢复默认位置或隐藏到托盘。
- 任务栏额度条跟随 Windows 的浅色或深色系统模式，鼠标移入时显示高亮。
- 按住任务栏额度条左右拖动，松手记住位置。额度条会避开天气、应用图标和通知区，按空位宽度显示前几个账号，悬停查看全部读数。没有可用空位时自动返回桌面。
- 任务栏外环对应左侧第一项读数，内环对应第二项。圆弧越长，剩余额度越多。低于 30% 变橙色，10% 及以下变红色，0% 显示暗红空环。只有余额的账号直接显示金额。

## 设置与数据

- 所有设置只在本机读写。悬浮窗每 5 秒访问 `MAGPIE_ADDR`、`~/.config/magpie/gateway.json` 中的 `addr` 或默认的 `127.0.0.1:3425`；只接受本机环回地址，不发送遥测，也不访问外部网络。
- 读取的额度数据仅用于展示账号名称、额度窗口、剩余比例、重置时间、账户余额和读数时间；还会读取 `~/.config/magpie/settings.json` 的 `usageOrder` 与 `panelUsageHidden` 来对齐 Magpie 托盘额度页的账户集合和顺序；不读取或保存登录令牌、邮箱、账号密码和消费明细。
- 状态目录为 `$XDG_STATE_HOME/magpie-quota-widget`，未设置 `XDG_STATE_HOME` 时是 `~/.local/state/magpie-quota-widget`。其中 `position.json` 保存任务栏模式、边缘、侧边样式及坐标，`settings.json` 保存背景浓度和隐藏账号。
- 悬浮窗在窗口关闭时清理背景层、图钉从属窗口和定时器；背景窗口始终位于内容窗口下方且不接收鼠标，不会遮挡其他应用。

## 构建

```sh
npm run build
```

等价于 `powershell.exe -NoProfile -File widget/build.ps1`，输出 `widget/bin/QuotaWidget.exe`。构建前先从托盘退出旧窗口，否则 EXE 被占用会写入失败。

代码结构：

- `widget/Widget.cs`：数据读取、卡片/横条/竖条/圆环排版、托盘与设置、窗口生命周期。
- `widget/Dock.cs`：拖动、多显示器工作区、边缘磁吸、落点轮廓、缓出贴边、穿透与图钉。
- `widget/Glass.cs`：Windows 合成器实时模糊层、玻璃底图和轮廓裁剪。
- `server/`、`index.mjs`：Magpie 插件宿主与本地设置服务。
- `page/`：插件入口页、设置页（`page/settings.html`）和样式。

## 已知限制

- 目前仅支持 Windows；图钉穿透依赖 `WS_EX_TRANSPARENT`，亚克力背景依赖 Windows 11 的 `DWMWA_USE_HOSTBACKDROPBRUSH` 和 `HostBackdropBrush`。
- 未钉住时的实时模糊要求系统启用透明效果；否则自动退回可读性更高的半透明深色底图。
- 多显示器坐标已经兼容负坐标（左侧/上方副屏），不同显示器采用不同缩放比例时建议按实际布局验证后再报告问题。

## License

[MIT](LICENSE)
