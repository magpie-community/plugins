# bohrium-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

将玻尔科学空间的模型网关接入 Magpie / OpenCode。供应商 ID 为 `bohrium`，模型调用使用个人 AccessKey，计费由玻尔按该密钥的付费方式结算。Magpie 每日任务使用独立的 Chrome 网页登录。

## 如何选择玻尔插件

使用个人 AccessKey 时选 `bohrium-bridge`（`bohrium`）。插件通过 `https://open.bohrium.com/openapi/model-gateway/v1` 获取密钥可用的模型，并按模型目录提供 Chat Completions、Responses 和 Anthropic Messages。付费方式取决于密钥设置。模型调用只需 AccessKey，另行登录 Chrome 可启用网页每日任务。

使用玻尔账号登录 Sigma 桌面模型通道时选 [magpie-bohr](https://github.com/aqiu817/magpie-bohr)（`bohr`）。两个插件使用同一玻尔账号时，计入光子的操作可能消耗同一份余额，社区任务进度也属于该账号。

## 从 npm 安装

在 Magpie 插件页添加 `npm:bohrium-bridge`，或在终端执行以下命令。登录时填写[玻尔模型网关](https://token.bohrium.com)的个人 AccessKey，确认密钥的付费方式后再调用模型。

```sh
magpie plugin add npm:bohrium-bridge
magpie plugin login bohrium
magpie provider models bohrium
```

## 在 Mac 上从源码安装

1. 登录[玻尔模型网关](https://token.bohrium.com)，选择或创建 AccessKey。若只想消耗光子，先确认门户里选择了「仅光子」。
2. 在解压后的项目目录执行下面的命令。Mac 上如果没有 `magpie` 命令，将命令里的 `magpie` 换成 `/Applications/magpie.app/Contents/MacOS/magpie`。
3. 选「打开玻尔模型网关，粘贴并验证 AccessKey」，回到 Magpie 填写密钥。已有密钥也可以选「已有 AccessKey，直接填写」。第一种方式会用模型列表验证密钥，第二种由宿主保存后在请求时验证。
4. 在 Magpie 供应商里选「玻尔 · Bohrium」并重新获取模型。

```sh
npm ci
magpie plugin add "$PWD"
magpie plugin login bohrium
magpie provider models bohrium
```

本地安装引用当前目录，安装后请保留它。卸载时在同一目录运行 `magpie plugin rm "$PWD"`。

## 每日任务

1. 在运行 Magpie 的电脑上安装 Google Chrome。首次使用时打开「用量 → 玻尔 → 执行每日任务」，也可以执行 `magpie quota action bohrium run_daily`。
2. 确认后在专用 Chrome 窗口登录与 AccessKey 对应的玻尔账号。首次等待登录约 65 秒。登录后插件会点击官方任务中心的「一键领取任务」，按页面状态尝试执行下表中的任务。提交会产生网页历史，可能消耗光子。首次超时或登录过期可重新点击按钮。
3. 在 Magpie 设置的「用量 → 插件」中开启玻尔自动签到。Magpie 运行时按自己的签到计划调度，后续使用专用浏览器在后台执行。关闭此开关可停用定时执行。
4. 在用量卡片查看结果。完成数来自官方任务页，提交后最多刷新三次。进度有延迟时可再点「执行每日任务」复查，或用「任务进度」打开官方页面。领取任务和光子到账各自以玻尔记录为准。

| 任务 | 自动操作 |
| --- | --- |
| Web 端 | 新建网页提问，默认询问如何检查论文实验的可复现性。 |
| 学术写作 | 提交一份科研数据可复现性提纲的写作需求。 |
| 文献阅读 | 在本账号材料目录放置 `paper.pdf` 后，上传该文件并提问研究问题、方法和局限。未提供文件时跳过。 |
| 桌面客户端、手机 App | 列在待完成清单中，请在对应产品里提问。 |

专用目录为 `~/.bohrium-bridge/<密钥摘要>/`，每个 AccessKey 独立。缺少 PDF 时，执行结果会显示本账号材料目录。可在其中放置 UTF-8 文件 `web.txt`、`writing.txt`、`reading.txt` 替换默认提问，每份最多 16000 字节。只放入愿意提交给玻尔的资料。文件会用于后续每日任务，移走 PDF 后停止上传。

Chrome 自行管理该目录下的网页登录，首次请确认选择了正确的网页账号。切换 AccessKey 后需要单独登录。请勿分享此目录。插件按北京时间在每种任务首次发送或上传前记录日期。即使回执超时，当天也跳过该项的重复提交。遇到验证或页面变化时请在官网查看进度。

## 接入聊天客户端

在 Magpie「网关」复制地址和本地网关密钥。在 Cherry Studio 等客户端选择 OpenAI 兼容接口，填入上述两项，再选一个 `bohrium/` 开头的模型。玻尔 AccessKey 只需填进 Magpie。

| 选项 | 说明 |
| --- | --- |
| 默认模型 | 每个型号一行，按上游目录声明 Chat Completions、Responses、Anthropic Messages。实际转发协议由 Magpie 选择，部分非流式 Messages 会转成 Chat。 |
| 显示原生协议别名 | 在供应商的插件选项里开启，再重新获取模型。按需选择带 `@messages` 或 `@responses` 的型号来指定协议。 |
| 模型能力 | 从目录读取上下文与输出上限、图像输入、工具调用和思考档位。只展示上游声明的档位。 |
| 模型列表暂不可用 | 网络异常时保留宿主已有列表。首次加载展示 7 个预设型号，实际能否调用取决于密钥权限和额度。 |
| 光子和账户余额 | 通过玻尔账单接口读取。仅有模型权限时显示目录数量和门户入口。邀请活动提供官方入口。 |

聊天请求支持 JSON 和 SSE，保留工具调用、工具结果和用量。插件会按目录识别图片、视频、语音、向量、重排和决策模型，并为这些请求提供转发路径。具体能力取决于 Magpie 版本和账号权限。

## 数据与故障排查

- 登录信息交给宿主管理。每次请求读取当前账号的密钥，模型请求只发往 `https://open.bohrium.com/openapi/model-gateway/v1`，余额查询使用同一域名下的 `/openapi/v1/billing/balance`。在浏览器里打开任务页时，请确认网页账号与所选密钥一致。
- 遇到 401 时重新登录，403 时检查模型权限，429 时查看额度和限速。余额接口单独拒绝时，插件会再次核对模型权限。
- 可通过 `magpie models` 查看可选型号，`magpie quota` 查看余额。首次使用请先选账户目录中实际显示的型号。

## 开发和验证

使用 Node.js 20.3+ 执行 `npm test`，或执行 `bun test test/*.test.mjs`。测试使用内存模拟响应。插件入口只导出 `BohriumBridgePlugin`。

首版在 Magpie 0.1.6631 上用模拟上游检查了三种聊天协议、流式与非流式工具往返、模型刷新和用量展示。每日任务测试使用模拟任务页和回执。玻尔有效账号下的任务执行、奖励到账、模型调用、余额和多媒体生成仍待实测。

## 参考

独立实现，参考以下项目的模型字段、推理兼容和协议设计。

- [aqiu817/magpie-bohr](https://github.com/aqiu817/magpie-bohr)（Apache-2.0）
- [sudojia/magpie-plugin-bohrium](https://github.com/sudojia/magpie-plugin-bohrium)（包清单声明 MIT）
- [Magpie 社区插件开发规范](https://github.com/magpie-community/plugins#writing-a-package)

## English

Choose `bohrium-bridge` for the AccessKey-based Model Gateway, a per-key model catalog and native Chat Completions, Responses and Messages. The key's payment settings apply. [magpie-bohr](https://github.com/aqiu817/magpie-bohr) uses a Bohrium sign-in for the Sigma desktop channel. Both plugins can draw on the same account's photon balance and share its community task progress.

Run `magpie plugin add npm:bohrium-bridge` and `magpie plugin login bohrium`. Choose a personal AccessKey from the [Bohrium Model Gateway](https://token.bohrium.com). The host stores the key. Select a model listed under `bohrium/`. For daily tasks, install Chrome and run `magpie quota action bohrium run_daily` to sign in to a dedicated browser profile. Tasks submit real web questions, writing requests and an optional user-provided PDF, which can consume photons. Turn on the plugin's daily check-in in Magpie to schedule subsequent runs.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/bohrium-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/bohrium-bridge/issues)。
