# Magpie 模型体检

这是一个 Magpie 页面插件，用来查看网关记录的服务模型，并在本机比较回答与参考库中各模型的相似程度。

页面标题和菜单入口都是「模型体检」。项目名使用 `magpie-model-health-check`。

## 第一次使用

选一个模型或路由组，点「开始检查」。默认使用 Dubias，先看实际路由，再看指纹排名。想核对判别能力时，选「双模型对照」并选择另一个已知模型。检查会消耗账号额度，可以中途停止，已经发出的请求仍可能计费。

| 引擎 | 方式 | 模型请求数 |
| --- | --- | ---: |
| Dubias（默认） | 单模型，三份独立回答 | 3 |
| Dubias | 双模型对照，两边各三份回答 | 6 |
| ModelTrace（高级选项） | 快速检查，两边各一份回答 | 2 |
| ModelTrace | 完整检查，两边各三份回答，另各做一次 TraceOne | 8 |

Dubias 给出的是**库内排名**，不是身份认证。百分比不含库外模型的可能性。单模型检查没有对照；如果对照未排在第一、两端实际使用同一模型，或回答不完整，就不能据此判断换模。路由组按照网关返回的具体模型核对；三次请求落到不同模型时不合并评分。

## 能做什么

- 从 Magpie `/v1/models` 读取可用模型
- 可选固定 Magpie 账号
- 读取实际服务模型、供应商和账号
- 当对照模型未被当前运行环境识别为自身时，明确说明这次不能据此判断换模
- 将历史结果保存在本机 Magpie 配置目录，并支持导出 JSON

行为指纹是统计证据。客户端版本、系统提示词、上下文、推理档位和网关协议都会造成漂移。插件不会把一次分类直接解释成后端权重已经更换，也不能单独证明模型降智。

## 安装

已安装的插件使用打包好的 `dist/plugin.js`。本地开发需要 Bun 1.5.0 或更新版本：

```bash
bun install --frozen-lockfile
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
- `MAGPIE_MODEL_HEALTH_DUBIAS_DIR`（可选，指向同一版 `unified_bank.json` 和 `shared_detector.bin` 所在的本地目录，完全离线加载）

默认在第一次启动 Dubias 检查时由 `lmfpd-sdk` 下载公共参考库，缓存为数据目录下的 `dubias.bin`。有缓存时立即使用；超过 24 小时后再次加载会在后台检查更新，下次检查生效。同一次检查共用一个参考库版本。没有可用参考库时先报错，不发模型请求。SDK 只在本机出题和评分，模型请求仍由插件通过 Magpie 发送，不将回答或网关密钥交给指纹服务。

历史记录与 JSON 导出可能包含未脱敏的账号标签。旧版记录保留原来的引擎与判定，不用新库重新评分。

## 检测口径

1. 目标和对照模型使用同一批随机挑战和相同的推理档位。
2. 每次请求使用独立的 `X-Magpie-Session`，随后读取路由元数据。
3. 目标与对照模型顺序执行，减少同一时段并发路由变化。
4. 只有对照模型在当前运行条件下通过身份指纹检查，目标的身份偏差才会进入结论。
5. `auto/模型名` 解析成同一模型的具体供应商路径时，视为路由到达，不记为走错模型。
6. 请求路由组时，页面会写明实际落到了哪个成员模型。

## 第三方数据

发布包内含 Dubias SDK；`assets/` 中包含冻结的 TraceOne 和 ModelTrace 运行时及参考数据。来源和许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 验证

`bun run check` 构建插件并运行测试。将 `DUBIAS_TEST_CACHE` 指向已有的 `dubias.bin` 文件可额外运行两项真实 SDK 集成测试。测试使用模拟网关和临时目录，不调用真实模型。

## 当前限制

- 第一版只使用 OpenAI-compatible Chat Completions 路径
- 完整模式暂不包含糖果题推理深度检查
- 页面默认只支持手动启动检测，不会后台自动消耗额度
- 不能证明隐藏权重、量化位数或上游账号策略

MIT License
