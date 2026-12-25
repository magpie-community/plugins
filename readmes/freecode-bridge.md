# Freecode Bridge

Magpie 的非官方 freecode 供应商插件。Claude Code、Cherry Studio 和 OpenCode 等工具连接 Magpie，由 Magpie 转换 OpenAI 和 Anthropic 请求。插件负责设备登录、动态模型、额度和赞助侧栏。

**从 0.1.1 起，默认使用 freecode 浏览器登录。** 登录前模型列表为空。插件按账号实时读取模型，只有显式选择离线演示时才显示 Demo Chat 和 Demo Coder。

本插件由社区维护，账号风险由使用者自行承担。默认使用公开的 `freecode-cli` 设备授权标识，浏览器可能显示 Freecode CLI。设备码接口已验证。第三方接入未获官方背书，完整账号授权、模型返回和赞助上报仍需生产账号验证。

## 安装与登录

1. 阅读 [服务条款](https://freecode.sh/terms)、[隐私政策](https://freecode.sh/privacy) 和 [赞助说明](https://freecode.sh/how-its-free)，在 [官方账户设置](https://freecode.sh/account/settings#privacy-heading) 中自行选择数据许可和广告分享。插件只记录你是否确认完成选择，不会代你同意或修改官网偏好。
2. 在 Magpie 安装 `freecode-bridge`，选择“使用 freecode 浏览器登录”。也可以运行以下命令。已安装时跳过第一行。

   ```sh
   magpie plugin add freecode-bridge
   magpie plugin login freecode-bridge
   ```

3. 在 freecode 网页核对设备码，仅授权自己刚发起的登录。回到供应商页点击“重新获取模型”，从实际返回的 `freecode-bridge/<模型 ID>` 中选择。没有权限或登录失效时，请根据提示重新登录。
4. 打开 Magpie 侧栏的 Freecode Bridge 面板。从其他编辑器发送请求后，如面板失焦，请在 5 秒内切回并点击面板。工具应连接 Magpie 网关，面板本身只监听本机端口 `14337`。

## 从 0.1.0 升级

旧版的“API key 已登录”只代表本机演示。升级后如仍有这条演示记录，请在 Freecode Bridge 供应商中移除它，再用浏览器登录。若曾手动设置 `"backend":"mock"`，将其改为 `"backend":"freecode"` 并重新加载插件。无需手动添加模型 ID。

如有独立的 OAuth 客户端 ID，在插件选项里设置 `clientId` 或给宿主设置 `FREECODE_BRIDGE_CLIENT_ID`。插件选项优先。不要在这里填写密码、访问令牌、Cookie 或私钥。每次只使用一个账号，避免配置多账号故障切换。主动更换账号时先注销原账号并重启插件宿主。

## 展示、隐私和限制

- 插件使用设备授权和 DPoP。Magpie 或 OpenCode 在本机保管访问令牌、刷新令牌和登录私钥。插件在到期前两分钟尝试续期。不要分享宿主的登录存储。不会读取其他应用的登录缓存、冒用设备指纹或自动换号。
- 登录、模型、额度和对话请求只发往固定的 freecode 域名。侧栏不接收登录凭据或展示令牌。图片、展示跟踪和用户点击的目标可能位于赞助商域名。
- 请求普通赞助卡片时会向 freecode 发送最近一条用户文本的前 4,000 个字符及窗口尺寸。会尽量遮盖常见密钥格式，不能保证移除所有敏感数据。不要提交凭据或未经授权的代码。赞助字段不拼接进模型输入、回复或项目文件。
- 真实模式每个请求单独获取卡片。页面在前台、素材加载成功、至少一半卡片连续可见一秒，且展示上报成功，才会转发对话。关闭、失焦或心跳过期时拦截。使用同一展示令牌的请求在本进程内去重至令牌过期，不对失败的展示自动补报。已开始返回的对话流不因切走面板而截断。
- 当前适配桌面版普通卡片和部分 Gravity 事件。需要独立 SDK、特殊交互或多张卡片的返回、无填充、过期卡片和失败上报都会阻止对话。桌面版行为可能变化，第三方展示标准有待确认。遇到设备验证、授权拒绝或不支持的卡片，请使用 [freecode 官方客户端](https://freecode.sh/download)。
- 模型列表与 [额度](https://freecode.sh/docs/usage-limits) 从服务端读取，缺失额度不会显示为零。支持文本、工具调用、流式与非流式 Messages。图片和文件输入暂未开放。

## 离线演示

仅供本地调试。显式设置插件选项 `{"backend":"mock","port":14337}` 后重新加载插件，使用演示密钥 `demo` 登录。选择 `freecode-bridge/demo-chat` 或 `freecode-bridge/demo-coder`。演示回复和赞助商均为虚构。也可通过宿主环境变量 `FREECODE_BRIDGE_BACKEND=mock` 启用，插件选项优先。

![演示面板](https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/docs/panel-zh.png)

## 开发和验证

```sh
npm run check
npm test
bun test test/
```

测试只使用合成凭据和本机替身。生产联调仍需核对设备授权、模型权限、赞助素材和统计、数据选择及额度响应。不要把测试展示发给线上广告服务。

实现参考了 [dia-bridge](https://www.npmjs.com/package/dia-bridge) 的供应商结构、[Manarouter](https://github.com/RobertoTornel/Manarouter) 的授权和额度逻辑，以及 [SullensCR/freecode-bridge](https://github.com/SullensCR/freecode-bridge) 展示的 Messages 协议。后者未列出开源许可，本项目独立实现。插件宿主协议见 [Magpie 文档](https://usemagpie.ai/docs/plugins)。
