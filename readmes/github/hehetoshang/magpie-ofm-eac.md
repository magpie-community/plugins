# magpie-ofm-eac

让 Magpie 独立使用 **Our Free Model（OFM）EAC 免费渠道**。插件自带 EAC 车道凭据与协议实现，**不需要 OFM 进程在运行，也不读取 OFM 安装目录**。

仓库：<https://github.com/hehetoshang/magpie-ofm-eac> · 许可：MIT · 作者：hehetoshang

## 工作方式（独立运行）

- 插件内置 OFM 的密封凭据（`src/vault-data.mjs` / `src/vault-anchor.mjs`）和 EAC 网关固定根证书（`src/eac-ca.mjs`），在自身进程内解封 EAC 网关凭据；
- 请求按 OFM 的协议签名（`x-ofm-timestamp` / `x-ofm-signature` 的 HMAC-SHA256 + `x-ofm-user`），直连 EAC 网关；
- GitHub 登录 + Star 校验在插件页面内完成（与 OFM 相同的网关流程 `/auth/github/start` → 浏览器授权 → `/auth/poll`），登录令牌保存在插件自己的数据目录 `~/.magpie-ofm-eac/eac-user.json`；
- 首次运行如果插件目录尚无登录，会只读兼容读取旧的 `~/.our-free-model/eac-user.json`。

## 页面

插件通过 `magpie.page.service` 在本机 `127.0.0.1:37999` 启动页面服务（`page/index.html` + `page/boot.js` 只负责跳转，带重试与地址兜底），页面主题跟随 Magpie（浅色/深色 + Magpie 设计令牌），顶部用与「模型指纹」插件同款的分段 tab 栏：

- **EAC 免费渠道**：授权卡片（已授权 / 未授权、GitHub Star 状态、GitHub 登录 / 重新检查 / 退出登录 / 去 Star）、`EAC 实时资源池`、`渠道模型`；
- **关于**：插件信息（名称、版本、作者、MIT、仓库链接）与使用说明；
- **赞助商广告**：北辰 API 赞助信、邀请码 `DL49WAC2DQNG` 与注册链接（`/sponsor` 也可直达）。

## EAC 模型口径（与 OFM 一致）

OFM 的 EAC 渠道 = EAC 网关 `/v1/models` 返回的**全部行**（OFM 中 `buildEacCatalog(parseListing(listing))`，`channel: 'eac'`）。模型名称不一定包含 `eac`，当前实测共 **10 个**：

| 模型 id |
| --- |
| `ofm-lightning-30b-a3b` |
| `ofm-nova-omni-30b-a3b-reasoning` |
| `ofm-vision-pro-120b-a12b` |
| `poolside/laguna-xs-2.1` |
| `qwen/qwen4-35b-a3b` |
| `thinkingmachines/inkling-2-mini` |
| `eac-managed/laguna-xs-2.1` |
| `eac-managed/nemotron-3.5-lightning-30b-a3b` |
| `eac-managed/nemotron-3-nano-omni-30b-a3b-reasoning` |
| `eac-managed/inkling-2-small` |

其余 free / Kilo / 渠道模型（OFM 本地 `/v1/models` 里的其他行）不属于 EAC，本插件不暴露。数量以网关实际返回为准，页面与 Magpie 模型数都按实际列表动态显示。

## 安装 / 重载

```powershell
magpie plugin add C:\Users\Administrator\magpie-ofm-eac
# 修改代码后重载：
magpie plugin off C:\Users\Administrator\magpie-ofm-eac
magpie plugin on  C:\Users\Administrator\magpie-ofm-eac
```

或直接从 GitHub 安装：

```powershell
magpie plugin add github:hehetoshang/magpie-ofm-eac
```

## 配置

| 选项 | 说明 |
| --- | --- |
| `port` | 本地页面服务端口，默认 `37999`（仅绑定 `127.0.0.1`） |
| 环境变量 `MAGPIE_OFM_EAC_HOME` | 插件数据目录，默认 `~/.magpie-ofm-eac`（存放 `eac-user.json`） |

## 说明

- EAC 授权仍由网关侧校验（GitHub 登录 + Star），插件不绕过、不修改授权逻辑；
- 网关限流时会返回 429，页面会显示「暂时无法核验」，稍后点「重新检查」即可；
- 本项目与 Our Free Model 上游无隶属关系；EAC 车道凭据与协议移植自 OFM（`src/vault.js`、`src/eac.js`、`src/eac-login.js`）。

## License

[MIT](./LICENSE) © 2027 hehetoshang
