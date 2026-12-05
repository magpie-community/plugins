# magpie-plugins

自用的 [Magpie](https://github.com/yetone/magpie) 插件集合。

## 插件列表

| 目录 | 插件 | 说明 |
| --- | --- | --- |
| [`plugins/random-checkin/`](plugins/random-checkin/) | 随机签到 | 按渠道/账号在每天的时间区间内随机时刻自动签到，替代 magpie 内置的统一签到 |

## 安装

```bash
magpie plugin add github:Helix3781/magpie-plugins
```

或手动编辑 `~/.config/magpie/plugins.json`：

```json
{ "spec": "github:Helix3781/magpie-plugins" }
```

## 仓库结构

```
index.mjs              仓库入口：把各子插件转出去，magpie 加载它时子插件一起加载
plugins/<名字>/        每个子插件一个目录，各有自己的 package.json
```

### 为什么是这个结构

Magpie 安装 GitHub 插件走的是 `bun add`，而 **bun 不支持 git 依赖的子目录**：
`github:owner/repo/path`、`github:owner/repo#path`、`github:owner/repo#workspace:pkg`
实测全部 404（bun 会把 `#` 后面当 tarball 的 ref 去 codeload 取）。

所以「一个仓库 = 一个可被 magpie 装上的插件」是能成立的；要放多个插件时：

- 仓库根做成一个可加载的插件（有自己的 `package.json` + `index.mjs`），
  入口把子插件的 `server` 转发出去——magpie 的插件宿主看到模块导出的带
  `server` 的对象，就会当成各自的插件加载；
- 想只装其中一个子插件，用本地路径装：
  `magpie plugin add /path/to/magpie-plugins/plugins/random-checkin`。

## 许可

MIT
