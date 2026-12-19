# @simular-ai/tools-simular-box

[box by Simular](https://box.simular.ai) gives an agent its own cloud Linux computer with Chrome, a shell and a desktop. This plugin makes box's tools available to every agent [magpie](https://usemagpie.ai) connects. You sign in to box once in magpie, and every agent can use your box.

```sh
magpie plugin add @simular-ai/tools-simular-box
magpie plugin login simular-box          # opens box sign-in in the browser
```

Sign-in has three options:

- **Sign in to box** (default) grants access to your boxes only (OAuth scope `boxes`).
- **Sign in to box (with connected accounts)** also grants the accounts you connected to box, such as Gmail and GitHub (scope `boxes connect`). Pick it only if your agents need box's connector tools.
- **box personal key** (`cb_...`, from box.simular.ai): `magpie plugin login simular-box api`, or set `BOX_API_KEY` in the environment. A key reaches your boxes only, never your connected accounts.

magpie serves the tools on its MCP server, `/mcp/magpie/tools`, named `simular-box_<tool>`: for example `simular-box_shell`, `simular-box_screenshot`, `simular-box_browser_fetch` and `simular-box_status` (box's own `box_` prefix is not repeated). The `simular-` part keeps them apart from other services named Box.

## How it works

- Each call goes to box's MCP server, `https://mcp.box.simular.ai/mcp`, signed in as you. The plugin itself runs no box logic, so new box features arrive without a plugin update.
- Sign-in is OAuth 2.1 with PKCE and a loopback callback on `127.0.0.1`. Each sign-in registers a public client named "box for Magpie" with box; nothing about it is kept. magpie keeps the tokens in its `plugin-auth.json`, and the plugin renews them when they expire (box rotates refresh tokens, so renewals are serialized).
- The tool list shown at startup comes from the last live list (kept in magpie's config folder as `simular-box-tools.json`), or else from the copy in this package (`box-tools.json`). Loading the plugin never waits on the network. `simular-box_list_tools` reads the live list, and `simular-box_call_tool` runs a tool box added after magpie started.
- Images, such as screenshots, reach the agent as images on magpie 0.1.6446 and later. Older magpie passes tool results as text only: there each image is saved under the system temp folder (`magpie-box/`) and the result gives its path.

## Limits

- magpie before 0.1.6446 stops a tool call after 55 seconds; later versions allow 10 minutes. On an older magpie, long `gui_plan` or `script_run` calls are cut off at 55 seconds, and the box may still finish the work.
- Tool results, including web page text that box read, are untrusted content for the agent.

## Releasing

Bump `version` in `package.json` and `USER_AGENT` in `src/types.mjs`, merge to `main`, then push a tag `vX.Y.Z`. The release workflow publishes to npm with trusted publishing.

## Test

```sh
node --test tests/*.test.mjs
```

The tests run against a local fake of box's MCP server. They make no network calls.

## 中文

把 [box by Simular](https://box.simular.ai)（给 agent 用的云端 Linux 电脑：Chrome、终端、桌面）提供给 magpie 连接的每个 agent。在 magpie 里登录一次 box（浏览器登录，默认只授权 box 本身；要用 Gmail、GitHub 等已连接账号的工具时选 "with connected accounts"；也可以粘贴 `cb_` 开头的个人 key），所有 agent 都能用你的 box。工具名是 `simular-box_shell`、`simular-box_screenshot` 等。magpie 0.1.6446 及以后，截图直接作为图片交给 agent，单次工具调用最长 10 分钟；更早的版本截图存成本机文件并给出路径，单次调用最长 55 秒。
