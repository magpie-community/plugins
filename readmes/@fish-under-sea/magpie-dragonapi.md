<div align="center">

# magpie-dragonapi

<p>
  <a href="README.md"><b>简体中文</b></a> · <a href="README.en.md">English</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Status-On--Demand%20%7C%20%E6%8C%89%E9%9C%80%E7%BB%B4%E6%8A%A4-d29922?style=flat-square" alt="Status: On-Demand" />
  <img src="https://img.shields.io/badge/Version-v2.1.5-1f6feb?style=flat-square" alt="Version v2.1.5" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/License-MIT-6e7681?style=flat-square" alt="License MIT" />
</p>

<p><b>DragonAPI in Magpie：供应商插件、模型广场、余额用量看板与分组密钥管理</b><br/>
把 <a href="https://newapi.dragon3api.com/">DragonAPI</a> 接入 Magpie，提供只读模型广场与用量看板，外加按分组自动建钥匙的本地控制台。</p>

</div>

> [!NOTE]
> **维护状态：按需维护（On-Demand）** — 本项目功能已趋稳定，按需修复缺陷或接纳社区 PR，不保证高频迭代。核心主力项目请见 [Fish-under-sea 主页](https://github.com/Fish-under-sea)。

---

## ✨ 插件定位与架构

本包版本 **2.1.5**（npm：`@fish-under-sea/magpie-dragonapi`）。专注供应商插件 + 只读看板 + 密钥管理，不做「页面内点充值」。同时承载两种身份：

| 身份 | 作用 |
| :--- | :--- |
| **供应商插件** | 将站点 `/api/pricing` 目录折算为 Magpie 模型表；`sk-` 钥匙直接读取余额与逐条用量；视频模型走 Magpie `/v1/videos` 三件套 |
| **页面插件 + 本地服务** | Magpie 插件页处于 `connect-src 'none'` 沙箱无法直发网络请求，插件启动仅监听 `127.0.0.1` 的本地 HTTP 服务（默认端口 `3517`），由页面跳转加载完整界面 |

> [!TIP]
> **为什么不照抄 NearToken？**
> 1. **无设备授权**：DragonAPI 无 `/api/dsh/device/*` 私有端点且登录需过人机校验，PAT 只能在浏览器会话中创建。
> 2. **分组绑定在钥匙上**：DragonAPI 不识别 `x-neartoken-group` 请求头，而是 `TokenAuth` 内 `userGroup = tokenGroup`，一把钥匙固定对应一个分组。
>
> 因此本插件采用 **「分组 = 账号」** 设计：每个分组一把钥匙、在 Magpie 中表现为独立账号，由宿主 `AccountServes` 自动路由；登录即贴钥匙，或用 PAT 让插件替你按分组建钥匙。

---

## 🚀 安装与三步接入

已发布至 [npm](https://www.npmjs.com/package/@fish-under-sea/magpie-dragonapi) 与 [GitHub Releases](https://github.com/Fish-under-sea/magpie-dragonapi/releases)：

| 方式 | 操作 |
| :--- | :--- |
| **Discover（推荐）** | 打开 Magpie → Discover → Unofficial，找到 **DragonAPI** 卡片点击安装 |
| **命令行** | `magpie plugin add @fish-under-sea/magpie-dragonapi` |
| **离线包** | 从 [Releases](https://github.com/Fish-under-sea/magpie-dragonapi/releases) 下载 `fish-under-sea-magpie-dragonapi-<版本>.tgz`，解包后执行 `magpie plugin add <目录>` |

装好后，`Settings → Plugins` 出现 **DragonAPI** 页面入口，供应商列表出现 **DragonAPI**。不配凭据也可浏览模型广场（目录来自公开 `/api/pricing`）。

### 三步接入账号

1. **在站点建钥匙**：前往 [控制台 → API 密钥](https://newapi.dragon3api.com/console) 新建密钥，选定**分组**（决定可用模型与倍率），复制 `sk-` 密钥。
2. **在 Magpie 添加账号**：打开供应商列表里的 **DragonAPI** →「添加账号」，任选其一：
   - **DragonAPI API Key**：直接粘贴 `sk-…`（一把钥匙对应一个分组）。
   - **用访问令牌按分组自动建钥匙**：需先在插件页面填入 PAT，选好分组后由插件调用站点 API 自动创建并绑定账号。
3. **多分组接入**：需要多个分组时重复第 2 步，每个账号仅挂载对应分组的模型。

---

## 🔑 访问令牌（PAT）

建钥匙、查钥匙列表、看账户钱包与用量流水均需在浏览器中创建 `nap-` 访问令牌（旧版令牌已停用，返回 `ACCESS_TOKEN_LEGACY_RETIRED`）：

1. 登录控制台 → 头像 → **安全** → **访问令牌** → 新建。
2. 勾选所需权限：
   - `profile:read` — 读取账户资料、钱包余额与可用分组（**建钥匙必填**）
   - `api_key:read` — 读取钥匙列表
   - `api_key:write` — 创建 / 删除钥匙
   - `api_key:reveal` — 查看钥匙完整明文
   - `usage:read` — 读取账户级用量流水
   - `wallet:read` — 读取订阅、套餐与邀请（只读展示）
3. 复制 `nap-` 令牌并粘贴到插件页「访问令牌」标签页。

### 本地存储与探测策略

- PAT 以 `0600` 权限明文保存在 `<magpie 配置目录>/dragonapi-state.json`；**不保存任何 `sk-` 钥匙明文**（由 Magpie 的 `plugin-auth.json` 保管）。
- 保存 PAT 时并行探测四个只读端点（账户资料 / 钥匙列表 / 用量 / 订阅，单次超时 12 秒）：
  - 四端点均返回 `401/403`：拒收并说明是权限不足还是令牌失效。
  - 部分可用：正常保存并提示缺失 scope 及受影响功能。
  - 站点不可达或遇验证页：保存并标记「未验证」，稍后可手动刷新确认。
  - 状态文件写入失败：直接报错并给出路径，避免重启后静默丢失。

---

## 🖥️ 界面功能与液态玻璃

页面含四个标签页（账户概览 / 模型广场 / 使用日志 / 访问令牌），页头、标签栏与页脚固定，内容区独立滚动：

| 模块 | 内容说明 |
| :--- | :--- |
| **模型广场** | 左侧按 14 个分组（带倍率与数量）与 11 家厂商（带品牌图标）筛选，右侧搜索与类型分段。**一卡一模型**，展开呈现该模型所属全部分组与跨分组价格区间（如 `\$0.12–0.32/M`）；纯只读展示，不设伪开关、不伪造健康度 |
| **模型详情** | 居中弹窗依次展示价签、概览、中文释义计费方式（解析 `p/c/cr` 与 `service_tier`）、各档实际单价、按用量单价与**按分组横向比价**（当前分组高亮），原文计费表达式收于折叠块 |
| **账户概览** | 账户卡（钱包余额、已用、绑定状态）、日/周/月消耗柱状图与分模型费用、只读**订阅套餐**（我的订阅、到期/重置与额度进度，需 `wallet:read`）、**推荐计划**（待确认/总收入/邀请链接与转入余额）、**API 密钥**表格与居中「+ 创建 API 密钥」弹窗 |
| **使用日志** | 按日/周/月及模型名/分组/类型/令牌名/请求 ID 筛选；统计条带隐私遮罩；9 列明细（时间、分组、模型、费用、请求体大小、流式吞吐、Token/缓存、首字·耗时、详情），支持分页与「载入更多」（明确标注仅拉取最近一批，非全量账单） |
| **访问令牌** | 录入/清除 PAT、权限说明、实测 scope 状态及健康诊断记录 |

- **仅填 PAT 也可看账户数据**：有 PAT 时默认仅统计账户日志，不叠加绑定钥匙日志；钱包余额与钥匙额度分开展示不求和。
- **演示模式**：访问 URL 追加 `?demo` 可用虚拟数据填满四页（含不限量、取消、到期、超额等订阅样例）。
- **液态玻璃（Magpie 2.4.0+）**：`page/boot.js` 透传宿主 `_magpie/bridge.js` 与玻璃快照，`ui/host.js` 重连 `magpie.glass` / `onGlass`，`ui/style.css` 原样使用 `--magpie-glass-<region>-fill/-blur` 与 `data-magpie-glass` 材质（选中分组/分类的介绍卡同享玻璃材质；关闭玻璃、旧宿主或开启「减少透明度」时平滑回退实色底；深浅色按 `--bg` 实际亮度判断并在对比度低于 3 时自动修正字色）。

---

## 💰 计费折算与已知限制

站点存在两类计费，插件分别解析，**算不准直接标「价格未知」，不编造数字**：

| 计费方式 | 折算逻辑 | 可信度 |
| :--- | :--- | :--- |
| 倍率计费 | `模型倍率 × 分组倍率 × 2` 美元/百万 Token | 准确 |
| 表达式计费（对话） | 从 `billing_expr` 提取 `tier(...)` 中的 `p` / `c` / `cr` / `cc` 系数 | 准确（多档时标明档位） |
| 表达式计费（视频） | 提取 `u("seconds")` / `u("resolution")` 单价并给区间 | 区间价，以控制台为准 |
| 无法解析 / `auto` 分组 | 显示「价格未知」并附原因（`auto` 视命中通道而定） | — |

### 已知限制

| 限制 | 原因与影响 |
| :--- | :--- |
| 页面内不能直接绑定账号 | 沙箱无法写 Magpie 账号表；通过「添加账号」的第二条登录方式合并「建钥匙 + 绑定」 |
| 无设备授权 / 一钥匙一分组 | 站点机制限制；多分组需对应多个 Magpie 账号 |
| 视频按秒计费仅给区间 | 随分辨率与规格变化，实际扣费以控制台为准 |
| `priceRate` 未验证 | 站点前端充值价系数未在无登录态下验证，单价可能差整体系数；流水实扣不受影响 |
| 独立服务读不到绑定钥匙明文 | 钥匙仅存插件进程内存；钥匙额度显示「—」，PAT 账户钱包与用量仍可用 |

---

## 🛠️ 独立启动与本地开发

### 独立启动本地服务

```powershell
node serve.mjs
```

在 `127.0.0.1:3517` 启动相同服务（若插件已运行会提示退出而不抢端口）。

### 测试与实时预览

```bash
# 运行单元测试（以 证据-站点定价快照-2026-11-10.json 为真实夹具）
node --test "tests/*.test.mjs"

# 本地热刷新预览（默认独立状态写入 .dev-state/）
node dev.mjs                                  # http://127.0.0.1:3671/?theme=dark
node dev.mjs --sandbox                        # 沙箱 iframe 模式 /__sandbox?theme=dark
node dev.mjs --upstream http://127.0.0.1:3517 # 代理到已有插件服务
```

> 改动请求、存储或导航逻辑时请同时验证顶层直开与 `/__sandbox` 模式：Magpie 插件页处于不透明源 `sandbox="allow-scripts"` 中，`localStorage` 会抛 `SecurityError`，相对路径 `fetch` 也会失败。

### 目录结构

```text
index.mjs               供应商插件入口：config / auth / provider.models + 启动本地服务
lib/site.mjs            站点客户端（sk- 与 PAT 通道分离，错误带 status/kind）
lib/pricing.mjs         两类计费解析与降级；详情页 prices / multipliers / usageRows
lib/catalog.mjs         /api/pricing → Magpie 模型表（分组×模型）
lib/catalog-source.mjs  目录唯一缓存源（条件请求、刷新、健康记录）
lib/status-source.mjs   站点参数唯一缓存源与降级
lib/usage.mjs           日志解析、汇总与时间窗口
lib/store.mjs           本地状态（PAT、账号元数据），0600 原子写
lib/service.mjs         本地 HTTP 服务与 /api/*（注入 source，不重复缓存）
page/                   引导页（透传 bridge 并跳转至本地服务）
ui/                     前端界面、跨分组聚合（model-agg.js）与厂商图标（vendor-icons/，MIT）
serve.mjs / dev.mjs     独立启动脚本 / 本地开发热刷新服务
```

---

## 📄 许可证

[MIT](LICENSE)
