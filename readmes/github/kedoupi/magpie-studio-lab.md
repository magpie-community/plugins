# <img src="assets/icon.svg" width="36" height="36" alt=""> Studio Lab for Magpie

[简体中文](README.zh-CN.md) · [Release notes](https://github.com/kedoupi/magpie-studio-lab/releases/tag/v1.4.0) · [Configuration](docs/configuration.md) · [Security](SECURITY.md) · [MIT](LICENSE)

Connect an existing [AIStudio2API](https://github.com/Mag1cFall/AIStudio2API) Playground to [Magpie](https://usemagpie.ai/). Studio Lab discovers chat models, supports ordinary and streaming replies, and lets you check account availability and connectivity from the usage card.

**[Open in Magpie](https://usemagpie.ai/p/github/kedoupi/magpie-studio-lab)** · [Download AIStudio2API first](https://github.com/Mag1cFall/AIStudio2API/releases)

<p>
  <img src="docs/images/pool.png" width="380" alt="Default pool view with two available accounts and one busy account">
  <img src="docs/images/details.png" width="380" alt="Optional details with daily requests, success rates and a cooldown for numbered accounts">
</p>

*Magpie usage cards with simulated data. The first shows the default summary. The second shows optional details with one account cooling down.*

## Get started

**Already running AIStudio2API?** Have your model API key ready. Verify that you trust the service URL and can reach it from the Magpie machine. **New to AIStudio2API?** [Install the service](https://github.com/Mag1cFall/AIStudio2API/releases), add an authorized account and start Playground. The plugin does not install or manage that service.

1. **Install the plugin.** [Open the plugin page](https://usemagpie.ai/p/github/kedoupi/magpie-studio-lab) on the machine running Magpie and allow your browser to open the app. Check that the source is `kedoupi/magpie-studio-lab`. Click **Install** if you trust it. The link opens the current repository version and installs nothing on its own.
2. **Sign in to Studio Lab.** Choose **连接已有 AIStudio2API** and enter your service URL (**服务地址**). Use the root URL or include `/v1`, for example `https://studio.example.org/team/v1`. HTTP is allowed only on loopback.
3. **Enter your model API key** (**模型 API Key**) from that service. Never enter a Google or admin password here. Magpie stores the key and normalized service address in its plugin authentication store.
4. **Verify the connection.** With default settings, choose **测试连接** on the Studio Lab usage card. Look for **已就绪** (ready) and **模型目录可读** (catalog readable) with a nonzero model count. You can then select a model in your client. This check sends no chat prompt. Actual chats can use account quota.

<details>
<summary>Can't open the app link or want to pin v1.4.0?</summary>

Choose one of these alternatives to step 1. Magpie loads the plugin with Bun. No build or `npm install` is needed.

```sh
magpie plugin add 'github:kedoupi/magpie-studio-lab#v1.4.0'
```

Alternatively, extract the [v1.4.0 source ZIP](https://github.com/kedoupi/magpie-studio-lab/archive/refs/tags/v1.4.0.zip) and run `magpie plugin add ./magpie-studio-lab-1.4.0` from its parent directory. Keep the extracted folder in place. Continue at step 2. To pin a reviewed commit, replace the tag after `#` in the GitHub command with its full commit ID.

</details>

## Choose how much to show

| Mode | What you get |
| --- | --- |
| `pool` (default) | Anonymous service status and counts when the server permits them |
| `details` | Account status, daily requests and cooldowns when already authorized |
| `authenticated` | Optional temporary admin session on an explicitly bound HTTPS service |
| `health` / `off` | Process health only / no status requests |
| `managed` | Compatibility with a separately operated local summary socket |

Start with the default. If status requires admin access, keep authentication enabled. Chats can still work with the model key. See [setup and trust boundaries](docs/configuration.md) before enabling details. Counts do not measure remaining quota.

The prompts and card text are in Chinese. **刷新状态** refreshes the card. Optional details identify accounts by number. Pools with more than five accounts show only a summary. **查看详情** shows successful, failed, canceled and rate-limited requests when details and card actions are available.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| 服务认证失败 (authentication failed) | Use the model API key for this service. Sign in again after changing the URL or port. |
| 账号统计需管理认证 (status requires admin access) | If the catalog is readable, chat may still work. Keep admin authentication enabled. |
| Empty catalog or missing models in your client | Check that Playground is running and Magpie's subscription account discovery is enabled. Refresh the catalog and check the gateway's model selection. |

A listed model may still require a different plan. Image inputs and tool calls depend on the model. Studio Lab excludes Build, image generation and transcription. AIStudio2API handles Google sign-in and account scheduling.

## Compatibility

Tested with the Magpie 0.1.6658 host and a simulated backend. Separate live tests against AIStudio2API 0.4.1 verified ordinary and streaming Flash Lite replies. See [architecture and offline tests](docs/architecture.md) and the [changelog](CHANGELOG.md).

Independent project. No affiliation with Google, Magpie or AIStudio2API. Use authorized accounts and endpoints only. Review upstream terms, costs and data policies before sending prompts.
