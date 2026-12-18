# magpie-ego-reader

<img src="assets/icon.svg" width="96" alt="magpie-ego-reader icon">

[![test](https://github.com/CRUDClass/magpie-ego-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/CRUDClass/magpie-ego-reader/actions/workflows/ci.yml)

一个 [Magpie](https://github.com/yetone/magpie) 的 page-reader 插件：让 `web_fetch` 用本机 [ego(lite)](https://github.com/citrolabs/ego-lite) 浏览器读取页面正文。

适合普通 HTTP 客户端被反爬验证挡住（如百度百科的 403《百度安全验证》），但真实浏览器可以打开的页面。

## 前置条件

| 组件 | 要求 |
|---|---|
| Magpie | 需要带 search-hook `read` 支持的版本；本插件在 **0.1.6651** 实测。该能力在 2026-12-04 的 [e8afcfc5](https://github.com/yetone/magpie/commit/e8afcfc5) 加入，更早的版本没有 `Read pages with`。 |
| ego(lite) | 已安装并**正在运行**；在 **0.6.5.32** 实测。下载：https://github.com/citrolabs/ego-lite |
| ego-browser CLI | `ego-browser` 在 PATH，或位于 `~/.local/bin/ego-browser`，或用 `EGO_BROWSER_BIN` 指定绝对路径。`ego-browser --version` 应能输出版本。 |
| 系统 | macOS 已实测；ego(lite) 官方支持 macOS 和 Windows（Windows 未在本插件实测）；Linux 暂不在 ego(lite) 支持范围内。 |
| 网络 | 能正常访问要读的 URL（在 ego(lite) 中能打开）。 |
| 搜索 API | 可选：只读已知 URL 不需要；要继续用 `web_search` 时，另行配置 SearXNG / Tavily / Brave 等搜索 API。 |
| Node.js | 只有开发和测试需要，要求 >=20。运行时由 Magpie 自带的 Bun 执行，安装插件不需要 Node。 |

安装前自检：

```sh
magpie --version        # 需为带 read hook 的版本，实测 0.1.6651
ego-browser --version   # 实测 0.6.5.32
ego-browser nodejs -e "console.log('ok')"
```

若 `ego-browser` 不在上述位置，请在**启动 Magpie 前**把它设进环境；已经运行的 app 不会自动拿到新的环境变量：

```sh
export EGO_BROWSER_BIN="$HOME/.local/bin/ego-browser"
```

## 工作原理

Magpie 的 `web_fetch` 先看 **Settings → Models → Web search → Advanced → Read pages with**（`settings.json` 的 `pageReader`）。
本插件注册一个带 `read` hook 的 search API 条目、id 为 `ego-lite`：

1. Magpie 把 URL 交给插件：`read({ url })`
2. 插件运行 `ego-browser nodejs`，新建临时 task space 并 `page.goto(url)`
3. `page.evaluate` 取 `document.title`、`location.href` 和页面正文（优先 `main, article, #J-lemma-content`，否则 `document.body.innerText`）
4. `task.finish({ keep: [] })` 关闭 task space，返回 `{ title, url, text }`

它只读传入的 URL：不搜索、不跟链接、不读已有标签页。Magpie 仍会在交给插件前检查它是不是公网地址。

## 安装

```sh
magpie plugin add github:CRUDClass/magpie-ego-reader
magpie search add ego-lite
```

然后在 **Settings → Models → Web search → Advanced → Read pages with** 选择 **Ego Lite Reader**。
等价于在 `~/.config/magpie/settings.json` 设置 `"pageReader": "magpie-ego-reader:ego-lite"`。

本地目录安装：`magpie plugin add /path/to/magpie-ego-reader`。

### 安装后验证

```sh
magpie plugin list       # 显示 github:CRUDClass/magpie-ego-reader (...) on，且无加载错误
magpie search            # 应出现 Ego Lite Reader（no key）
jq -r .pageReader ~/.config/magpie/settings.json   # 应为 magpie-ego-reader:ego-lite
```

然后用 Agent 调一次之前 403 的 URL：`web_fetch` 应返回页面标题和正文。

## 注意

- **这不是搜索源**：`execute()` 返回空数组。它出现在 search API 列表，只是因为 Magpie 目前只从那里找带 `read` hook 的条目。`web_search` 仍需要另一个搜索 API（如 SearXNG、Tavily、Brave）。
- 关掉这个 `ego-lite` 条目后 pageReader 找不到它，`web_fetch` 会退回 Magpie 自带的 HTTP 抓取（百度百科会重新 403）。
- 每次读页会在 ego(lite) 开一个临时 task space，读完后关闭。
- 会使用你的 ego(lite) 登录态 / cookie；请只读你有权访问的页面。
- 单次读页超时 9.5 秒（Magpie 给插件 reader 的单次预算是 10 秒）；失败或超时会回退 Magpie 自带 fetch。
- 只取页面 `innerText`，不下载图片，不解析 PDF。

## 故障排查

| 现象 | 处理 |
|---|---|
| `web_fetch` 仍报 403 | 确认 `jq -r .pageReader ~/.config/magpie/settings.json` 为 `magpie-ego-reader:ego-lite`；`magpie search` 里 Ego Lite Reader 不是 `off`。 |
| `magpie search` 看不到 Reader | 插件未加载；看 `magpie plugin list` / `magpie plugin --json` 里的加载错误，确认 `package.json` 在仓库根、`main` 指向 `index.mjs`。 |
| `could not start ego-browser` | 没装 ego(lite) 或 `ego-browser` 不在 PATH；设置 `EGO_BROWSER_BIN` 后重启 Magpie。 |
| `ego-browser gave no result` | ego(lite) 未运行，或它的 nodejs 脚本报错；错误消息末尾带 stderr 摘要。 |
| `read took longer than 9500 ms` | 页面加载超过 9.5 秒，Magpie 随后回退到自带 fetch。 |
| `web_search` 报 `Reader found nothing` | 搜索 API 列表里只有这个读页条目；请另配 SearXNG / Tavily / Brave 等搜索 API。 |

## 卸载

1. 把 **Read pages with** 改回 Magpie 默认（清掉 `pageReader`）。
2. `magpie plugin list` 找到插件名后移除（也可在 Plugins → Installed 里移除）。

## 自动发布

`.github/workflows/publish.yml` 在推送 `v*` tag 时运行：先核对 tag 是否等于 `v` + `package.json` 的 version，再 `npm ci`、`npm test`，最后用 npm Trusted Publishing (OIDC) 执行 `npm publish`，不需要长期 token。

首次需要把该 workflow 绑成受信任发布者（在 npmjs.com 的 Trusted Publisher，或在本机执行一次，需 2FA）：

```sh
npm trust github magpie-ego-reader --file publish.yml --repository CRUDClass/magpie-ego-reader --allow-publish --registry=https://registry.npmjs.org
```

然后推送 tag 即可：

```sh
git tag vX.Y.Z
git push origin vX.Y.Z
```

## 插件规范符合性

- 仓库根有 `package.json`；`main` 指向 `index.mjs`，入口只导出默认 async 函数（不导出 helper，helper 在 `src/ego.mjs`，符合“入口的每个导出函数都会被当作插件调用”的规则）。
- 返回 `{ search: { "ego-lite": { name, keyOptional: true, execute, read } } }`：符合 [search hook 约定](https://github.com/yetone/magpie/blob/main/docs/subsystems/plugin-tools.md)（`read({url,key,base},ctx)` 返回 text 或 `{title,url,text}`）。
- `magpie.name` 一行 ≤80 字节；`magpie.summary` 的 en/zh 各一行 ≤300 字节。
- 无运行时依赖、无 install script；Magpie 用自带 Bun 加载。
- GitHub 仓库话题含 `magpie-plugin`；`LICENSE` 为 MIT，`repository` 与 npm 包元数据一致。
- 不写死任何本机路径：`ego-browser` 从 `EGO_BROWSER_BIN`、`PATH` 和 `$HOME/.local/bin` 查；Windows 可在 `EGO_BROWSER_BIN` 里放 `ego-browser.exe` 的完整路径。

## 实测页面

`EGO_E2E=1` 的测试除了百度百科回归，还真实读取了：example.com、Python.org、RFC 9110 长文（>10 万字符）、Hacker News、httpbin（无 title 页面）、百度首页、MDN `Document.title`、GitHub 仓库页，以及一个本地 JavaScript 渲染 fixture。共 10 项通过。

## 开发

```sh
node --test test/hook.test.mjs test/ego.test.mjs test/package.test.mjs   # 单元与规范测试
EGO_E2E=1 node --test test/live.test.mjs                                 # 需正在运行的 ego(lite)
```

## License

MIT