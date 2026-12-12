# 模型费率 · Model Pricing

一个 Magpie 页面插件：在本机查看各渠道的模型费率、上下文、能力、暴露状态与路由组归属，检测渠道新增 / 下架模型，并可仅在本页隐藏模型。

## 与价格管理插件的区别

本插件**只读 Magpie 已有配置**，不抓取公价、不修改 Magpie 价格、不计算 API 账单。它关注的是“这个渠道现在有哪些模型、倍率是多少、agent 能不能用、属于哪些路由组”。需要公价匹配、自定义改价或实际支出统计时，请使用市场中的 `magpie-models-price`。

## 功能

- 按渠道浏览模型目录，显示 Magpie 模型名、ID、倍率、免费状态、上下文 / 最大输出、图像 / 推理 / 工具能力。
- 渠道列表与模型分组默认按名称 A–Z 排列（英文在前，中文随后）；未添加渠道不再单独置底，仍以淡化样式标记。
- 渠道头像优先读取 Magpie 自己提供的图标（目录 data URI 或 `icons/` 中的自定义图标），其次使用随插件打包的官方品牌标识；加载失败时回退为名称首字头像。不会下载第三方图片。
- 展示模型是否暴露给 agent，以及未暴露原因：未添加、未登录、未勾选、渠道选择无模型、网关未提供等。
- 查看路由池成员和候选顺序；实际路由结果仍以 Magpie 运行时为准。
- 每个渠道完整展示当前筛选后的模型；这是产品行为调整，旧的 8 行折叠入口已移除。
- 新增 / 下架模型按渠道分组，默认展开前 3 个渠道、每渠道直接展示 5 个模型预览；其余渠道可展开。搜索时自动打开匹配渠道并展示每渠道前 20 个结果，也可单渠道展开全部或收起。渠道展开与模型展开互相独立。
- 检测并展示渠道新增 / 下架模型；首次运行只建立基线，不把所有模型误报为新增。
- 搜索模型、渠道、备注或路由池，按费率、能力组合筛选并排序。
- 隐藏 / 恢复模型仅写入插件自己的列表，不修改 Magpie 的 `settings.json`，不影响其他 agent 或 Magpie 路由。
- 网关不可用时保留可用配置数据；配置读取失败时保留上次缓存并明确提示。

## 安装

在 Magpie 插件市场搜索“模型费率”，或执行：

```powershell
magpie plugin add @magpie-community/page-model-pricing
magpie plugin on @magpie-community/page-model-pricing
```

随后打开 Magpie 侧栏的“模型费率”页面。

## 本地服务与数据

页面需要本机回环服务读取配置并提供写入接口：

- 默认监听 `127.0.0.1:8793`，可在插件选项中修改 `port`。
- 仅访问本机 Magpie 网关 `http://127.0.0.1:3425/v1/models`；网关端口由 Magpie 的 `gateway.json` 决定。
- 读取 `<magpieDir>/plugin-providers.json`、`<magpieDir>/providers.json` 及图标解析所需的 `<magpieDir>/icons/`，不读取账号密钥。
- 隐藏列表与模型快照保存在用户本地数据目录，不进入插件包。
- 服务运行在 Magpie 插件宿主进程内，随宿主启动和退出，不创建 detached 子进程、计划任务或其他 OS 级持久化。
- 页面每次启动使用新的随机密钥；密钥只注入本插件页面，不写入共享临时目录。
- 配置目录依次支持显式 `magpieDir`、`MAGPIE_CONFIG_DIR`、Magpie 便携模式的当前目录、`XDG_CONFIG_HOME/magpie` 和 `~/.config/magpie`。

### 选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `8793` | 本机页面服务端口 |
| `refreshMs` | `60000` | 自动刷新间隔，最小 10000 毫秒 |

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `MAGPIE_CONFIG_DIR` | 覆盖 Magpie 配置目录 |
| `MAGPIE_MODEL_PRICING_HIDDEN` | 覆盖隐藏模型文件路径 |
| `MAGPIE_MODEL_PRICING_SNAPSHOT` | 覆盖模型快照路径 |
| `XDG_STATE_HOME` | 插件隐藏列表与快照的默认目录（Windows 使用 `%LOCALAPPDATA%`，macOS 使用 Application Support） |

## 隐私与安全

- 不包含、不上传账号密钥、模型配置、隐藏列表或模型快照。
- 不调用模型，不向第三方服务发送数据。
- API 需要页面密钥，并校验 Host / Origin；仅监听回环地址。
- 隐藏模型只影响本插件页面，不改变 Magpie 原生模型可见性。

## 故障排查

1. 页面提示服务未就绪：确认 8793 未被其他插件占用，或在选项中更换端口。
2. 提示端口被占用：Magpie 会为页面服务分配端口；请优先使用默认选项，不要与其他服务共用同一端口。
3. 显示“缓存数据”：确认 Magpie 正在运行且配置目录可读。
4. 隐藏操作返回 409：极少数模型 ID 与渠道组合存在歧义，请根据提示手工检查插件隐藏列表。

健康检查：

```powershell
Invoke-RestMethod http://127.0.0.1:8793/_health
```

## 开发

需要 Node.js 24 或更高版本。

```powershell
npm run verify
node --check index.js
node --check src/service.js
node --check page/app.js
```

`verify` 会校验版本一致性并运行完整测试。测试使用临时目录，不读取真实 Magpie 配置；宿主集成测试验证第二参数端口绑定、便携目录与 XDG 路径解析，且不启动任何 OS 级任务。

真实浏览器回归默认跳过。设置 `MODEL_PRICING_PLAYWRIGHT` 为 Playwright 模块路径后，可用 `node --test test/change-panel.browser.test.mjs` 验证变更面板的可见预览、展开、搜索与窄屏点击；可选 `MODEL_PRICING_BROWSER_PATH` 用于指定本机浏览器。

## 许可证

MIT
