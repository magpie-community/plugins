# 会话守护 · Session Guard

`magpie-session-guard` 是 Magpie 网关中间件，附带客户端会话交接工具。**单独安装可按需开启历史轮数预警。自动新建会话和界面跟随需要客户端接入。** 插件无需登录，不提供模型，也不保存供应商凭据。

## 安装与检查

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」里找「会话守护」或 `magpie-session-guard`，也可以打开[插件详情](https://usemagpie.ai/p/github/2440749975/magpie-session-guard)或运行以下命令。

```powershell
magpie plugin add github:2440749975/magpie-session-guard
magpie plugin list
```

列表中应看到已启用的 `gateway middleware  onProvider`。本地开发可改用 `magpie plugin add ./magpie-session-guard`，从仓库的上级目录执行。两种来源选一个即可，文件夹中须保留 `core/` 和入口文件。

## 开启预警

默认关闭。在「插件 → 已安装 → 会话守护 → 选项」保存以下 JSON 即可开启。

```json
{
  "observeHistory": true,
  "providers": [],
  "warnAt": 85
}
```

`providers` 留空表示所有供应商，也可以填写供应商 ID 数组。每次发给供应商前，插件按请求中可见的助手回复估算轮数。达到阈值时，Magpie 日志会出现类似 `[magpie-session-guard] history turns=86 threshold=85` 的记录，仅包含轮数和阈值。重试可能再次记录。把 `observeHistory` 改回 `false` 即可关闭。

## 行为边界

- `onProvider` 只观察请求历史，不把历史轮数当作供应商成功调用次数，也不重发请求。
- 只有收到明确的“当前会话已达上限，请新开会话”类错误时才生成续接计划。
- 普通限流、余额不足和上下文过长不会触发换会话。其他供应商可以通过 `policies` 增加明确匹配规则。
- 新会话只有在适配器返回真实的子会话 ID 后才记为成功。
- 需要界面跟随时，请提供能确认当前会话和草稿的 `readViewState`。已切到其他会话时跳过导航，正在输入时延后，可通过 `retryFollow` 重试。
- 按 `key` 去重，默认在客户端进程内保留记录 24 小时。客户端需传入连续续接深度 `chainDepth`，达到 `maxDepth`（默认 3）后停止。

## 客户端接入

从 v0.1.1 起，客户端收到的 `plan.title` 和 `createSession({ title })` 会带上续接次数。例如，原题为「整理需求」，新会话依次为「续整理需求」「2-续整理需求」「3-续整理需求」。请把父会话已续接的次数传入 `chainDepth`，原会话填 0。缺少计数时会尝试从标题推断序号。原题只含会话标识、链接或路径时，优先取适配器提供的任务目标，缺失时使用「未命名会话」。

以下示例在持有会话和界面权限的客户端中运行。请从源码按相对路径导入，并提供宿主的 `api`、`client` 和 `logger`。Magpie 的网关钩子只调用 `onProvider`。客户端收到最终失败事件后，需调用 `middleware.onFailure(event)`，并在多个事件间复用同一实例。已有续接机制时请仅保留一个负责创建会话的处理器。

```js
import { createMiddleware } from "./magpie.middleware.js";
import { createCodexHostAdapter } from "./adapters/codexhost.js";

const adapter = createCodexHostAdapter({
  api,
  // 由客户端负责创建新会话，并在成功后返回 { sessionId }。
  async createSession({ title, message }) {
    return client.createSession({ title, initialMessage: message });
  },
  async readViewState() {
    const view = await client.getViewState();
    return {
      activeSessionId: view.threadId,
      hasDraft: view.draftLength > 0,
      isComposing: view.composing === true
    };
  }
});

const middleware = createMiddleware({
  adapter,
  options: {
    observeHistory: true,
    warnAt: 85,
    // provider、code、status 都是可选的。phrase 是必要条件。
    policies: [{ provider: "example", code: "session_exhausted", phrase: "start a new session" }]
  },
  onPressure: ({ turns, warnAt }) => logger.info({ turns, warnAt }, "session history warning"),
  onLifecycle: ({ status }) => logger.info({ status }, "session handoff lifecycle")
});

export const onFailure = middleware.onFailure;
```

`onFailure` 事件至少需要这些字段。

```js
{
  source: "客户端可识别的原会话 ID",
  key: "本次失败的稳定事件 ID",
  turn: 100,
  final: true,
  pending: false,
  title: "原会话标题",
  chainDepth: 0,
  failure: { status: 400, code: "invalid_request_error", message: "当前会话已达上限，请新开会话", provider: { id: "example" } },
  messages: [],
  updates: [],
  completed: [],
  next: []
}
```

## 客户端适配器约定

适配器提供 `capabilities`、`context(event)` 和 `render(event, summary, packet)`。需要自动续接时再提供 `createSession()`、`getViewState()` 和 `switchView()`。

`createSession()` 必须在真正创建成功后返回 `{ sessionId }`。返回空值或只表示“请求已提交”的结果会被记录为失败，避免界面显示已经续接但后台没有子会话的假成功。

CodexHost 适配器使用 `api.navigate.openThread(childSessionId)` 跟随界面，并可用 `api.session.getActive()` 读取当前会话。无法可靠判断当前视图时，请省略导航方法。其他客户端可以复用通用核心，只实现自己的创建和导航方法。

交接摘要会使用客户端传入的可见消息、任务进度和环境信息。请按需筛选字段，避免传入敏感信息。内置过滤只能识别部分常见格式。生命周期回调可能包含摘要和会话标识，请勿把整个事件写入日志。

## 本地验证

```powershell
npm test
```
