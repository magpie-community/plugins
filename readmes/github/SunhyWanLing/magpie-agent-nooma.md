# magpie-agent-nooma

Official [Magpie](https://usemagpie.ai) Agent plugin for **[Nooma](https://nooma.now/)** — a desktop AI creative workspace with visual canvas, built-in browser, and multi-assistant collaboration.

- Website & Download: <https://nooma.now/>
- Magpie Integration Docs (schema, hot-reload, loopback check & headers): <https://nooma.now/magpie.html>
- One-click open in Magpie: <https://usemagpie.ai/p/github/SunhyWanLing/magpie-agent-nooma>

## Usage (English)

1. Download and launch **Nooma** once so `~/.nooma` is initialized on your machine.
2. Install this plugin in **Magpie**:
   - Search **Nooma** under **Plugins → Discover** in Magpie, or
   - Run `magpie plugin add github:SunhyWanLing/magpie-agent-nooma`.
3. On Magpie's **Agents** page, toggle **Nooma** on and choose which models to expose.
4. In **Nooma**, open any assistant's model selector and switch the top vendor header to **Magpie**. Switching the toggle off in Magpie cleanly restores `~/.nooma/magpie-agent.json`.

## 使用方法（中文）

1. 先下载并启动一次 **[Nooma（万灵映像）](https://nooma.now/)**，软件会自动初始化本机 `~/.nooma` 检测目录。
2. 在 **Magpie（喜鹊）** 中安装本插件：
   - 在 **插件 → 发现** 里搜索 **Nooma** 直接安装，或
   - 执行 `magpie plugin add github:SunhyWanLing/magpie-agent-nooma`。
3. 切到 **Magpie** 的 **Agent** 页面，找到 **Nooma** 一行，打开右侧接入开关并按需勾选暴露给 Nooma 的模型。
4. 回到 **Nooma**，打开任意助手的模型菜单，点击顶部供应商铭牌切到 **Magpie** 即可选用模型与思考档位；关闭 Magpie 开关后自动无损还原。

## What It Writes

The plugin writes only `~/.nooma/magpie-agent.json` (`enabled`, `gatewayUrl`, `v1Url`, `apiKey`, and `models[]`). Nooma watches this file via `fs.watch`, enforces loopback-only (`127.0.0.1` / `localhost` / `[::1]`) + `/api/hello` Magpie verification, and sends `User-Agent: nooma/<version>`. See <https://nooma.now/magpie.html> for full technical details.
