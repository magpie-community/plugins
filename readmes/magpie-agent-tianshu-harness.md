<div align="center">

<img src="https://raw.githubusercontent.com/LUMOGRESS/magpie-agent-Tianshu-harness/master/assets/hero-banner.jpg" alt="Magpie × Tianshu·Lyra Bridge" width="100%" />

# 天枢 Tianshu × Magpie 插件

**将天枢（Tianshu·Lyra 1.0+，兼容 v4.1.54+ / rivet harness）桌面端与 CLI 无缝桥接至 Magpie 网关**

*在 Magpie 中自由挑选模型 · 按订阅软件自动分渠道 · 原子同步与一键无损回滚*

<p>
  <a href="https://www.npmjs.com/package/magpie-agent-tianshu-harness">
    <img src="https://img.shields.io/npm/v/magpie-agent-tianshu-harness?color=4f7fff&label=npm&style=flat-square" alt="npm version" />
  </a>
  <img src="https://img.shields.io/badge/Tianshu-Lyra%201.0%2B%20%7C%204.1.54%2B-38bdf8?style=flat-square" alt="Tianshu Lyra 1.0+ | 4.1.54+" />
  <img src="https://img.shields.io/badge/Node-%E2%89%A5%2020-34d399?style=flat-square" alt="Node 20+" />
  <img src="https://img.shields.io/badge/Dependencies-0-818cf8?style=flat-square" alt="Zero Dependencies" />
  <a href="https://github.com/LUMOGRESS/magpie-agent-Tianshu-harness/blob/master/LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License" />
  </a>
</p>

