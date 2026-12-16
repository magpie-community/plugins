# 腾讯 Marvis · magpie 供应商插件

把腾讯 Marvis 的模型接进 magpie 的供应商插件。
非官方插件，与腾讯公司无关。

**平台：**

- **Windows**：`native/win32/` 的 4 个文件（`beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll`）
- **macOS（Apple Silicon）**：`native/darwin/` 的 `beacon_napi.node` 和同目录的 `BeaconAPI_Base.framework`（从 `/Applications/Marvis.app` 提取，详见 `native/darwin/README.md`）

`native/` 按平台分目录、随插件打包，运行时只读插件内的这些文件。

## 在 magpie 里安装

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 在安装地址里填：

   ```
   https://github.com/zhuweiyou/magpie-marvis
   ```

3. 装好后到 **设置 → 供应商**，启用 **腾讯 Marvis TENCENT**
4. 在该供应商下点 **添加账号**，用 QQ / 微信登录
5. 在模型列表里选一个 `marvis/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add https://github.com/zhuweiyou/magpie-marvis
magpie plugin login marvis
magpie provider on marvis
```

## 提供的模型

共 8 个模型（模型列表里以 `marvis/` 开头）：

- `deepseek-v4-1-flash-261017`（主路由）
- `deepseek-v4-1-flash-261017-antidowngrade`（防降级路由）
- `deepseek-v4-flash-ga-260731`
- `hy3`
- `claude-sonnet-4-6`
- `claude-opus-4-6`
- `gpt-5.4-2026-03-05`
- `HY-Vision-2.0-instruct`

## 常见问题

- **`503 header_unavailable`**：检查插件目录的 native 文件是否齐全 —— Windows 看 `native/win32/` 下的 4 个文件；macOS 看 `native/darwin/` 下的 `beacon_napi.node` 和同目录的 `BeaconAPI_Base.framework`。
- **`403 risk_blocked`（4100404）**：上游风控拦截，不是登录失效。先停用等待冷却，不要连续重试。
- **登录过期**：重新走一遍「添加账号」的登录方式。
- **主路由答非所问 / 模型被换**：账号可能被服务端改路由到旧快照 `deepseek-v4-flash-ga-260731`，可改用 `deepseek-v4-1-flash-261017-antidowngrade` 槽位。
