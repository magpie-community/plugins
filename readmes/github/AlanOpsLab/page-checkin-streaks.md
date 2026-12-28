# 签到连胜 / Check-in Streaks

magpie 里的一个页面插件：各插件的每日签到、连胜天数和积分，一页看完。

数据来自 magpie 配置目录的 `plugin-checkin.json`（只读，就是 magpie 自己的签到记录），页面服务只监听 `127.0.0.1`，不访问任何网络。

![screenshot](docs/screenshot.png)

<!-- 上面截图位待补：装好后从 magpie 窗口截一张放进来。 -->

## 看什么

- **每个账号一张卡**：连胜天数（🔥 N）、今天的结果（已领取 / 签到失败 / 不适用 / 无可领 / 待签到）、近 14 天点阵（悬停看每天详情）、近 7 天和近 30 天积分
- **页头汇总**：今天已领几个 / 共几个、几个连胜中、近 7 天与 30 天积分合计
- 每 60 秒自动刷新，也可手动刷新

## 连胜怎么算

从**今天**（今天已领取）或**昨天**（今天还没领、不适用、无可领）往前，数连续「已领取」的天数。中间任何一天**没有记录**或**签到失败**，链就断在那里。本机算的连胜和厂商 App 里的 streak 可能不同（口径不同），以页面为准说明即可。

## 安装

**方式一（推荐，作者自己的仓库）**：把本目录放到一个 GitHub 仓库并打上 `magpie-plugin` topic，magpie 的插件页几分钟内就会列出它。

**方式二（本机直装）**：

```sh
magpie plugin add ./packages/page-checkin-streaks
```

装好后出现在 magpie 窗口左侧 Plugins → 签到连胜。端口默认 `3523`，可在插件 Options 里改。

## 开发与测试

```sh
node --test test/        # 报告计算 + 服务守卫（8 个用例）
MAGPIE_CONFIG_DIR=~/.config/magpie node serve.mjs   # 手动起服务看 ui/
```

## 结构

| 文件 | 作用 |
|---|---|
| `index.mjs` | 宿主入口：`export default {id, server}`，在 magpie 的插件宿主里启动页面服务 |
| `lib/server.mjs` | `127.0.0.1` HTTP 服务：`/api/report`（页面口令防护）+ 托管 `ui/` |
| `lib/report.mjs` | 纯计算：按天去重、连胜、积分合计、14 天点阵 |
| `page/` | 带路页：把 magpie 框架导航到本地服务（口令只随导航注入） |
| `ui/` | 实际页面：卡片布局，跟随 magpie 明暗主题与中英文 |

## 隐私

服务只读 magpie 配置目录里的 `plugin-checkin.json` 这一个文件；页面跑在 magpie 的沙箱框架里，`connect-src 'none'`，除了本机服务哪也连不了；API 每次请求都带页面口令，其它来源一律拒绝。

## License

MIT