[快速上手](#30-秒快速上手) · [核心能力](#核心能力一览) · [架构图解](#架构与同步原理) · [分渠道机制](#按订阅自动分渠道与无损回滚) · [排查工具](#诊断与运维命令) · [常见问题](#常见问题)

</div>

---

## 为什么需要双模块桥接？

天枢（自 **v4.1.54** 起并延续至 **Tianshu·Lyra 1.0+** 正式版）重构了多端数据目录结构（Windows 桌面端便携目录 `TianshuData\.rivet`、桌面端 `launcher.json` 与平台默认目录）、引入了 `provider-keys.json` 模型池缓存与凭据迁移机制，并强化了本地回环/私网地址安全策略。传统单文件写入插件在 Lyra 与 4.1.54+ 下会出现**路径不匹配、模型列表被旧缓存遮蔽、本地网关探测被拦截**等问题。

本插件基于 Magpie 官方双模块规范全新打造，**全面适配 Tianshu·Lyra 1.0+ 与 4.1.54+ 桌面端及 CLI**；按订阅软件拆分的 `*-magpie` 渠道与 Lyra 1.0 重做的「二级模型选择窗口」及模型服务商工作台天然契合，实现开箱即用的实时双向友好同步。

---

## 核心能力一览

| 能力维度 | 核心体验 |
| :--- | :--- |
| **全形态自动发现** | 同步覆盖 Windows 桌面便携模式 `TianshuData\.rivet`、macOS/Linux 桌面安装包探测、桌面端存储设置 `launcher.json`、`RIVET_HOME` 以及平台默认目录，**只装桌面端、没装 CLI 也能自动检出**。 |
| **保留选模型 + 按软件分渠道 + 原生设置** | 在 Magpie **Agents** 页和 `magpie tianshu <model>` 均可直接选模型，并可在原生设置抽屉中切换分渠道/合并单渠道、排除前缀与自定义目录；默认按订阅前缀拆分为独立 `*-magpie` 渠道（支持中文前缀独立哈希隔离），绝不抢占用户手配的 `magpie` 键。 |
| **彻底解决缓存遮蔽与私网拦截** | 联动刷新 `config.json` 与 `provider-keys.json`，严格保证 `provider.name === key` 并自动为本地回环 / 局域网网关注入 `endpointNetworkPolicy`；完整收敛 `apiKey -> keyRef` 凭据迁移与网关密钥轮换，不触发死循环重写。 |
| **完整多模态元数据 + 原子无损回滚** | 透传上下文窗口、钳制后 `maxTokens`、视觉 / 视频 / 生图（`supportsVision` / `supportsVideo` / `supportsImageGen`）、推理档位与每百万 token 定价；支持断电恢复日志、跨进程锁重试与一键体检 `doctor`；取消接入或停用插件时无损恢复原有配置。 |

---

## 架构与同步原理

插件由 **moejs 沙盒入口（`tianshu.agent.js`）** 与 **Magpie Bun 伴生桥接（`index.mjs` + `bridge.mjs`）** 协同工作：

<p align="center">
  <img src="https://raw.githubusercontent.com/LUMOGRESS/magpie-agent-Tianshu-harness/master/assets/architecture.svg" alt="双模块实时桥接架构图" width="100%" />
</p>

1. **意图采集**：在 Magpie 选中或切换模型时，`tianshu.agent.js` 将网关地址、密钥、模型清单与选中模型写入 `~/.config/magpie-tianshu/connection.json`。
2. **多根原子同步**：Magpie 内置的伴生桥接实时监听该控制文件，自动发现所有活跃的天枢（Lyra / 4.1.54+）数据根并原子写入 `config.json`，同时清理陈旧的托管 `provider-keys.json` 快照，让天枢热加载立即可见最新模型。
3. **迁移零循环**：天枢加载后会将内联 `apiKey` 自动加密迁移至 `secrets.json`（改写为 `keyRef`）并重建 `provider-keys.json`；桥接层识别该收敛状态后保持 `up_to_date`，不再重复覆写磁盘。

---

## 按订阅自动分渠道与无损回滚

Magpie 聚合的多个订阅源会按模型前缀自动归类到独立渠道，同时完整守护你在天枢里维护的所有自有供应商与个性化配置：

<p align="center">
  <img src="https://raw.githubusercontent.com/LUMOGRESS/magpie-agent-Tianshu-harness/master/assets/channel-sync.svg" alt="按订阅分渠道与无损还原示意图" width="100%" />
</p>

| Magpie 中的模型示例 | 写入天枢的渠道键 | 说明 |
| :--- | :--- | :--- |
| `provider-a/model-pro` | `provider-a-magpie` | 按首个 `/` 前的订阅前缀规范化生成 |
| `provider-b/model-fast` | `provider-b-magpie` | 各订阅独立分组，在天枢设置页一目了然 |
| `中文分组/model-1` | `ch-<hash8>-magpie` | 纯非 ASCII 前缀生成稳定 ASCII 哈希渠道键，互不混淆 |
| `auto/default` / 无前缀模型 | `auto-magpie` | 统一归入自动路由分组（设为 `MAGPIE_TIANSHU_CHANNEL_MODE=single` 时全部合并至此） |
| 你手配的 `custom-api` / `magpie` / `preset-x: null` | **原样保留** | 绝不占用 `magpie` 键，不覆盖自有供应商、不复活已删除的预设墓碑 |

---

## 30 秒快速上手

### 1. 安装插件

确认已安装 **Magpie** 与 **天枢（Tianshu·Lyra 1.0+ 或 4.1.54+ 桌面端/CLI）**，运行：

```bash
magpie plugin add magpie-agent-tianshu-harness
```

### 2. 在 Magpie 中选定模型

- **图形界面**：打开 Magpie → 左侧 **Agents** 页 → 找到 **天枢 Tianshu** → 选择任意模型即可自动同步。
- **命令行**：

```bash
magpie models tianshu                  # 查看当前可选模型清单
magpie tianshu provider-a/model-pro    # 选定默认模型并同步到天枢全部数据根
magpie tianshu                         # 查看当前绑定状态
magpie tianshu default                 # 断开接入并无损恢复天枢原有配置（也可用 rivet / tianshu-lyra 别名）
```

### 3. 在天枢中使用

保持 Magpie 运行；在天枢桌面端打开「**设置 → 供应商**」或重新展开模型选择器，即可立即看到最新同步的 `*-magpie` 渠道与默认模型（无需重启天枢后端，新开会话即刻生效）。

---

## 数据目录发现优先级

插件统一复刻 **Tianshu·Lyra 1.0+ / 4.1.54+** 的配置定位顺序，同时兼容多安装并存：

| 优先级 | 来源 | 典型路径 |
| :---: | :--- | :--- |
| **1** | 插件显式覆写 | 环境变量 `MAGPIE_TIANSHU_CONFIG` / `MAGPIE_TIANSHU_HOMES` > Magpie 界面设置 `custom-homes`（支持多路径分隔） |
| **2** | 天枢环境变量 | `RIVET_CONFIG_PATH` / `RIVET_HOME` |
| **3** | 桌面端安装包自动发现 | Windows 便携 `<安装目录>\TianshuData\.rivet`（含中英文注册表扫描，排除受限 `Program Files`）；macOS `Tianshu.app` / `Tianshu-Lyra.app`；Linux 桌面二进制 / AppImage / `.desktop` / Flatpak |
| **4** | 桌面端存储设置 | `app.tianshu.desktop/launcher.json` 中配置的 `rivetHome` |
| **5** | 平台默认目录 | Windows：`%LOCALAPPDATA%\.rivet` · macOS / Linux：`~/.rivet` |

<details>
<summary><strong>点击展开：写入天枢 <code>config.json</code> 的标准结构示例</strong></summary>

```json
{
  "provider": {
    "default": "provider-a-magpie",
    "providers": {
      "auto-magpie": {
        "name": "auto-magpie",
        "baseUrl": "http://127.0.0.1:4321/v1",
        "endpointNetworkPolicy": {
          "origin": "http://127.0.0.1:4321",
          "allowPrivateNetwork": true
        },
        "protocol": "openai",
        "apiKey": "<magpie-gateway-key>",
        "models": [
          {
            "id": "auto/default",
            "contextWindow": 1048576,
            "maxTokens": 65536
          }
        ],
        "userSaved": true
      },
      "provider-a-magpie": {
        "name": "provider-a-magpie",
        "baseUrl": "http://127.0.0.1:4321/v1",
        "endpointNetworkPolicy": {
          "origin": "http://127.0.0.1:4321",
          "allowPrivateNetwork": true
        },
        "protocol": "openai",
        "apiKey": "<magpie-gateway-key>",
        "capabilities": {
          "effortFormat": "reasoning_effort",
          "reasoningSplit": true
        },
        "models": [
          {
            "id": "provider-a/model-pro",
            "contextWindow": 262144,
            "maxTokens": 65536,
            "supportsVision": true,
            "capabilities": {
              "effortFormat": "reasoning_effort",
              "effortLevels": ["low", "medium", "high"],
              "reasoningSplit": true
            }
          }
        ],
        "userSaved": true
      }
    }
  },
  "agent": {
    "defaultModel": "provider-a-magpie:provider-a/model-pro"
  }
}
```

</details>

---

## 诊断与运维命令

随包附带零密钥泄露的 `magpie-tianshu` 命令行工具，便于随时查看多端同步状态：

```bash
magpie-tianshu status                 # 只读查看检出的数据根、文件状态与当前托管渠道
magpie-tianshu doctor                 # 一键体检（数据根权限、缓存漂移、网关可达性与冲突插件，零密钥输出）
magpie-tianshu doctor --json          # 输出结构化 JSON 诊断结果（可附加 --no-network 跳过端口探测）
magpie-tianshu sync                   # 手动立即执行一次全目标同步
magpie-tianshu restore                # 强制移除托管渠道并恢复天枢原配置（离线清理）
magpie-tianshu restore --disconnect   # 恢复天枢原配置并同时断开 connection.json（防止运行中的 Magpie 重新写回）
```

### 原生界面设置与环境变量策略

在 **Magpie `0.1.51xx+`** 中，可直接打开 **Agents → 天枢 Tianshu → Settings** 图形化调整以下选项（也支持 CLI `magpie tianshu <key>`），无需手动配置环境变量；所有设置由 Magpie 原生保留（跨连接/同步/断开与 `magpie-tianshu restore --disconnect` 均不丢失）。若同时配置了对应环境变量，**显式环境变量优先级高于界面设置**（旧版 Magpie 会自动忽略 `agent.settings`，继续通过环境变量正常工作）：

| Magpie 界面设置 (`key`) | 对应环境变量（优先） | 说明 |
| :--- | :--- | :--- |
| `channel-mode`（天枢渠道拆分方式） | `MAGPIE_TIANSHU_CHANNEL_MODE` | 默认 `split`（按订阅自动分渠道）；设为 `single` 时将所有模型合并至单一 `auto-magpie` 渠道 |
| `exclude-prefixes`（排除订阅前缀，高级） | `MAGPIE_TIANSHU_EXCLUDE_PREFIXES` | 逗号分隔的订阅前缀黑名单（如 `beta,lab`），排除不想同步进天枢的分组（显式选中的默认模型仍会保留） |
| `custom-homes`（自定义天枢 `.rivet` 目录，高级） | `MAGPIE_TIANSHU_HOMES` / `MAGPIE_TIANSHU_CONFIG` | 显式指定一个或多个便携版/自定义 `.rivet` 目录（Windows 用 `;` 分隔，macOS/Linux 用 `:` 分隔），留空则自动发现 |

---

## 常见问题

- **为什么在天枢里切换了自己的内置模型，Magpie 后台刷新目录时没有把我改回去？**
  当你在 Magpie 中没有更换选中模型、仅发生订阅模型列表增删时，桥接会尊重你在天枢内手动切换的模型（除非你所选的托管模型已从 Magpie 下线）。
- **绿色便携版解压在非标准盘符下检测不到怎么办？**
  可在 Magpie 的 **Agents → 天枢 Tianshu → Settings → 高级 → 自定义天枢 `.rivet` 目录**中直接填入 `<自定义安装目录>\TianshuData\.rivet`，或设置环境变量 `MAGPIE_TIANSHU_HOMES` / `RIVET_HOME`，插件会优先同步该路径。
- **卸载插件或 Magpie 异常强退后如何彻底清理？**
  推荐在卸载或停用插件前先执行一次 `magpie tianshu default` 让桥接自动无损还原；若进程被强制终止导致残留，可随时运行 `magpie-tianshu restore --disconnect` 彻底清理托管渠道并断开连接意图。
- **能否与其他天枢 Magpie 插件同时安装？**
  不能。所有天枢插件共用 Agent ID `tianshu`，请在同一台机器上仅保留一个天枢插件。

---

## 开发与校验

```bash
npm run check   # 全模块语法校验
npm test        # 运行单元、多根生命周期集成与契约测试（Node >= 20）
```

## 许可与致谢

本项目采用 [MIT](https://github.com/LUMOGRESS/magpie-agent-Tianshu-harness/blob/master/LICENSE) 开源协议。应用图标源自 [Tianshu-harness](https://github.com/huiliyi37/Tianshu-harness)（`docs/brand/assets/app-icon.svg`），详见 [NOTICE](https://github.com/LUMOGRESS/magpie-agent-Tianshu-harness/blob/master/NOTICE)。
