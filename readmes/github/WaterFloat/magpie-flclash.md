# Magpie FlClash 代理

在 Magpie 内运行的 FlClash 风格代理插件：内置 mihomo 核心，支持订阅管理、节点/规则切换，并可一键接管 Magpie 的全局代理。

## 功能
- 内置 mihomo (v1.19.33, macOS arm64)，仅监听 `127.0.0.1`，默认端口 `18090` / 控制端口 `18091`（可在插件配置中改）。
- 首次安装自动从 `~/.dsh/flclash-plugin/state.json` 导入你已有的订阅（若存在）；之后独立维护自己的配置，不依赖 DSH。
- 配置管理：添加订阅链接或粘贴 YAML、更新、启用、删除。
- 节点：分组列表、一键切换、延迟测速。
- 模式：规则 / 全局 / 直连。
- 「接管 Magpie 全局代理」开关：开启时把 `~/.config/magpie/settings.json` 的 `proxy` 设为 `http://127.0.0.1:18090`，并备份原值；关闭时恢复。Loopback 地址在 Magpie 中天然直连，本地控制端口不会经过代理。
- 核心以 detached 进程运行，Magpie 插件宿主重载不会杀掉它；15 秒看门狗在进程意外退出时自动重启。

## 安装

**从 GitHub 安装（推荐）**：

```bash
magpie plugin add github:WaterFloat/magpie-flclash
```

如果 Magpie 已经在运行，在插件管理里把本插件关闭再打开（或重启 Magpie）以加载宿主。

**从本地目录安装（开发调试）**：

```bash
git clone https://github.com/WaterFloat/magpie-flclash.git
magpie plugin add ./magpie-flclash
```

**要求**：macOS arm64（内置 mihomo 仅提供该架构）。其他系统可自行把兼容的 `mihomo` 二进制放到 `bin/` 后安装。

安装后打开 Magpie 的插件页面「FlClash 代理」，添加订阅链接或粘贴 YAML 即可开始使用（不会预置任何订阅）。

## 插件配置（可选）
```bash
magpie plugin options magpie-flclash '{"mixedPort":18090,"controllerPort":18091,"autoStart":true,"takeOverMagpie":true}'
```
查看当前配置：`magpie plugin options magpie-flclash`
页面内的开关（接管代理、自动启动、模式）会自动写入配置，通常无需手动设置。

## 按供应商 / 模型分流（分流绑定）

插件页面新增「分流绑定」页签：左侧选择供应商，右侧可分别设置**供应商级**和**模型级**代理，无需手动编辑 Magpie 配置。优先级：**模型级 > 账号/Key 级 > 供应商级 > 全局**。

| 选项 | 效果 |
|------|------|
| 默认 | 不接管；若该条目曾被本插件接管，则恢复接管前的原值（原先未设置则删除该字段） |
| 直连 | 供应商写 `"direct"`；模型写 `"direct"` |
| 跟随全局 | 供应商写 `""`（跟随 Magpie 全局代理）；模型写 `"global"` |
| 分组（一级） | 选择一级「分组」后，插件核心为该分组开一个仅监听 `127.0.0.1` 的本地端口（`18300-18800` 自动分配），由核心自动使用该分组当前选中的节点 |
| 节点（二级） | 先选一级分组，再在二级下拉中选该分组下的具体节点；核心为该节点开本地端口并固定使用它。若要跟随分组当前节点，请改用「分组」选项 |

