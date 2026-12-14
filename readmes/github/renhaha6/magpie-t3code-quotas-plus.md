# magpie-t3code-quotas-plus

极简的 **Magpie 插件**，让你在 **T3 Code 的 `Usage → Limits` 与对话右上角侧栏（Thread Details）** 里直接查看 Magpie 全部账号（含 Codex、Claude、Antigravity、远程 Magpie 与非原生厂商）的剩余额度与多账号汇总。

## 核心特性

- **开箱即用，零侵入**：不改 Magpie 本体，也不改 T3 Code 本体；零第三方依赖（纯 ES Modules + Node/Bun 内置 API），首次启动自动写入 `~/.t3/userdata/settings.json`（兼容 `$T3CODE_HOME`）并热加载，正确识别 T3 Code 的密钥脱敏标记（`••••••`）。
- **主面板彩色进度条 + 右上角侧栏同步**：
  - `Usage → Limits` 保留 T3 Code 原生彩色分段进度条，并按需生成有序独立卡片（`Codex` → `Claude` → `Antigravity` → `Grok` → `Magpie`），自动跳过无账号的空源。
  - 完整适配 T3 Code 新版可折叠侧栏卡片：短标签（`Session` / `Weekly` / `Monthly`）两列并排显示、窗口按核心周期排序、提前附带 `windowDurationMins`，同实例多账号（支持跨套餐如 Plus + Team）自动加权合并为单组汇总。
- **智能避让原生 Antigravity**：自动识别 T3 Code 中已开启原生额度读取的 Antigravity 实例，默认不再重复绑定侧栏，避免叠加两份卡片；未在 T3 登录的额外账号仍可独立展示。
- **全实例自由绑定与非原生厂商支持**：
  - 自动解析远程 Magpie 供应商（`<remote>/<provider>`，如 `ram/codex`、`ram/claude`），保留来源标识不撞 Key。
  - 支持将 **WorkBuddy、Qoder CN、MClaw、Devin** 等非原生厂商透传到 T3 Code（可选 HTTP 独立卡片、借用 Grok / Claude 分组或不透传），并可在控制页一键绑定到任意 T3 实例右上角（如将 `Devin · RAM` 绑到 Claude、将 `WorkBuddy` 绑到 Codebuddy Code）。
- **灵活筛选、明文显示与安全隔离**：
  - 支持按厂商 / 套餐 / 账号三级筛选，支持智能合并、合并、逐个、仅在用四种模式，以及明文显示完整账号名。
  - 仅监听 `127.0.0.1`，随机生成高熵管理密钥与每次启动的 `X-UI-Token`，严格校验 `Host` 头，绝不触碰任何 OAuth Token；滚动更新端口占用时后台自动接管。

---

## 安装与用法

### 1. 在 Magpie 中安装（推荐）

打开 Magpie → **Plugins（插件）** 搜索 **`T3 Code 额度 Plus`**（或 `magpie-t3code-quotas-plus`）安装，或在终端执行：

```sh
magpie plugin add github:renhaha6/magpie-t3code-quotas-plus
```

启用后：
- 插件会随 Magpie 自动启动并写入 T3 Code 配置，直接在 T3 Code 按 `⌘U`（`Usage → Limits`）或查看对话右上角侧栏即可。
- 在 Magpie 左侧栏打开 **「T3 Code 额度 Plus」** 控制页，可实时调整显示模式、勾选同步账号、配置各账号的右上角侧栏实例绑定与非原生厂商显示方式。

### 2. 独立命令行运行（可选）

```sh
bun serve.mjs
# 或
node serve.mjs
```

支持环境变量：`PORT`、`MANAGEMENT_KEY`、`MAGPIE_ADDR` / `MAGPIE_URL`、`MAGPIE_API_KEY`、`KEPT_ONLY`。

### 3. 本地测试

```sh
bun test
# 或
node --test
```

---

## 致谢与开源许可

本项目基于 [`uiuing/magpie-t3code-quotas`](https://github.com/uiuing/magpie-t3code-quotas)（`Copyright (c) 2026 uiuing`，MIT License）进行二次开发与增强；其中「将 T3 Code 非原生白名单厂商透传到 T3 Code 用量面板」的思路参考了 [`8liang/magpie-t3code-hub`](https://github.com/8liang/magpie-t3code-hub)（MIT License）。完整保留原作者版权声明与许可证，感谢两位作者的开源贡献！

本项目沿用 **MIT License**，详见 [LICENSE](./LICENSE)。
