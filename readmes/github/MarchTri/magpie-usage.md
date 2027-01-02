# Magpie 用量热力图

把每天的 AI 使用量变成一张热力图。在 Magpie 里查看最近 53 周的 Token 消耗、请求次数和估算费用，点开任意一天，继续查看 Agent、模型和逐条请求。

[在 Magpie 中安装](https://usemagpie.ai/p/github/MarchTri/magpie-usage) · [反馈问题](https://github.com/MarchTri/magpie-usage/issues) · [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)

![用量概览、每日热力图与请求日志](docs/images/preview-light.png)

*界面预览，图中为演示数据。*

## 功能

- **53 周用量热力图**：在 Tokens、请求次数、估算费用之间切换，查看长期使用趋势。
- **用量概览**：汇总 Token、请求、费用和活跃天数，同时展示近 7 天数据。
- **每日明细**：点击日期查看输入、输出、缓存读取与写入，并按 Agent、模型展开。
- **请求日志**：查看每次请求的模型、来源、Token、缓存命中率、费用、耗时、平均 t/s 和状态码；支持搜索、失败筛选与分页。
- **自动刷新**：页面可见时每 5 秒更新，隐藏后暂停；刷新保留当前日志页、筛选条件和当天分组的展开状态。
- **跟随 Magpie**：支持中文、英文和明暗主题，使用宿主的币种、日期统计时区及 Agent 图标；支持键盘选择日期和窄屏横向滚动。

## 安装

### 在 Magpie 中安装

打开 [插件安装页](https://usemagpie.ai/p/github/MarchTri/magpie-usage)，在 Magpie 中确认安装；也可以进入 **插件 → 添加插件**，填入：

```text
github:MarchTri/magpie-usage
```

启用后，在侧边栏打开 **用量热力图**。插件直接展示 Magpie 已记录的用量，无需另行登录或填写供应商密钥。

### 使用命令行安装

```sh
magpie plugin add github:MarchTri/magpie-usage
```

需要 Magpie `>= 0.1.8283`，且具备 `usage:day` 桥接、本地插件服务和请求用量 API；如果提示能力不支持，请先更新 Magpie。插件使用 Magpie 的 Bun 宿主运行，普通安装无需运行 npm 命令或手动构建。

### 更新

在 Magpie 插件页检查并安装更新。GitHub 安装跟随仓库默认分支；更新后重新打开页面，必要时将插件关闭再开启以重新加载服务。

## 使用

1. 在热力图右上角切换指标，选择一个想查看的日期。
2. 在每日详情中查看 Token 构成，展开 **Agent 与模型** 了解消耗来源。
3. 在下方请求日志中搜索或选择 **失败请求**，定位具体记录。每页显示 20 条。

指标偏好自动保存。读取失败时会保留上次成功的数据，可在出错区域单独重试。热力图也支持方向键移动、Enter 或空格选择日期。

<details>
<summary>查看深色主题</summary>

![深色主题预览，使用演示数据](docs/images/preview-dark.png)

</details>

## 配置

默认即可使用。需要调整时，在 Magpie 中编辑本插件的选项：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `metric` | `tokens` | 热力图指标，可选 `tokens`、`calls`、`cost`；页面切换后自动保存 |
| `port` | `3496` | 本地服务端口，修改后需重新加载插件 |

例如，默认端口被占用时，可改为：

```json
{
  "metric": "tokens",
  "port": 3497
}
```

服务仅监听 `127.0.0.1`。桌面版按配置端口连接，Web 版优先使用 Magpie 提供的服务代理。多个宿主可复用同一安装、版本和网关的服务，原服务宿主退出后由其他仍在运行的宿主尝试接管。

## 数据说明

**费用为 Magpie 提供的 API 价格估算，不代表订阅扣费或实际账单。** 无已知价格的请求不计入费用估算；未记录或无法计算的字段显示为 `—`，已记录的零值显示为 `0`。

| 指标 | 计算方式 |
| --- | --- |
| 活跃天数 | 热力图范围内，至少有一次请求的天数 |
| 平均 t/s | 输出 Token ÷ 请求总耗时（秒），包含首 Token 等待时间 |
| 缓存命中率 | 缓存读取 ÷（输入 + 缓存读取 + 缓存写入）；统计未知或缺少必要字段时不计算 |
| 颜色深浅 | 根据当前指标的非零用量分布分为四档，表示当前时间范围内的相对高低 |

热力图与每日详情读取 `usage:day`；请求日志由本地服务读取 Magpie 网关的 `/v1/magpie/usage/requests`。历史导入记录可能缺少逐条日志、耗时、状态码或缓存数据，插件保留这些缺失值。

### 权限与隐私

页面声明的桥接权限仅有 `usage:day`。本地服务向页面返回允许的用量字段，不读取请求正文，不向页面返回账号标识、会话标识或网关密钥。插件自身不包含遥测或向第三方上传用量的代码。

<details>
<summary>网关连接与认证</summary>

服务通过宿主环境变量 `MAGPIE_ADDR` 定位网关，默认地址为 `127.0.0.1:3425`。若宿主提供 `MAGPIE_API_KEY` 或 `MAGPIE_GATEWAY_KEY`，认证信息仅在服务端使用。页面访问本地请求接口时，服务会检查随机令牌以及 Host/Origin。

</details>

## 常见问题

**页面提示缺少 `usage:day` 支持？**

检查插件用量权限，并更新 Magpie 后重新打开插件。插件需要在 Magpie 中运行，直接打开 HTML 文件无法使用宿主桥接。

**请求日志不可用或更新后页面打不开？**

确认 Magpie 网关正常运行，并更新整个插件后关闭、重新启用。若端口被其他程序或旧版本占用，先关闭对应的旧宿主，或修改 `port`；插件不会终止其他进程。

**有汇总数据，却看不到请求记录？**

先确认日期并清空搜索、失败筛选。汇总与请求日志来自不同接口，历史或导入数据可能只有汇总信息。

## 开发

需要 Node.js 22+ 和 npm。

```sh
git clone https://github.com/MarchTri/magpie-usage.git
cd magpie-usage
npm ci
npx playwright install chromium
npm run dev
```

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)，预览使用明确标记的**演示数据**。`?scenario=service` 测试服务地址跳转，`?scenario=desktop-service` 测试桌面版按配置端口连接；服务场景还会使用端口 `4174`。

```sh
npm run check          # 清单、资源、语法与沙盒约束
npm test               # 单元测试
npm run test:browser   # Playwright 浏览器测试
npm run pack:plugin    # 生成插件安装包
```

本地调试可运行 `magpie plugin add .`；打包后可安装 `magpie-usage-heatmap-0.2.2.tgz`。页面和服务代码随包发布，开发预览、测试、截图和开发依赖不会打入插件包。

## License

[MIT](LICENSE)
