# 蓝色大肥鱼桌宠

Windows 和 Apple Silicon Mac 桌宠，支持 Codex、Antigravity、DeepSeek Harness（DSH）和 Magpie 的本机联动。

[下载安装包](https://github.com/MoChen17/magpie-DaFeiYu/releases/latest) · [动画与触发条件](docs/animation-timings.csv) · [Codex 内置桌宠图集](extras/codex-pet) · [素材与许可](THIRD_PARTY_NOTICES.md)

<img src="docs/images/desktop.png" alt="大肥鱼及桌宠下方的任务和额度指示" width="520">

演示图来自上游，用合成账号和额度展示界面。角色和动画来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。

## 功能

- 115 段动画。随机待机小动作之间留出 15 秒，闲时可以触发完整吃白饭演出。键鼠空闲 15 分钟进入睡眠，操作后苏醒。碎碎念间隔 10 分钟。
- 工作、思考、等待确认、成功和错误各有动作。Codex 和 Antigravity 分别显示状态，Codex 可选择开启进度气泡。额度变化可触发相应动画。
- 可拖动、贴边、锁定位置、调整尺寸及逐项隐藏额度。Windows 解锁后恢复桌宠位置。

## 安装

在 [Releases](https://github.com/MoChen17/magpie-DaFeiYu/releases/latest) 下载对应系统的 ZIP。

- **Windows 10+ x64**。解压后打开应用目录中的 `BlueDaFeiYu.exe` 即可使用。需要开始菜单入口时，可在解压目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`，安装到当前用户目录。升级前从托盘退出桌宠，卸载可在已安装目录运行 `install.ps1 -Uninstall`。Windows 构建未签名。
- **macOS 12+（Apple Silicon）**。若发布页提供 Mac 包，解压后将「蓝色大肥鱼.app」拖入「应用程序」，再打开。Mac 构建采用 ad-hoc 签名，未做公证。

## 配置任务和额度联动

- **Codex**。从本地会话事件获取任务状态，通过 Codex CLI 的 `account/rateLimits/read` 查询订阅额度。审批状态使用 `PermissionRequest` hook，添加后在 Codex 的「设置 → Hooks」审查并信任该观察器。
- **Antigravity**。从全局 hooks 和本机会话摘要获取状态。额度通过 Google 官方 CLI 的 `agy usage --json` 读取，展示 Gemini 组的每周和 5 小时额度。Windows 从 `%LOCALAPPDATA%\agy\bin\agy.exe` 查找 CLI，macOS 从 `~/Library/Application Support/BlueDaFeiYu-Codex/bin/agy` 查找。安装并登录 CLI 后可先用该命令检查是否返回额度。
- **DSH**。从本地会话目录读取活动和审批状态。
- **Magpie**。可从本机网关读取请求、订阅额度与 API 钱包余额。默认地址为 `127.0.0.1:3425`。网关需要单独指定 key 时可设置 `MAGPIE_API_KEY`。桌宠在本机读取客户端状态，Antigravity 额度走官方 CLI。

安装 Codex 和 Antigravity hooks 时，保留源码目录，从仓库根目录在 Windows 执行 `python scripts/install-observers.py`，在 macOS 执行 `python3 scripts/install-observers.py`。观察器命令引用当前源码目录，移动后需要更新命令路径。安装程序附带的桌宠 App 可以独立运行，跟随任务需要对应客户端的本机数据和联动配置。

Windows 桌宠可从 `%APPDATA%\BlueDaFeiYu-Codex\runtime.json` 读取本机路径。在需要指定 Python 或 Codex CLI 时，可填入 `python` 和 `codex` 字段，值为相应程序的绝对路径。使用 JSON 的转义规则，或用正斜杠分隔目录。

### Magpie 使用页

```bash
magpie plugin add github:MoChen17/magpie-DaFeiYu
```

Magpie 侧边栏中的「蓝色大肥鱼」是使用指南。安装页面插件不会自动下载、安装或启动桌宠 App。

## 从源码运行

需要 Node.js 24+、npm、Python 3 和 Git。

```bash
git clone https://github.com/MoChen17/magpie-DaFeiYu.git
cd magpie-DaFeiYu
npm ci --ignore-scripts
node node_modules/electron/install.js
python3 scripts/download_assets.py
npm run build
npm test
npm start
```

Windows 将 `python3` 换成 `python`。构建时从固定上游版本下载原始动画并校验哈希。可执行 `npm run check` 再次校验素材，或用 `npm run package` 打包当前系统支持的目标。

## 致谢与许可

- 应用基于 [Hero13rine/magpie-DaFeiYu](https://github.com/Hero13rine/magpie-DaFeiYu) 和 [wolfvoid/magpie-DaFeiYu](https://github.com/wolfvoid/magpie-DaFeiYu)，代码采用 [MIT](LICENSE)。
- 原动画和动作配置来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。角色和衍生图集遵循 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)，须署名、仅限非商用并相同方式共享。角色原型、设计者及代码来源见 [第三方素材与许可](THIRD_PARTY_NOTICES.md)。
