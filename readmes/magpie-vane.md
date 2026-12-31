# ezio-magpie-plugins

Magpie 插件项目。首个插件是 [Vane](plugins/page-vane/README.md)，用于查看客户端请求经 Magpie 流向哪些渠道。

在 Magpie 的「插件 → 发现」搜索 Vane，或直接添加 `npm:magpie-vane`。也可以从 [GitHub Releases](https://github.com/gzers/ezio-magpie-plugins/releases) 下载 ZIP 并按本地目录安装。

[Quill](plugins/quill/README.md) 用于管理渠道模型和模板、查看速度档位回执、验证 Codex 压缩及续聊限制，安装标识为 `npm:magpie-quill`。

源码工作树维护插件包。同仓 `docs/governance-main` 分支维护需求、设计讨论和后续验收资料。

## 共享组件与独立安装包

Magpie 的 GitHub 市场按仓库识别插件，只读取默认分支根目录的 `package.json`。本仓库的市场入口指向 Vane，并以 `private: true` 防止从根目录误发包。Vane 的 npm 包和 ZIP 都从 `plugins/page-vane/` 构建。更新 Vane 包描述后运行 `node tools/sync-vane-market.mjs`，同步后可加 `--check` 复核。

`packages/ui/` 维护主题、材质、设置与节点选择器。`packages/icons/` 维护图库、图形与匹配规则。插件目录中的 `page/shared/` 由下列命令生成，Magpie 安装时可直接读取同一目录内的资源。

```sh
bun tools/build-plugin.mjs page-vane
bun tools/build-plugin.mjs page-vane --check
bun tools/build-plugin.mjs page-vane --package
bun tools/build-plugin.mjs quill --check
bun tools/build-plugin.mjs quill --package
```

共同原型使用 `node tools/sync-prototype-ui.mjs /原型目录/Vane` 同步公共 UI，追加 `--check` 核对原型与源码的资源内容。Quill 产品布局与原型分别维护，共用主题、基础控件与设置组件。

打包输出位于 `dist/`，其中包含 Vane ZIP 与 SHA-256 校验文件。组件对照页可用 `bun tools/preview-components.mjs /原型目录/Vane` 生成，打开 `dist/vane-components/components.html`。

## Vane 复测

在 `plugins/page-vane` 下运行。将 `VANE_BUN` 指向 Bun 可执行文件，`PLAYWRIGHT_MODULE` 指向已安装 Chromium 和 WebKit 的 `playwright-core` 模块。

```sh
node tests/board.cjs
node tests/route-detail.cjs
node tests/options.cjs
node tests/provider-directory.cjs
node tests/model-readings.cjs
python3 tests/hosted.py
node tests/takeover.cjs
VANE_WINDOW_POSITION=-795,0 node tests/portrait.cjs
```

`VANE_WINDOW_POSITION` 按被测竖屏在系统中的坐标调整。设置 `VANE_PACKAGE` 可让 `hosted.py` 验证解压后的制品。测试使用隔离配置和临时端口。
