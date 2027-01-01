# Adaption Labs for Magpie

把 [Adaption Labs](https://adaptionlabs.ai/) 接到 [Magpie](https://usemagpie.ai/)。登录后，插件会按当前 API 密钥读取可用模型和推理栈，无需手填模型 ID。

## 安装

将仓库克隆或解压到运行 Magpie 的机器上，进入项目目录执行以下命令。插件没有第三方运行依赖。Magpie 会从这个目录加载插件，请保留它。

```sh
magpie plugin add ./
```

## 登录

在 Magpie 的「供应商」中添加 **Adaption Labs**。

- **已有 API 密钥**，直接粘贴并点「登录」。已有账号也可以直接前往 [API keys](https://adaptionlabs.ai/app/settings?tab=api_keys) 创建密钥。
- **首次注册**，点「获取密钥」并确认打开[注册页](https://adaptionlabs.ai/app/auth/referral?ref=295d1eb1255df302ff8bccf5)。注册后，在 Adaption 的 **Settings → API keys** 创建密钥，复制并粘贴回 Magpie。

也可以运行 `magpie plugin login adaptionlabs`。终端会提示输入 API 密钥。

密钥由 Magpie 管理。

## 选择模型

在 Magpie 的「供应商」中编辑 **Adaption Labs**，在「模型」处点「获取模型」或「重新获取模型」，勾选需要的模型并保存。上游模型或密钥权限变化后，再次获取即可同步可选列表。多账号时，还可以点账号旁的「全部模型」，为该账号单独选择。

每次获取都以当前密钥的[官方模型列表](https://docs.adaptionlabs.ai/api/resources/models/methods/list/)为准。插件为模型声明 Responses，并根据 `/models?type=hosted` 为托管模型额外声明 Chat Completions。推理栈保留 `stack/<slug>` 形式的 ID，使用 Responses。

上下文长度、输出上限和图片支持优先取自 API。托管模型缺少上下文长度或图片支持信息时，插件会读取[官方模型表](https://docs.adaptionlabs.ai/inference-stacks/models/)补充，访问文档时不发送密钥。辅助查询失败时仍可用 Responses API。主列表获取失败时，Magpie 可以保留上次的结果。

如果没有看到模型，请检查密钥所属组织的模型权限。遇到 `401` 时请核对密钥，遇到 `429` 时请等待限流解除后重试。

## 选择模型协议

协议选择使用 Magpie 原生功能。在供应商编辑页点击「模型设置」，为模型选择它支持的接口或「自动」，然后保存。协议切换、请求转换和保存都由 Magpie 宿主处理；插件只按插件开发文档通过 `api.npm` 和 `also` 声明模型支持的协议，不提供额外切换控件。具体控件与行为见 Magpie 的[模型 API 设置说明](https://github.com/yetone/magpie/blob/main/docs/reference.md#the-api-a-model-is-asked-on)。

命令行也使用 Magpie 自带的模型设置：

```sh
magpie model api adaptionlabs/glm-5.3-flash chat
magpie model api adaptionlabs/glm-5.3-flash responses
magpie model api adaptionlabs/glm-5.3-flash auto
```

## 剩余积分

在 Magpie 的账号用量中刷新，**Team credits** 显示当前密钥所属团队的剩余积分。团队成员共享这笔余额。它不代表每分钟请求数或令牌数限制，也不显示没有依据的使用百分比。

插件调用官方 [Invent 估价接口](https://docs.adaptionlabs.ai/api/resources/datasets/methods/invent/)，固定发送 `estimate: true`，不创建数据集、不扣费。余额直接取自响应中的 `available_credits`，与本次估价的费用无关。如果密钥无权估价（`403`）或上游没有返回有效余额，Magpie 会显示查询错误，不会将余额记为零。

## 开发

使用 Node.js 20.3 或更高版本运行 `node --test`。测试在本地模拟网络响应，无需账号或密钥。

## 开源协议

本插件的代码和文档采用 [MIT 许可证](./LICENSE)。Adaption Labs 的名称、商标和图标归各自权利人所有，不在本许可证的授权范围内。
