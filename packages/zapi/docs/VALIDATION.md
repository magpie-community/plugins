# 审查版验收

| 入口 | 核对项目 |
| --- | --- |
| `npm test` | 用合成数据验证独立余额、零与缺失值、模型显示名、API 权限、缓存、连通性和签到。 |
| `npm run smoke:accounts` | 启动隔离 Magpie，读取两个合成账号的余额、模型目录、官网样本与 API 开关。 |
| `npm run smoke:magpie` | 在临时配置中加载供应商。也可运行 `node scripts/smoke-magpie.mjs <解包后的插件目录>` 检查实际安装包。 |
| `npm run check:release` | 扫描 Git 文件列表、源码和 npm 发布清单。 |

Claude Code 可运行 `magpie statusline zapi-connect` 核对页脚文本。Codex 可运行 `magpie codex statusline` 检查开关，重新打开 CLI 后用经过 Magpie 的 Z-API 会话核对实际页脚。账户余额来自上次读取的网站数据。官网连通性展示站点样本，实际推理取决于所选账号和线路。
