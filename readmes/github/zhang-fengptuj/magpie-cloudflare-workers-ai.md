# Cloudflare Workers AI

这是一个基于官方 magpie-community/plugins 中 packages/cloudflare-workers-ai 插件的独立扩展版本。它保留官方的 Cloudflare 账号认证、聊天模型发现和用量查询，并增加 BGE-M3 向量模型与 BGE 重排序支持。

## 与官方版本的区别

| 能力 | 官方插件 | 本插件 |
|---|---|---|
| 模型发现 | 主要依赖 models.dev 中的聊天模型目录 | 保留官方发现，并显式注册 BGE-M3 与 BGE reranker |
| Embedding | 通用 /v1/embeddings 转发 | BGE-M3 通过 Magpie /v1/embeddings 返回 1024 维向量 |
| Rerank | 不处理 /v1/rerank，转发到 Cloudflare /ai/v1/rerank | 将 /v1/rerank 转为 Cloudflare /ai/run/@cf/baai/bge-reranker-base，并映射成 Cohere 兼容结果 |
| 其他行为 | 官方账号认证、聊天、用量查询 | 保留官方行为；只有目标模型的目标路径经过转换 |
| 包版本 | 官方包名和发布版本 | 独立包名与版本，可单独更新 |

## Rerank 接口转换

Magpie / Hindsight 请求使用 query、documents 和可选 top_n：

    {"model":"cloudflare-workers-ai/@cf/baai/bge-reranker-base","query":"查询文本","documents":["候选文本 1","候选文本 2"],"top_n":2}

插件将它转换为 Cloudflare Workers AI 的 query、contexts 和 top_k 请求。Cloudflare 返回的 result.response 项目为 {id, score}，插件映射为 Cohere 兼容的 results[{index, relevance_score}]。

## 开源协议

本项目采用 [MIT 许可证](LICENSE)。向量嵌入和重排序扩展由 zhang-fengptuj 署名。官方插件的[原始许可证](vendor/cloudflare-workers-ai/LICENSE)保留了 Guislabert 的版权声明。
