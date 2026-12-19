# mayimaas2all

蚂蚁数科 MaaS（[maas.antdigital.com](https://maas.antdigital.com)）的 magpie 供应商插件：把 MaaS 的 OpenAI 兼容接口接入 [magpie](https://usemagpie.ai)，所有 agent 都能用它的模型。

- 插件是 OpenCode 1.x 供应商插件形状（provider / auth / config 钩子），也兼容 OpenCode 插件加载器。
- 登录后按账号实时拉取 MaaS 模型列表（`/v1/models`，limit=100，按 `after_id` 分页取全量）；接口不可用时回退到 `models.mjs` 中的快照。

## 安装

```sh
magpie plugin add yingtianhao/mayimaas2all
magpie plugin login mayimaas
```

也可以在 magpie 应用的 插件 → 添加插件 里填仓库 `yingtianhao/mayimaas2all`，然后在供应商行登录。

## 使用

- 供应商 id 为 `mayimaas`，agent 中以 `mayimaas/<模型id>` 引用模型，例如 `mayimaas/deepseek-v4-pro`。
- 验证：

```sh
magpie plugin            # 应显示 mayimaas 已登录
magpie provider test mayimaas
```

## 密钥

登录方式为 API key（在 [MaaS 控制台](https://maas.antdigital.com) 获取）。key 由 magpie 索取并保存在它自己的配置里（`~/.config/magpie/plugin-auth.json`，权限 600），本仓库不包含任何密钥。

## 文件

- `opencode.mjs` — 插件入口：声明供应商、登录方式、按账号刷新模型列表。
- `models.mjs` — 模型兜底快照。
- `package.json` — 包信息与 magpie 上架元数据。

## License

MIT
