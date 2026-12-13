# magpie-image-models

## 快速开始

安装一次插件，再登录要用的渠道：

```bash
magpie plugin add github:double2tea/magpie-image-models#main
magpie plugin login image-models/rightimage
magpie plugin login image-models/twelveai
magpie plugin login image-models/wavespeed
```

上述命令安装 `main` 分支的当前版本。要固定版本，可将 `#main` 替换为完整的提交哈希。
登录时 Magpie 只询问该渠道的 API Key，并沿用
Magpie 自己的凭据存储。插件不读取环境变量、Keychain、私有配置文件或本机
路径。只使用一个渠道时，只登录该渠道。

插件不附带共享账号、公共 Key 或免费额度。每个用户使用自己的供应商账号，
生成费用由对应账号结算；可用模型、地区限制、试用额度和支付方式以供应商
当前页面为准。

## 开通渠道

| Provider ID | 公开服务 | 开通方式 |
|---|---|---|
| `image-models/rightimage` | [Right Code](https://rightapi.io/register) | 注册并充值后，在控制台「令牌管理」创建绑定图片渠道的 API Key。接口域名是 `api.site`，`RightImage` 只是沿用旧 provider ID。 |
| `image-models/twelveai` | [12AI](https://new.12ai.org/register) | 注册、充值，然后在[令牌管理](https://new.12ai.org/console/token)创建 `sk-` Key。模型可用性取决于账号分组和当前站点目录。 |
| `image-models/wavespeed` | [WaveSpeedAI](https://wavespeed.ai/sign-in) | 登录后打开 [API Keys](https://wavespeed.ai/accesskey) 生成 `wsk_` Key；按实际任务用量结算。 |

登录命令只保存 Magpie 收到的 Key。它不会替用户注册、充值、领取试用额度或
切换供应商渠道。

开发时可直接安装当前目录：

```bash
magpie plugin add /absolute/path/to/magpie-image-models
```

## 使用

用普通图片工具，指定准确的 provider/model：

```bash
magpie tool generate_image \
  --model image-models/rightimage/gemini-nano-banana-2.1 \
  --size 2048x1152 "prompt"

magpie tool generate_image \
  --model image-models/twelveai/gpt-image-2.6-flare \
  --size 1536x1024 "prompt"

magpie tool generate_image \
  --model image-models/wavespeed/bytedance/seedream-v5.5 \
  --size 16:9@2K --reference_images /absolute/reference.png \
  "edit prompt"
```

WaveSpeed 的 `size` 可写 `16:9`、`2K`、`16:9@2K` 或 `2048x1152`。
插件将比例与分辨率分别传给渠道；像素值转换成比例与档位，不保证精确输出像素。
不传其中一项时由渠道决定，不自动补 1K。支持的比例和档位取决于模型及编辑入口；
不支持的组合在提交前报错。WaveSpeed 通过本插件每次只接受一张，`n > 1` 报错。
三个渠道的 `complexity` 尚未确认有效，传入时明确报错。
GPT 的像素尺寸统一写为 `WIDTHxHEIGHT`；输入中的 `×` 和空格会规范化。
编辑入口必须带参考图。Right Code Gemini 每次只接受一张输出，`n > 1` 明确报错。

从 0.4.2 起，Right Code 和 12AI 均提供 `gemini-nano-banana-3`。插件按模型建议允许最多 14 张参考图，实际可用数量取决于渠道。Right Code 可选 1K、2K、4K，12AI 还可选 8K。

## 结构

一个插件包，每个供应商一个 provider。它们共用请求解析、异步轮询、上传、
下载和标准 API Key 登录。`catalog.json` 是可读的模型能力清单，
`catalog.mjs` 将它同时用于 Magpie 模型注册和请求边界校验，避免模型名与
参数合同分叉。`null` 表示该边界尚未核实，不会据此拒绝请求。

能力清单区分文生图与编辑：带 `editModel` 的条目在收到参考图时转到对应编辑模型；`maxReferences` 是编辑模式可接受的参考图上限，`null` 表示尚未核实。

新增一个兼容的异步图片渠道通常只需要：

1. 在 `providers/` 增加一个供应商文件。
2. 在 `index.mjs` 增加一个导出。
3. 在 `catalog.json` 声明独立 provider ID、模型与已知能力。
4. 声明三项渠道函数：提交、查询、结果提取。

不替换已有 `rightimage`、`generation-service` 或 Magpie 默认图片路由。

Right Code 来源支持标准图片生成／编辑和 Gemini 原生接口，异步任务完成后统一返回图片。
JSON 与 multipart 参考图均由来源插件转换；Design 无需了解供应商协议。
目录内未知的参考图数量以 `null` 表示，不把“四张测试通过”写成供应商上限。

可在 Magpie 插件选项中通过 `models` 补充新模型或修正已核实的能力；`mode`
明确选择 `gemini` 或 `openai`，不通过模型名猜测协议。示例中的模型与数量仅作格式说明：

```json
{
  "baseURL": "https://your-provider.example/v1",
  "models": {
    "new-image-model": {
      "name": "New Image Model",
      "mode": "openai",
      "capabilities": { "generate": true, "edit": true, "maxReferences": 6 }
    }
  }
}
```

内置能力声明进入启动时的供应商配置，Design 桥接插件可据此读取已声明的参考图数量。
新接口协议仍须由来源插件实现；仅添加模型名不能证明接口兼容。
一个渠道的凭据或故障不会影响其他渠道。

### 能力发现

公共请求、元数据语义和各方职责见 [图片供应商接入约定](MEDIA-CONTRACT.md)；
这是可复用的插件约定，尚非 Magpie 核心官方标准。

WaveSpeed 登录后，标准 `provider.models` hook 读取 `/api/v3/models` 的
`api_schema`，从实际请求 schema 更新比例、清晰度、画质、背景和参考图上限。
提供请求 schema 且符合当前解析条件的模型才会进入目录；额外控制字段、已识别的矢量输出、
未知请求协议会明确记录为排除，不猜测请求方式。已维护的生成／编辑配对继续使用
明确的 `editModel`；新发现的编辑端点可直接选择，不通过名称推断配对。
筛选只覆盖插件能识别的条件，不等于完整验证供应商 schema 的所有约束或输出类型。
优先级为：用户 `models` 覆盖 > 实时供应商 schema > 内置初始目录。

从 0.5.0 起，Magpie 刷新供应商时，Right Code 和 12ai 使用当前账号读取
`/v1/models`。已知型号沿用内置能力，新的 GPT Image、Gemini Flash / Pro Image
和 Nano Banana 系列按已实现的协议和版本命名规则匹配。系列预设用于兼容，
不代表已验证每个新型号的全部能力。供应商返回的兼容参数枚举与参考图上限
会更新预设。Right Code 手工配置的 `models` 优先，供应商未列出的手工条目仍保留。
文本、视频和计数接口不加入图片列表。疑似图片但协议或参数不兼容的条目在日志中标为“待适配”。

有效目录替换上次结果。刷新异常时使用本进程内相同账号的最近成功结果，
并向 Magpie 标记 `magpie.fellBack`。无缓存时交由宿主处理失败，取消请求不会更新目录。
插件不单独保存凭据或在后台提交生成任务。
`maxReferences: null` 仍为未知，不会发布成“不支持”或“无限制”。

三个渠道同时在模型配置和 `provider.models` hook 中发布 `supported_parameters`
与 `media_request`。这些是可忽略的插件媒体元数据扩展，**不是 Magpie 核心正式参数标准**；
官方 OpenRouter 图片数据已有相似的 `supported_parameters` enum/range 形状，
但尚不足以证明插件元数据可完整经过宿主和网关。
`ratio@tier` 也是本插件支持的 `size` 扩展编码；像素 `size`、`quality`、
`background`、JSON／multipart 参考图等原有输入保持可用。
已知参考图数量使用 `input_references: {type:"range",min,max}`；
明确不支持参考图为 0–0，未知则省略。原始能力仍保存在 `capabilities` 中。
Design 的消费者函数支持读取比例、清晰度、尺寸、画质、背景和参考图数量；输出格式、蒙版、
条件参考图限制等仍由插件执行校验，不能宣称 Design 已提供相应控件。

只读联调可运行：

```bash
DESIGN_CONTRACT_ROOT=/path/to/packages/minimax-design node --test *.test.mjs
```

该测试直接调用现有 Design 的发现、spec 和请求转换代码，以模拟供应商响应检查
最终请求，不写 Design 文件、不生成媒体。未设置该可选路径时跳过此项。
当前核对的 Magpie 宿主会过滤这些扩展字段。同一宿主内的 Design 插件
可从共享 provider 配置读取刷新后的目录与参数。跨网关中继仍取决于对端返回的字段。
本次核对的核心源码快照 `7199afbb` 在 `internal/plugin/host.js` 的
`rowOf()` 以及 Go `internal/plugin/providers.go` 中都未转发上述扩展字段；
因此不能声称实际网关已完整传递动态能力。
核心 MCP 图片工具支持 `size/quality/background/complexity/n/reference_images`，
HTTP 图片入口另支持 `output_format/mask/markup`，但渠道是否接受仍由插件决定。
官方源码快照 `11ddf076` 的通用图片网关在重建请求时不普遍转发额外参数；
不同内置适配器可能有不同处理。插件仅能保证实际收到的参数被映射或明确报错。
通用路径保留或明确拒绝网关额外参数需要 Magpie 核心支持。

从早期三个独立插件迁移时，重新安装本包并登录新 provider 即可：

| 早期 provider | 当前 provider |
|---|---|
| `rightimage-gemini` | `image-models/rightimage` |
| `twelveai-images` | `image-models/twelveai` |
| `wavespeed-images` | `image-models/wavespeed` |

## 验证边界

模型目录是当前可执行入口，不表示每个模型和参数组合都已实测。有限实测回执：

- `workspace/image-models-unified-20261113/`：统一包三个 provider 的真实生成。
- `workspace/magpie-async-image-plugins-20261112/`：文生图与单参考编辑及视觉边界。

`npm test` 覆盖 provider 注册、标准登录、缺登录 fail-closed，以及三个渠道的
请求映射、异步轮询、上传、下载和已知参数边界；它不提交真实生成，也不证明
供应商当前可用性。

异步任务在单次 Magpie 请求内轮询。进程中断后，插件没有持久化上游任务 ID，
因此不能自动恢复或重新提交；需要跨进程恢复的长任务应使用
`generation-service`。
