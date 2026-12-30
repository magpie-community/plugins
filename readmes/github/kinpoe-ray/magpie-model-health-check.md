# Magpie 模型指纹与路由体检

这是一个 Magpie Page 插件，用于在同一条 Magpie 链路上比较目标模型和对照模型。页面会记录请求模型、实际服务模型、账号、耗时、token 统计和行为指纹结果。

插件的页面标题是「模型指纹与路由体检」，菜单入口是「模型体检」。项目名使用 `magpie-model-health-check`。

## 能做什么

- 从 Magpie `/v1/models` 读取可用模型
- 可选固定 Magpie 账号
- 快速模式分别给目标和对照模型发送一轮 ModelTrace 探针
- 完整模式发送三轮 ModelTrace，并各发送一轮 TraceOne
- 读取 `X-Magpie-Model`、`X-Magpie-Provider` 和 `/v1/magpie/route` 的实际路由信息
- 当对照模型未被当前运行环境识别为自身时，明确显示「当前环境无法判别模型身份」
- 将历史结果保存在本机 Magpie 配置目录，并支持导出 JSON

行为指纹是统计证据。CLI 版本、系统提示词、上下文、推理档位和网关协议都会造成漂移。插件不会把一次分类直接解释成后端权重已经更换。

## 安装

本地开发版本可以直接从项目目录运行：

```bash
bun run build
bun src/cli.js
```

然后打开 `http://127.0.0.1:3489/`。正常安装时，Magpie 会根据 `package.json` 里的 `magpie.page` 启动本地服务，并从插件页面进入。

公开仓库是 `https://github.com/kinpoe-ray/magpie-model-health-check`，带有 `magpie-plugin` topic。其他设备可以在 Magpie 的「插件 → 发现」中搜索 `magpie-model-health-check`，也可以使用命令安装：

```bash
magpie plugin add github:kinpoe-ray/magpie-model-health-check
```

Magpie 社区仓库建议个人插件保留在自己的仓库中。

## 配置

默认网关是 `http://127.0.0.1:3425`，默认服务端口是 `3489`。可以通过 Magpie 插件选项或环境变量覆盖：

- `MAGPIE_MODEL_HEALTH_GATEWAY`
- `MAGPIE_MODEL_HEALTH_PORT`
- `MAGPIE_MODEL_HEALTH_API_KEY`
- `MAGPIE_MODEL_HEALTH_DATA_DIR`

账号标识和网关密钥只在本地服务内使用。历史记录会保存脱敏前由 Magpie 返回的账号标签，因此应把本机配置目录视为私人数据。

## 检测口径

1. 目标和对照模型使用同一批随机挑战和相同的推理档位。
2. 每次请求使用独立的 `X-Magpie-Session`，随后读取路由元数据。
3. 目标与对照模型顺序执行，减少同一时段并发路由变化。
4. 只有对照模型在当前运行条件下通过身份指纹检查，目标的身份偏差才会进入结论。
5. 实际服务模型和请求模型不一致时，优先提示路由异常。

## 第三方数据

`assets/` 中包含冻结的 TraceOne 和 ModelTrace 运行时及参考数据。来源和许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 当前限制

- 第一版只使用 OpenAI-compatible Chat Completions 路径
- 完整模式暂不包含糖果题推理深度 canary
- 页面默认只支持手动启动检测，不会后台自动消耗额度
- 不能证明隐藏权重、量化位数或上游账号策略

MIT License
