# Croli 本地路由 Croli Local

[Magpie](https://usemagpie.ai/) 供应商插件：把 Croli 桌面版里更受关注的海外模型——**GPT-6.1 Sol、Claude Opus 5.5、GPT-5.6 Sol、Claude Sonnet 5.5**——放到模型选择列表前面。

插件自动发现正在运行的 Croli 本机兼容接口，不把设备路由或 API Key 写进仓库。

## 默认模型顺序

1. GPT-6.1 Sol
2. Claude Opus 5.5
3. GPT-5.6 Sol
4. Claude Sonnet 5.5
5. DeepSeek V4.1 Flash

`gpt-5.6-luna` 当前在上游可能返回 HTTP 500，默认隐藏，可在插件选项中开启。

## 功能

- 自动寻找本机可用的 Croli 本地接口
- 导入 Magpie 中已有的 `CroliLocal` 自定义供应商
- 支持手动粘贴本地接口地址和 API Key
- 动态读取 `/models`
- API Key 只保存在 Magpie 账户中，不写入仓库
- 只允许 `localhost`、`127.0.0.1` 和 `::1`，防止 Key 被发送到远程主机

## 要求

- Magpie 已启用社区插件
- Croli 桌面客户端已启动并登录
- Croli 的本地兼容接口正在运行

常见本地地址形态：

```text
http://127.0.0.1:18616/r/<当前路由>/v1
```

`<当前路由>` 和 API Key 可能随 Croli 重启变化。插件会在每次请求前重新检查，不依赖固定仓库配置。

## 安装

在 Magpie 的插件发现页搜索 **Croli Local**，或运行：

```powershell
magpie plugin add github:GYSoaring/magpie-croli-local
```

## 使用

1. 启动 Croli。
2. 在 Magpie 中添加 `Croli 本地路由 Croli Local`。
3. 选择“自动发现本机 Croli”。
4. 如果自动发现不到，选择“手动导入本地地址和 Key”。

手动导入支持以下格式：

```text
http://127.0.0.1:18616/r/.../v1 | <API Key>
```

也可以分两行粘贴地址和 Key，或粘贴：

```json
{
  "baseURL": "http://127.0.0.1:18616/r/.../v1",
  "apiKey": "<API Key>"
}
```

## 自动发现来源

插件按顺序检查：

1. Magpie 已保存的账户
2. 当前进程中的 `OPENAI_BASE_URL`、`CROLI_FREE_RESOURCE_ENDPOINT` 等环境变量
3. Magpie `providers.json` 中已有的本地 `/r/.../v1` 供应商
4. Croli 数据目录中的近期日志
5. Bun 环境下的 Croli SQLite 配置

每个候选都会先请求 `/models` 验证。验证失败的项目会被忽略。

## 模型

供应商会优先显示 Croli `/models` 返回的模型。`gpt-5.6-luna` 在当前上游可能返回 HTTP 500，因此默认隐藏；可在插件选项中打开“显示不稳定模型”。

## 安全

- 仓库不含任何设备路由或 API Key。
- 自动发现只接受回环地址。
- 插件不会读取 Croli 的 Clerk 访问令牌，也不会把它发送给 Magpie。
- 如果本地接口验证失败，插件不会退回远程地址。

详见 [SECURITY.md](./SECURITY.md)。

## 开发

```powershell
npm test
npm run check
```

## 声明

这是社区维护的非官方插件，与 Croli 或 Magpie 官方无隶属关系。插件图标来自 Croli 桌面客户端自带资源，仅用于标识兼容对象；品牌权利归原权利人所有。
