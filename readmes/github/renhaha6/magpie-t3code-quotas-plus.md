# magpie-t3code-quotas-plus

> **来源说明与致谢**
> 本项目基于 [`uiuing/magpie-t3code-quotas`](https://github.com/uiuing/magpie-t3code-quotas)（MIT License）进行二次开发与增强；其中“将 T3 Code 非原生白名单厂商透传到 T3 Code 用量面板”的思路参考了 [`8liang/magpie-t3code-hub`](https://github.com/8liang/magpie-t3code-hub)（MIT License）。完整保留原作者版权声明与 MIT 许可证，感谢两位作者的开源贡献！

极简的 **Magpie 插件**，让你在 **T3 Code 的 `Usage → Limits` 与对话右上角侧栏（Thread Details）** 里直接查看 Magpie 全部账号（含 Codex、Claude、Antigravity、远程 Magpie 与非原生厂商）的剩余额度与多账号汇总。

- **零改源码**：不改 Magpie 本体，也不改 T3 Code 本体，纯薄适配层。
- **零第三方依赖**：纯 ES Modules + Node/Bun 内置 API。
- **装完自动接入**：自动写入 `~/.t3/userdata/settings.json`（兼容 `$T3CODE_HOME`），T3 Code 自动热加载，无需手动填表；并正确识别 T3 Code 对密钥的加密脱敏（`••••••`），重启不再反复要求重新同步。
- **安全隔离**：首次启动自动生成高熵随机连接密钥；仅监听 `127.0.0.1`、严格校验 `Host` 头防 DNS rebinding，控制页接口校验每次启动生成的随机 `X-UI-Token`，绝不触碰任何 OAuth Token。

---

## 本版本新增与改进（v0.5.0）

1. **打通对话右上角侧栏（Thread Details）各家订阅额度显示 + 独立分区卡片**
   - 解决使用 Magpie 网关（`3425`）时因端口与 Hub 不一致导致 T3 Code 右上角 `Codex` / `Claude` 订阅额度显示 `Unavailable` 的问题：通过 T3 Code 官方 `HttpQuotaResponse v1`（`kind: "http"`）按需生成有序独立卡片（**`Codex` → `Claude` → `Antigravity` → `Grok` → `Magpie`**），自动跳过无账号的空卡片，彻底杜绝空列表告警与重复展示。
   - **支持全实例自由绑定**：无论是原生厂商（多 `Antigravity` 实例、`Codex`、`Claude`）还是非原生厂商（如用 `Devin · RAM` 跑 Claude、用 `WorkBuddy` 跑 Codebuddy Code），均可在控制页一键下拉绑定到对应的 T3 Code 实例，在对话右上角实时显示剩余额度进度条；多账号同实例（如多个 `ram/codex` Team 账号）在智能/合并模式下自动池化为单条进度条，清爽不堆叠。
2. **修复远程 Magpie 供应商（`<remote>/<provider>`）无法显示的问题**
   - 自动解析带远程前缀的供应商（如 `ram/codex`、`ram/claude`、`ram/agy-cli`、`ram/grok`），剥离前缀后归入对应的 T3 Code 分组，同时保留来源标识（如 `来自 RAM`），与本地同名账号清晰区分、不撞 Key。
3. **支持将其他非原生厂商透传到 T3 Code，并可自由选择显示方式**
   - 可将 **WorkBuddy、Qoder CN、MClaw、Devin** 等 T3 Code 原生白名单之外的厂商额度一并展示到 T3 Code（自动跳过报错与无限额条目），并在 Magpie 左侧栏控制页的「其他厂商」卡片右上角 /「高级设置」中实时切换承载方式：
     - **HTTP 独立卡片（默认推荐）**：走 T3 Code 官方 `kind: "http"` 源，排在原生厂商卡片下方，每个账号保留全部窗口，并支持绑定到任意 T3 实例右上角。
     - **借用 Grok / Claude 分组** 或 **不透传**：按需随时切换。
4. **支持在 T3 Code 中直接明文显示完整账号名（默认开启）**
   - 新增「高级设置 → 在 T3 中明文显示账号名」开关，移动端与桌面端均可直接看清完整账号与厂商名称。

---

## 安装方式

### 在 Magpie 中安装（推荐）

打开 Magpie → **Plugins（插件）** 搜索 **`T3 Code 额度 Plus`**（或 `magpie-t3code-quotas-plus`）直接安装，也可终端执行：

```sh
magpie plugin add github:renhaha6/magpie-t3code-quotas-plus
```

安装开启后：
- 插件自动随 Magpie 启动并写入 T3 Code 配置，直接去 T3 Code 按 `⌘U`（`Usage → Limits`）或查看对话右上角详情卡片即可。
- Magpie 左侧栏会出现 **「T3 Code 额度 Plus」** 控制页，所有预设、勾选与侧栏实例绑定立即生效。

### 独立命令行运行（可选）

```sh
bun serve.mjs
# 或
node serve.mjs
```

支持环境变量：`PORT`、`MANAGEMENT_KEY`、`MAGPIE_ADDR` / `MAGPIE_URL`、`MAGPIE_API_KEY`、`KEPT_ONLY`。

---

## 本地测试

```sh
bun test
# 或
node --test
```

## 致谢与许可（License）

- 原项目：[uiuing/magpie-t3code-quotas](https://github.com/uiuing/magpie-t3code-quotas)（`Copyright (c) 2026 uiuing`，MIT License）
- 非原生厂商透传思路参考：[8liang/magpie-t3code-hub](https://github.com/8liang/magpie-t3code-hub)（MIT License）

本项目继续沿用 **MIT License**，详见 [LICENSE](./LICENSE)。
