# magpie-river-daemon

River Pilot 免费模型的 magpie / OpenCode provider 插件。

## 路线

不抽 OAuth、不伪造官方客户端请求。插件只调用本机官方
`river-pilot-daemon` 的 CLI 新开线程，推理请求由官方 daemon 自己
发出，账号、轨迹共享、额度全走官方口径。同一条对话的后续请求只把增量发回原线程（链式哈希账本认历史前缀，
`sessionReuse` 默认开），线程自己记得上下文，不用重发全量历史；
换模型/工具集或账本没命中才新开线程。非真流式（回复攒齐后一次
发，期间发 keepalive），工具调用是提示词模拟。

## 模型

- `river/deepseek-v4.1-flash-1214`
- `river/kimi-k3.1-pro`
- `river/gpt-6.3-astra`
- `river/claude-opus-5-6`
- `river/gemini-4-neon`

免费条件是开启模型轨迹共享（对话/代码轨迹用于训练），私密项目
不要走这个插件。

## 请求前版本判断

每次调用先读 daemon status 的 build 号，再拉官方 channel 指针
（GitHub release `river-pilot/latest` 的 `body.build_id`）对比：

- 与最新版一致 / 比最新版新：放行
- 旧的天数 ≤ `versionGraceDays`（默认 1）：放行
- 发现旧版：先自动更新（官方 installer fetch 拉新版、切 current、
  重启 daemon，登录态与线程不受影响），更新完再发请求
- 自动更新失败且旧超过宽限：报 426 `client_required` 风格错误，
  不发请求，避免旧 build 撞服务端版本门导致会话被吊销
- 指针拉不到（网络问题）：放行，daemon 本身是官方客户端

`versionGraceDays` 设 0 即严格要求与最新版完全一致。

## 前提

- 本机已装 river-pilot-daemon 且已登录（`sign-in code river`），
  轨迹共享已开
- daemon 没跑时插件会自动 `start` 一次

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `daemonPath` | `~/.local/share/river-pilot/daemon/current/river-pilot-daemon` | daemon 二进制路径 |
| `cwd` | `~/workspace/river-pilot/test-ws`（不存在则 home） | 线程工作目录 |
| `effort` | `low` | 默认推理强度 |
| `sessionReuse` | `true` | 同一条线程续聊，只发增量 |
| `autoUpdate` | `true` | 发现 daemon 旧版自动更新 |
| `installerPath` | `~/.local/bin/river-pilot-installer` | 官方 installer 路径 |
| `versionCheck` | `true` | 是否做请求前版本判断 |
| `versionGraceDays` | `1` | build 旧几天内仍放行 |
| `timeoutMs` | `600000` | 单请求超时 |
