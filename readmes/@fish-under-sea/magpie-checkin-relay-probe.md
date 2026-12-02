<div align="center">

# magpie-checkin-relay-probe

<p>
  <a href="README.md"><b>简体中文</b></a> · <a href="README.en.md">English</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Status-On--Demand%20%7C%20%E6%8C%89%E9%9C%80%E7%BB%B4%E6%8A%A4-d29922?style=flat-square" alt="Status: On-Demand" />
  <img src="https://img.shields.io/badge/Version-v1.2.2-1f6feb?style=flat-square" alt="Version v1.2.2" />
  <img src="https://img.shields.io/badge/Magpie-2.4.0%2B-339933?style=flat-square" alt="Magpie 2.4.0+" />
  <img src="https://img.shields.io/badge/License-MIT-6e7681?style=flat-square" alt="License MIT" />
</p>

<p><b>签到 &amp; 探针 · Magpie 页面插件合一包</b><br/>
页内双标签切换：左边多厂商每日签到面板，右边中转站行为指纹探针，由独立 npm 包维护并随 Magpie 自动更新。</p>

</div>

> [!NOTE]
> **维护状态：按需维护（On-Demand）** — 本项目功能已趋稳定，按需修复缺陷或接纳社区 PR，不保证高频迭代。核心主力项目请见 [Fish-under-sea 主页](https://github.com/Fish-under-sea)。

---

## ✨ 两页功能一览

本包（`@fish-under-sea/magpie-checkin-relay-probe`）将原内置的「签到」与「中转站探针」两个页面插件收拢为一个包，保留两页原始代码、图标与样式，仅在外层增加一层标签切换壳与桥转发：

| 页面 | 功能说明 | 宿主读取 / 调用 |
| :--- | :--- | :--- |
| **签到** | 展示各厂商账号、今日积分与连签天数；支持按厂商/账号开关、手动触发签到，以及「预装插件美化」设置 | 读 `checkin:state`；调用 `checkin:set-provider`、`checkin:set-account`、`checkin:run`、`checkin:refresh`、`brand:status`、`brand:set` |
| **中转站探针** | 填写中转站 Base URL 与 Key，由 Magpie 本体发出三组行为指纹探针（签名重放、计数对账、跨代 tokenizer），输出三档结论 | 调用 `relay:view`、`relay:save`、`relay:start`、`relay:status`、`relay:stop`、`magpie:open-external` |

- **今日积分口径**：商汤小浣熊按厂商实际发放口径每个账号固定显示 **400 分**（站内展示值常见 150 上下，见 `page/checkin/view.js` 的 `DAILY_FIXED`）；其余厂商读取 `checkin:state` 返回值，未返回则显示「未告知」。
- **零直连沙箱**：宿主给页面帧施加 `connect-src 'none'` CSP，页面自身不联网，所有操作均经 `magpie.call` 交由 Magpie 本体执行。

---

## 🪟 液态玻璃适配（Magpie 2.4.0+）

两张子页与外层切换壳均已接入 Magpie 2.4.0 起的插件页液态玻璃钩子（`docs/developers/liquid-glass-hooks.md`）：

- 底色与模糊分别跟随 `--magpie-glass-<region>-fill` 与 `--magpie-glass-<region>-blur`，`html[data-magpie-glass]` 标识宿主已开启玻璃；变量与属性由各自的 `_magpie/bridge.js` 注入，子帧经外层壳转发获取。
- 卡片（`.vendor` / `.look` / `.card`）、壳底与标签栏使用 **content** 区域，按钮与开关使用 **control** 区域；子帧 `html`/`body` 保持透明，避免双层叠加。
- `fill=0` 时保留 1px 渐变高光边；玻璃关闭、旧宿主、`backdrop-filter` 不可用或开启 `prefers-reduced-transparency` / `forced-colors` 时自动回退为原有实色底。

---

## 🧩 结构与双帧架构

```text
page/
├── index.html      标签栏 + 两个子帧
├── app.js          标签切换、懒加载与桥转发入口
├── relay.js        子帧 ↔ Magpie 宿主窗口消息转发（纯逻辑，可单测）
├── style.css       标签栏与帧布局，颜色全部取 --magpie-*
├── icon.png / svg  侧边栏与插件列表图标
├── checkin/        签到页（原样保留）
└── relay/          中转站探针页（原样保留）
```

两页脚本均以独立文档编写（全局 ID、独立样式表），直接合并到同一文档会产生 ID 与样式冲突，因此各自运行在独立 `<iframe>` 中。子帧内的 `_magpie/bridge.js` 与 `parent` 通信，由 `relay.js` 重写消息 ID 后转发给 Magpie 窗口并在回程还原；主题与可见性事件同步广播至双帧，`size` 与 `error` 各自按原样处理。

---

## 📦 宿主前置条件与安装

### 宿主前置条件（FISH Dock 内置 Magpie `v0.1.3140+fish.24` 起）

1. 页面帧 CSP 的 `frame-src` 放行插件自身页面目录，允许加载两个子帧。
2. `_magpie/bridge.js` 在页面目录任意子路径深度均可访问（如 `checkin/`、`relay/`）。
3. `magpie.calls` 中的 12 个调用均在宿主 `PageCalls` 白名单内（`checkin:*` 5 条、`relay:*` 5 条、`brand:*` 2 条、`magpie:open-external`）。

### 安装方式

- **Magpie 插件页**：添加插件，填写 `@fish-under-sea/magpie-checkin-relay-probe`。
- **FISH Dock 内置**：Dock 仅向 Magpie 的 `plugins.json` 写入 `@fish-under-sea/magpie-checkin-relay-probe@latest`，首装与后续升级由 Magpie 自身插件更新循环按 npm spec 自动拉取，无需等待 Dock 发版。

---

## 🧪 测试

```bash
node --test --test-isolation=none "test/*.test.mjs"
node --test --test-isolation=none "page/relay/app.test.mjs"
```

- `test/relay.test.mjs`：外层壳消息转发单测
- `test/checkin-view.test.mjs`：签到页视图单测
- `page/relay/app.test.mjs`：中转站探针页单测

---

## 📄 许可证

[MIT](LICENSE) — 页面代码与图标源自 FISH Dock 的 Magpie 内置件（同为本仓作者作品）。