说明：
- 供应商级写入 `~/.config/magpie/providers.json` 的 `proxy` 字段；模型级写入 `~/.config/magpie/settings.json` 的 `modelProxies["<供应商ID>/<模型ID>"]`。Magpie 按需读取这两个文件，修改后立即生效，无需重启 Magpie。
- 写入前会记录原值到 `<插件数据目录>/routing.json`；在 Magpie 自带界面手动改过的条目会被识别为「自定义」，不会被强行覆盖，下次选择分流选项时以当时的值作为新的原值。
- 「分组 / 节点」绑定依赖本插件核心运行：核心停止或退出时，相关条目自动恢复为原值（标记为暂停），核心恢复后自动重新绑定；切换配置后若分组或节点不存在，同样回退为原值并提示缺失。
- 分组与节点名来自配置里的内联 `proxy-groups` / `proxies`；仅使用 `proxy-providers` 的配置无法预先确认，只能选择默认 / 直连 / 跟随全局。
- 在 Magpie 的「供应商」或模型编辑里手动设置的账号/Key 级代理会覆盖供应商级设置，这是 Magpie 自身的优先级。
- 「恢复全部默认」会把所有由本插件接管的供应商/模型条目恢复为接管前的原值。

## 参考来源与致谢

本项目是在已有开源工作基础上的移植与再开发，特此说明来源：

### 1. 直接改造自 dsh-flclash（GPL-3.0）
- 上游：`@local/dsh-flclash`（1.1.5-local.1），一个运行在 DeepSeek Harness 内的 FlClash 风格 mihomo 插件。
- 本插件的控制器 [lib/app.mjs](lib/app.mjs) 改编自上游 `host/app.js`，核心封装 [lib/mihomo.js](lib/mihomo.js) 改编自上游 `host/mihomo.js`。
- 随包转发的 `bin/mihomo`、`data/*`、[lib/js-yaml.mjs](lib/js-yaml.mjs)、`LICENSE` 与上游 dsh-flclash 中的对应文件逐字节一致。
- Magpie 宿主适配、代理接管（[lib/magpie-proxy.mjs](lib/magpie-proxy.mjs)、[index.mjs](index.mjs)）、FlClash 风格页面（`page/*`）、实时测速与概览页「当前节点」显示为本项目新增。

### 2. 第三方组件（详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）

| 组件 | 项目 | 许可 | 在本项目中的用途 |
|------|------|------|------------------|
| **FlClash** | https://github.com/chen08209/FlClash | GPL-3.0 | 功能模型（订阅配置、节点选择、延迟测速）与 GeoIP/GeoSite/ASN 数据文件 |
| **mihomo** | https://github.com/MetaCubeX/mihomo | GPL-3.0 | 内置代理核心 `bin/mihomo`（v1.19.33，macOS arm64） |
| **js-yaml** | https://github.com/nodeca/js-yaml | MIT | 解析导入的 Clash / Mihomo YAML 配置 |
| **规则/地理数据** | https://github.com/MetaCubeX/meta-rules-dat 、Loyalsoldier/v2ray-rules-dat、MaxMind ASN 等 | 各自许可 | `data/GeoIP.dat`、`GeoSite.dat`、`ASN.mmdb`、`geoip.metadb` |

### 3. 其他参考
- **Magpie 官方插件文档**（https://usemagpie.ai/docs/plugins）：参考了页面桥接协议（`_magpie/bridge.js`、`magpie.options.set({cmd,cmdId})`）、插件清单字段（`magpie.page.*`、`keepAlive`）以及 `magpie plugin add/on/off/options` 等 CLI 用法。
- **FlClash 的界面交互**：概览页单条「代理：当前节点」横幅、测速按钮的「测速中…」+ 旋转动画参考了 FlClash 的展示方式。
- 本插件的图标 [page/icon.svg](page/icon.svg) 为自绘 SVG，未使用 FlClash 的原始应用图标。

### 许可
- 本项目整体按 **GPL-3.0** 分发，完整文本见 [LICENSE](LICENSE)。
- 如果你分发本插件或其修改版，请保留 `LICENSE` 与 `THIRD-PARTY-NOTICES.md`，并同样以 GPL-3.0 开源。

## 说明
- 默认不修改 macOS 系统代理或 TUN 模式，只改 Magpie 自身的全局代理设置。
- 配置、节点、状态、密钥保存在 `~/.config/magpie/flclash-plugin/`，不会在页面里回显密钥/订阅链接以外的敏感字段。
