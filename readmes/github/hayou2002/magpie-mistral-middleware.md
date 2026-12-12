# magpie-mistral-middleware

![magpie-mistral-middleware：把客户端回放的 assistant 内容块补上 type，让 Mistral 不再返回 422；右侧是同一段消息改写前后的对比](assets/readme/hero.svg)

Magpie 网关中间件：修 Mistral 的 422。

## 问题

客户端回放上一轮 assistant 消息时，`content` 常是一个数组，其中文本块长这样：

```json
{"annotations": [], "text": "你好"}
```

缺 `type`。Mistral 的 Chat API 只接受严格的
`{"type":"text","text":"..."}`，于是整条请求被拒：

```json
{"detail":[{"type":"string_type",
  "loc":["body","messages",2,"assistant","content","str"],
  "msg":"Input should be a valid string"}]}
```

`output_text`、`input_text`、带 `logprobs` 的文本块同样会被拒。

## 做法

只在 `onProvider` 阶段、只对 provider id 或名称含 `mistral` 的请求生效，
且只改必须改的字段：

- 文本块规整成 `{"type":"text","text":"..."}`（顺带丢掉 `annotations`、`logprobs`）；
- 删掉消息级别的 `annotations`；
- `thinking`、图片、音频、文件、视频块原样保留，数组不合并成字符串；
- 已经合规的块不动，所以正常请求零改写。

其他供应商完全不受影响。

## 安装

```sh
# 把本目录拷到 Magpie 所在机器，然后：
magpie plugin add /path/to/magpie-mistral-middleware
magpie plugin list
```

需要内置插件 `middleware` 处于开启状态。装上即生效，不用重启，也不用换二进制。

## 验证

```sh
node test.mjs
```

线上实测（HK2，33 KB 请求体）：单次约 3.3 ms，0 失败；同一个请求在插件关闭时 422、开启时 200。

## 说明

- 只解决 Mistral 的格式校验。其他供应商对同样内容报 400，是它们各自的问题。
- New API 的「参数覆盖」也能做同样的规整，但通配符操作会整包重解析，
  87 KB 约 2.3 ms、337 KB 约 7.7 ms；本中间件更省，且覆盖所有通往 Mistral 的渠道。

MIT License.
