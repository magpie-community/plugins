# @magpie-community/page-vibe-astock

magpie 里的一个说明页：把 [Vibe AStock](https://github.com/simonlin1212/vibe-astock) 接到本网关。

安装：**Plugins › Discover** 搜 “Vibe AStock”，或

```sh
magpie plugin add @magpie-community/page-vibe-astock
magpie plugin
```

## 页面做什么

四步，全部是复制和说明：

1. 网关地址（默认 `http://127.0.0.1:3425/v1`，并指向 magpie 的 设置 → Gateway URL）。
2. 不装任何东西的走法：Vibe AStock 的「接入 AI → API 接入」里选「其它 OpenAI 兼容端点」，
   填 Base URL、一个模型 id、key `magpie`。三项都放在只读输入框里，点一下即可全选。
3. 可选的 `npx vibe-astock-magpie install`：把网关的模型放进下拉。页面明说它会改 Vibe AStock 源码里的
   三个文件、`git pull` 可能冲突，`uninstall` 可以撤回，`--no-ui` 则只写配置。
4. 点「测试并保存」。

语言跟随 magpie（`magpie.theme.lang`，`onTheme` 时更新），颜色与字体用 `--magpie-*` 变量，深浅色不用自己判断。

## 权限与网络

- `permissions` 是空数组：不读用量、模型、账号，不碰会话与资料库。
- 不发任何请求：页面里没有 `fetch` / `XHR` / `WebSocket`；框的 CSP 本身也是 `connect-src 'none'`。
- 只加载 `_magpie/bridge.js`（magpie 要求页面在 10 秒内通过它报到，否则显示「此页面已停止工作」）和本目录的脚本。
- 没有内联 `<script>` 或 `<style>`，不引外部字体和图片。

## 复制

magpie 的页面跑在 `sandbox="allow-scripts"` 的框里，Windows 上的 Chromium 会拒绝 `navigator.clipboard`。
所以每个值都在只读输入框里：点按钮复制，失败时按钮改显示「已选中，按 Ctrl+C」，输入框本身点一下就全选。

## 检查

```sh
bun test
```

覆盖：`permissions` 为空、脚本里没有 `magpie.read` 与联网入口、桥在本页脚本之前加载、没有内联脚本、
每个 `data-i18n` 的键中英都有、页面里没有写死模型名。

配套的 Vibe AStock 侧插件（provider 模板、模型清单、兼容性实测）在
[vibe-astock-magpie](https://github.com/lee-lipeng/vibe-astock-magpie)。
