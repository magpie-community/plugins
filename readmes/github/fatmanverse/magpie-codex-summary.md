# Magpie 的 Codex 摘要开关

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中找到「Codex 摘要开关」，点击安装。插件无需额外登录，不保存凭据，也不添加模型。

本地安装时，在插件管理中选择整个 magpie-codex-summary 文件夹，或在它的上一级目录运行以下命令。安装后请保留该目录。直接选择 JS 文件会导致管理页无法读取 README。

~~~sh
magpie plugin add "$PWD/magpie-codex-summary"
~~~

如果原来安装的是单文件版，添加目录成功后请移除旧条目，避免重复加载。

~~~sh
magpie plugin rm "$PWD/magpie-codex-summary/summary.middleware.js"
~~~

插件处理 Magpie 标记为 `codex` 或 `codemoss_intellij`（CodeMoss IntelliJ）的 Responses 请求。默认 hide 从返回给客户端的数据中移除摘要，包括流式摘要事件和最终响应中的摘要副本。保留回答、工具调用、推理项 ID 和加密内容。此设置不降低推理强度，也不会删除已有会话的摘要。客户端仍可能显示耗时或空的状态栏。

在插件选项中填写下列 JSON 之一，保存后发起新请求。

| 选项 | 行为 |
| --- | --- |
| `{"mode":"hide"}` | 隐藏新回复的推理摘要 |
| `{"mode":"detailed"}` | 请求详细摘要。保留原有推理强度，跳过 effort 为 none 的请求。部分上游可能拒绝该参数或不返回摘要 |
| `{"mode":"off"}` | 原样通过，也可以在插件管理中禁用插件 |

仅对经过网关中间件的请求有效。直连、无法识别客户端或绕过中间件的请求不受影响。插件不生成摘要，也无法控制 Codex 是否渲染折叠框。

在源码目录运行 `node --test summary.test.js` 可检查事件处理逻辑。实际验收时用同一模型和提示词分别在 off、hide 下开启新会话，对比折叠摘要和最终回答，确认工具调用可继续。

Magpie 0.1.6929 在隔离配置中识别了 onRequest、onEvent 和 onResponse。实际请求中的 agent、protocol 和事件格式尚未验证。
