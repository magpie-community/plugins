<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/page/icon.png" width="96" height="96" alt="freecode-bridge">
</p>
<h1 align="center">freecode-bridge</h1>
<p align="center">点一下，把自己的 Freecode 桌面端接进 Magpie，给 Claude Code、Codex 等编程软件用。</p>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

## 项目说明

12 月 25 号上线的 V1.0 版本，这个反代插件保留了广告功能，因为广告是 Freecode 的收入来源。

12 月 29 号，创始人在推特直接联系了我。我们沟通下来，我觉得这个人也很真诚。因为虽然说也有广告，但是广告不是在客户端直接呈现的话，广告主这边是不会给他广告费用的。所以今天开始，把这个插件改成 MCP 调用方式。MCP 与反代不一样，MCP 工具是模拟网页操作 AI。

## 怎么用

先装好 [Magpie](https://usemagpie.ai) 和 [Freecode 桌面端](https://freecode.sh/download)，并登录 Freecode。

1. **安装插件**。在 Magpie 的插件页搜 `freecode-bridge` 安装，或者运行：

   ```bash
   magpie plugin add freecode-bridge
   ```

2. **点登录**。在 Magpie 的供应商里找到 **freecode-bridge**，点一下登录。不用填任何东西，它会自动打开 Freecode 并连好，等十几秒。
3. **选模型**。在 Magpie 里选一个 freecode 的模型，就能用了。

想先确认通不通，点 Magpie 侧边栏的 **freecode-bridge**，再点 **测试一下**。以后断开了，也在这个页面点 **连接 Freecode**。连上后，这里还会显示 **剩余额度**。

| 模型 | 说明 |
| --- | --- |
| `desktop` | 默认选项，固定用 DeepSeek |
| `deepseek-4.1-flash` | 自动切换到 DeepSeek 4.1 Flash |
| `muse-ember-1.1` | 自动切换到 Muse Ember 1.1 |

Freecode 出了新模型，在 **freecode-bridge** 页面的“高级设置”里点一下 **重新连接**，就会出现在列表里。

## 它做了什么

你在编程软件里提问，插件就在你的 Freecode 里发一条消息，Freecode 写好答案后再传回来。要读写文件、运行命令时，由你的编程软件来做。

登录、额度和广告都在官方桌面端里，插件不读取你的登录信息。页面上的剩余额度，是请桌面端读好后告诉插件的。

## 用之前看一下

- **Freecode 可以放在后面运行。** 平时插件不会把它拉到最前面，只有第一次连接、需要登录，或者在后台实在点不了按钮时才会。不过完全挡住时广告显示不出来，而广告是 Freecode 的收入来源，屏幕够大的话，尽量露出一块。
- **连续提问会慢一点。** Freecode 答完上一个，插件才会发下一个，可能要多等半分钟。
- **插件发消息时，先别点 Freecode。** 一两秒就好。你没发出去的草稿，插件不会动。
- **答案是一段一段出来的**，不是逐字出现。
- **能发图片**，一次最多 4 张，支持 PNG、JPEG、WebP 和 GIF。其他文件还不支持。
- **建议在 Freecode 里选 Ask for approval。** 这样 Freecode 自己要动文件或运行命令时，会先问你。
- **在 Mac 上测试过**，Windows 和 Linux 还没有。

这是非官方插件，账号风险自己承担。请只用自己的一个账号，不要轮换账号，不要转卖，也不要屏蔽广告，这些都是 [Freecode 条款](https://freecode.sh/terms)禁止的。

## 遇到问题

**为什么要重启 Freecode？**
如果 Freecode 是你自己先打开的，插件连不上它，点连接时会重启一次。让插件来打开就不用重启。

**提示找不到按钮，或者被弹窗挡住了**
关掉 Freecode 里的弹窗，再试一次。

**提示“停下了，但没有交回结果”**
后面会写 Freecode 显示的原因，比如额度用完了。

**提示请求太快**
这是 Freecode 的限制。插件会自己等一会儿再试，还不行就过几分钟再用。

**一直连不上**
打开页面上的“高级设置”，照着里面的内容，在 Freecode 的 Plugins → Add MCP server 里手动填一次。

**想在 Cherry Studio 等软件里直接用**
“高级设置”里有接口地址和 API Key，填进去就行。

其他问题请[提 issue](https://github.com/DaBinBinah/freecode-bridge/issues)，附上截图更好查。

## 安全

- 插件只在你的电脑上运行，外面访问不到。
- 连接后，Freecode 会开一个只限本机的调试端口（29336），插件靠它操作界面。这时电脑上的其他程序也能用这个端口，所以别在不信任的电脑上用。退出 Freecode，端口就关了。
- 高级设置里的 API Key 和 Server URL 不要发给别人。
- 你的提问和相关代码会发给 Freecode，别放密码、密钥这类内容。

## English

One click connects your own Freecode desktop app to the coding agents in [Magpie](https://usemagpie.ai). The plugin types each request into a Freecode chat, and the answer comes back over a local MCP server. Sign-in, quota and ads stay in the official app. Unofficial, use at your own risk, one personal account only.

```bash
magpie plugin add freecode-bridge
```

Then click sign in on the **freecode-bridge** provider in Magpie. There is nothing to type: it opens Freecode and connects by itself. Pick a freecode model and you are ready. Freecode can run behind your other windows, but keep it visible when you can so its ads can show. Tested on macOS only.

## License

MIT
