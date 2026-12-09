# Magpie Agent for egent

这个插件把 Magpie 的网关地址、访问密钥和选中的模型写进 egent 自己的配置
`~/.egent/config.json`，在 Magpie 的 Agents 页面给 egent 一行：能识别本机是否装了
egent、能选模型，断开时把原来填的模型和来源还回去。

插件不写 egent 的数据库、会话或日志，也不改 egent 的代码；请求正文按模型请求正常
经过 Magpie 网关。egent 只读自己的 `config.json`，不认识 `magpie.json`、桥接文件
或任何 Magpie 专属状态。

## 安装

本机安装，指向这个仓库目录即可：

```sh
magpie plugin add ./magpie-agent-egent
```

推上 GitHub 后给仓库加上 `magpie-plugin` topic，它就会出现在 Magpie 的
Plugins → Discover → Unofficial 里，别人也能直接按仓库地址装。

装好后在 Magpie 的 Agents 页面找到 **egent**，接入并选一个模型。egent 在启动时读
配置，所以改完或断开后重启 egent 生效。

## 写进去的内容

Magpie 直接编辑 egent 的配置，只碰它自己写的几个键：

```json
{
  "llm": {
    "provider": "openai",
    "base_url": "http://127.0.0.1:3425/v1",
    "api_key": "magpie-egent"
  }
}
```

- `base_url` 是网关的 `/v1` 地址。egent 自己在这上面加 `/responses` 和 `/models`，
  所以这里必须带 `/v1`，不能只写端口。
- `api_key` 是 Magpie 给 egent 这一行生成的网关密钥 `magpie-egent`，请求因此在
  Magpie 的 Usage 里算作 egent。
- `provider` 固定 `openai`：网关的 Responses 接口就是 egent 的 openai 适配器用的
  那一个。

`model` 写在 `llm.model`，用的是 Magpie 目录里的 id（形如 `codex/gpt-6.1-sol`），
egent 原样发给网关，网关按 `provider/model` 路由。

egent 其余的设置（时区、存储、上下文压缩、可观测性、MCP…）和注释保持原样。断开
Magpie 时只恢复这三个键和 `llm.model` 在接入前的值，接入期间由 egent 或用户改的
其他内容不动，未接入时不写 egent 的任何文件。

注意 egent 自己的开发模式：如果 **当前工作目录**里有 `.env` 且含任意 `EGENT_` 变量，
egent 只读那份 `.env` 和进程环境变量，完全不看 `~/.egent/config.json`。在 egent 源码
仓库里 `go run .` 就是这样，此时 Magpie 写进去的值不生效；用装好的 `egent` 命令、或在
没有这种 `.env` 的目录里运行，才按上面那份配置走。

## 本机识别与设置

Magpie 用 `~/.egent` 这个目录（Windows 下同样是用户目录里的 `.egent`，由 egent 首次
运行时创建）判断本机是否装了 egent，也在 PATH 上找 `egent` 命令。egent 三个平台用
同一个配置文件，所以插件只有一个 Agent 文件 `agents/egent.mjs`，不按平台拆三份。

Settings 框里还能开关 egent 自己的联网搜索（`llm.web_search`）：这是 egent 的值，
Magpie 只读只写这一项，不写默认值，断开时也不动它。

## 权限与隐私

- 网关密钥只写进 `~/.egent/config.json`，随文件权限（`0600`，由 Magpie 的写入方式
  保留）留在本机，不写进插件、不写进日志、不发给第三方。
- 插件不带自己的运行时：没有 `main`、没有 `exports`，全部逻辑由 Magpie 执行，不用
  Bun 起进程，也不用轮询文件。

## 图标

两处图标都是自包含的 data URL，取自 egent 官网的 `favicon.svg`，按官网
`make-icons.py` 的方式固定深色皮肤（`#25103a`，即 favicon.ico 用的那一版），并把
viewBox 外扩 6% 让头像四边留白一致；两处都不依赖外网：

- `package.json` 的 `magpie.icon`：24×24 viewBox、圆角矩形 `rx="7.636"` 裁切的 SVG，
  控制“插件 → 已安装”卡片。
- `agents/egent.mjs` 的 `agent.icon`：128×128 RGBA PNG，四角 alpha 为 0，控制
  “使用 → Agent”列表行；源图同时放在 `assets/egent.png`（256×256）和
  `assets/egent.svg`（矢量，头顶留白一致）。

因为图标是 data URL，改了图内容就变了哈希，Magpie 的图标缓存自然失效，不必像引用
仓库 URL 那样跟着版本 tag 同步。

## 开发

```sh
npm test
```

测试覆盖 Magpie 对 Agent 描述符的约束（id、格式、settings 不碰 Magpie 自己的键）、
`connect` 写出的三个键、两处图标的圆角与透明度，以及发布包里该有的文件。

想让 Magpie 自己的代码来验证，见 [`test/magpie/README.md`](test/magpie/README.md)：
五份探针跑在 Magpie 源码里，分别过一遍它的加载器（`agentplug.Compile`）、行适配
（`plugged()`）、图标收取（`PluginOwnIcon`）和配置写入（`edit.SetJSON`）；另有一份
程序按 Magpie 的原查询跑一遍 Discover，确认 `magpie-plugin` topic 能让它找到这个仓库。
