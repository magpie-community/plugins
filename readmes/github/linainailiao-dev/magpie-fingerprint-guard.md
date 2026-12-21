# Magpie 模型指纹优选插件 (`magpie-fingerprint-guard`)

直接从 **Magpie 已有模型列表**中勾选多个候选模型（例如 10 个 `gpt-6.3a`），按优先级顺序检测模型指纹：
- **命中阈值立即单锁定**：一旦某个候选模型匹配度达到阈值（默认 **80%**），立即停止后续探测并**单个锁定**该模型。
- **分组自动创建与更新**：自动在 Magpie 中创建/更新对应路由分组（如 `group/fp-gpt-6-3a`），分组只写入当前单锁定的达标模型，直接出现在 Magpie 模型选择器与 `/v1/models` 中；你在 Claude Code / Codex / OpenCode / Cursor 等客户端里只需固定选这一个分组模型。
- **可设定定时质量检测周期**：支持为每个优选池独立设定多久检测一次模型质量（如每 15 分钟、30 分钟、1 小时、6 小时、每天或自定义分钟）；复检先测当前锁定模型省额度，一旦掉出阈值或报错，自动继续测下一个达标模型并无缝更新分组。

## 核心工作流

1. **直接选模型，而非重配供应商**
   - 自动读取 Magpie 的 `/v1/models`、`providers.json`、`plugin-providers.json` 与订阅账号，支持搜索、按来源筛选与一键全选。
   - 自动发现 Magpie 中的同名多渠道模型（如 10 个 `gpt-6.3a`），支持首页一键建池。
2. **单模型纯净锁定 + 分组自动创建/更新**
   - 每个优选池绑定一个对外分组 ID（如 `fp-gpt-6-3a` → `group/fp-gpt-6-3a`）。
   - 若分组尚不存在，自动执行 `magpie group add <id> models=<模型> routing=order` 创建；已存在则执行 `magpie group set <id> models=<模型>` 更新。
   - 默认采用 `single_lock` 单锁定模式：分组中仅保留当前达标的那 1 个模型，避免 Magpie 误故障转移到未验证或假冒渠道。
   - 同时原子更新 `guard.middleware.js`（1 秒内热重载），支持响应模型名还原、严格 503 拒绝兜底，以及可选的“透明接管已选原模型”。
3. **分池独立定时质检**
   - 每个优选池可独立设置质检周期（`跟随全局` / `仅手动` / `15m` / `30m` / `1h` / `3h` / `6h` / `12h` / `24h` / `自定义分钟`）。
   - 默认开启「先复检当前锁定模型」：锁定模型仍 ≥80% 时仅探测 1 次，极大节省额度；一旦不达标立即顺位接力并自动更新分组。

## 安装与使用

### 安装到 Magpie（推荐）

要求 Magpie `>= 0.1.1340`：

```sh
# 从 GitHub 仓库安装（推荐）
magpie plugin add github:linainailiao-dev/magpie-fingerprint-guard

# 或从本地目录安装
magpie plugin add <本地插件目录>
```

安装后在 Magpie 左侧栏点击 **指纹优选** 打开管理页。

> 若 `3498` 端口已被占用，可通过插件选项修改：
> `magpie plugin options magpie-fingerprint-guard '{"port": 3499}'`

### 独立运行调试

```sh
npm start
# 或指定端口：
FPGUARD_PORT=3498 node serve.mjs
```

## 快速上手（以 10 个 `gpt-6.3a` 模型为例）

1. 打开 **指纹优选** 页面：如果 Magpie 里已有多个 `gpt-6.3a`，顶部会自动提示「发现同名多渠道模型」，点 **一键建池**（或点右上角 **新建模型优选** 搜索勾选 10 个模型）。
2. 确认 **对外提供分组 ID**（如 `fp-gpt-6-3a`）、**匹配度阈值**（默认 `80%`）和 **定时质量检测间隔**（如 `每 30 分钟`）。
3. 点击 **保存并同步分组**（默认保存后立即检测）：
   - 插件从 `#1` 开始顺序探测，一旦 `#5` 达到 `≥ 80%`，立刻停止探测 `#6`~`#10`，单锁定 `#5` 并自动创建/更新 Magpie 分组 `group/fp-gpt-6-3a`。
4. 在你的客户端或 Magpie 中直接选择 **`group/fp-gpt-6-3a`** 使用。之后每隔设定的质检周期自动复检质量，失效时无缝切换到下一个达标模型。

## 目录结构

```text
├── package.json            # Magpie 双模插件清单（main + middleware + page + actions）
├── index.mjs               # Bun 宿主入口（启动本地页面与后台检测服务）
├── serve.mjs               # 独立启动入口
├── guard.middleware.js     # moejs 网关实时切换中间件（内含热同步状态块）
├── lib/
│   ├── store.mjs           # 原子 JSON 存储（state.json + 独立 secrets.json）
│   ├── providers.mjs       # Magpie 模型/账号/分组发现、同名模型自动聚合与凭据解析
│   ├── detector.mjs        # vendored lmfpd-sdk@0.4.0 四协议流式探针封装
│   ├── matcher.mjs         # 指纹阈值与诚实概率判定（精确/别名/家族）
│   ├── hunter.mjs          # 顺序猎捕与单锁定引擎（命中即停 + 复检省额度）
│   ├── sync.mjs            # 自动创建/更新 Magpie 分组（single_lock）+ 中间件热同步
│   ├── scheduler.mjs       # 分池独立定时质检调度（周期、抖动、活跃时段、日上限）
│   └── server.mjs          # 127.0.0.1 HTTP + SSE 服务（Host/Origin/口令校验）
├── page/                   # Magpie 侧边栏沙盒页面带路页（_magpie/bridge.js）
├── ui/                     # 零构建中文管理界面（模型选择器 + 分组发布视图）
├── vendor/lmfpd-sdk/       # 内置 MIT 协议 lmfpd-sdk@0.4.0（零外部依赖）
└── tests/                  # 单元与端到端测试（node --test）
```

## 关于匹配度与参考库的说明

- 匹配度百分比来自 `lmfpd-sdk` 参考库（`lmfpd-data`）在 **3 份完整数字采样** 下计算的闭集校准概率（`probability_status === "reference_calibrated"`）。
- 样本不足（截断/报错）或目标模型不在参考库内时，界面与判定逻辑会诚实判为未达标，不会伪造百分比。
- 首次运行会自动下载约 7.5 MB 的 `lmfpd-data` 参考库并缓存至插件数据目录（内置 `https://lm.ikale.io/data/` 与 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/` 镜像）。

## 运行测试

```sh
npm test
```

## License

MIT — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
