# 额度到期看板

在 Magpie 窗口里集中查看所有已登录账户的额度重置、积分作废和套餐到期时间。界面为中文。

## 功能

- 按账户展示额度窗口、已用比例、重置时间、积分作废时间和余额。
- 3 天内到期的积分全部展开；3 天之后最多再显示最近 3 条。
- WorkBuddy 显示积分来源、剩余数量和精确到期时间。
- Trae CN 与 Trae Global 按 Trae 客户端的做法，列出最近到期的 3 个积分批次。
- 支持最近到期、供应商和已用比例排序。
- 支持搜索账号或供应商、按平台筛选、按 1/3/7/30 天筛选，以及一键清除筛选。
- 支持只看存在积分作废时间的账户。

## 安装

```sh
magpie plugin add @magpie-community/page-quota-expiry
```

安装后，在 Magpie 的「插件 › 已安装」中打开「额度到期」。

## 数据与权限

页面本身不连接网络，也不使用 `magpie.read()`。页面先打开插件自带的带路页，再进入绑定在 `127.0.0.1` 的本机服务。服务只接受 loopback Host（含端口）与页面自己的 Origin（沙盒框架的 `null` 或服务自身地址）的请求；数据接口还要每次启动生成的 token。

| 数据 | 来源 |
| --- | --- |
| 账户、额度窗口、重置和余额 | Magpie 网关 `/v1/magpie/quotas` |
| Trae CN / Trae Global 积分批次 | Magpie 网关，由 Trae 插件把每个未到期批次作为只展示的额度窗口返回 |
| WorkBuddy 积分批次 | Magpie 网关，由 WorkBuddy 插件把每个未到期积分包作为只展示的额度窗口返回 |
| 供应商名称和图标 | `plugin-providers.json`；没有图标时用首字母的轻量 SVG，Trae 用单色 SVG 并按主题着色 |

宿主只请求 Magpie 网关的 `/v1/magpie/quotas`（另有一次只到本机回环 `/api/ping` 的探测，用来复用旧实例占着的端口），不读取任何登录凭据，也不直接联系 Trae 或 WorkBuddy。网关地址优先取 `MAGPIE_ADDR`，否则读 `gateway.json`，再退回默认端口。页面的刷新会跳过服务自身 60 秒的读数缓存；网关仍可能返回一分钟内的缓存读数。

## 配置

本机服务默认监听 `127.0.0.1:3518`。如果端口冲突，可以在插件选项中修改 `port`。旧实例仍占着端口时会先复用它，并在它退出后接管。

## 卸载

```sh
magpie plugin remove @magpie-community/page-quota-expiry
```

## License

MIT
