# codeplan-usage（magpie 插件）

在 magpie 侧栏新增「WPS Coding Plan用量分析」页：把 AI 服务台 codeplan 的 `用量分析 → 概览`
（`https://ai-kas.kso.net/codeplan/overview`）搬进 magpie，显示费用、Token、请求、
会话、活跃用户、代码行、月度额度、Token/费用趋势、模型与用户 Top、版本分布。

## 为什么需要本机服务

codeplan 的 console API 只认浏览器登录态（Cookie + localStorage `wps_console_token`），
provider key 调不了。magpie 插件页又有 `connect-src 'none'` 沙箱，页面自己 fetch 不出去。
所以插件自带一个**零依赖**的本机服务（默认 `127.0.0.1:3468`）：

- 插件页（`page/`）只是「带路页」，把 frame 导航到本机服务；
- 真正的看板（`ui/`）由本机服务提供，请求同源；
- 服务端持有 token，代为请求 codeplan API，token 不进 URL、不进页面、不进日志；
- 页面拿到一枚由本机 secret 派生的 key（注入 HTML），`/api/*` 校验它，别的本机网页读不到；
  key 在服务重启后不变，已打开的页面不会突然 "not this page"。
- 插件页是不透明 origin（`Origin: null`，无 cookie/storage），所以 `/api/*` 带
  `Access-Control-Allow-Origin: null` 并应答预检 —— 这和社区 page-usage-board 的做法一致。

## 安装

```bash
magpie plugin add npm:codeplan-usage
magpie plugin list
```

也可以从 GitHub 仓库直装：

```bash
magpie plugin add github:A-fish-in-Lake-Baikal/magpie-codeplan-usage
```

装好后 magpie 侧栏出现「WPS Coding Plan用量分析」。首次打开是引导页，点「粘贴 token」。

## 取 token（一次性）

1. 浏览器登录 `https://ai-kas.kso.net/codeplan/overview`
2. F12 → Application → Local Storage → 该站点 → 复制 `wps_console_token` 的值
3. 回到插件页，点右上角「设置」，粘贴，保存（保存前会先用 summary 接口验证）
4. token 失效后重复第 2、3 步

若 token 单独无效，展开同一站点的 Cookies，把整段 Cookie 头填进「Cookie（可选）」。
整段 Cookie 从 DevTools → Network → 任一 `codeplan/api` 请求 → Request Headers → `Cookie` 复制。

## 配置

| 位置 | 说明 |
| --- | --- |
| `~/.config/magpie/codeplan-usage.json` | token / cookie / base（权限 0600） |
| `~/.config/magpie/codeplan-usage.secret` | 页面 key 的派生 secret（0600），删除后页面会在下次加载时换 key |
| 页面「设置」 | 更新、清除 token；保存前验证 |
| 端口 | 插件选项 `port`，默认 3468 |

环境变量（手动运行时）：`CODEPLAN_BASE`、`CODEPLAN_TOKEN`、`CODEPLAN_COOKIE`、
`CODEPLAN_CONFIG`、`CODEPLAN_PORT`。

## 手动运行（调试）

```bash
node ./index.mjs
curl http://127.0.0.1:3468/health
```

## 页面内容

- 指标：费用、Token、请求（P90）、会话、活跃用户（DAU/WAU/MAU）、人均成本、人均日
  Token、编辑接受率、代码行、提交数
- 本月额度进度条（`monthly-quota`）
- Token 趋势（输入/输出/缓存读/缓存写堆叠）、费用趋势
- 模型构成、模型 Top、用户 Top、版本分布、客户端、模型分组
- 「原始数据」：11 个接口的原始 JSON，字段对不上时可据此调整

所有指标、趋势、Top 列表和额度卡均按当前自然月（每月 1 日起至今天）累计；每月 1 日自动进入新周期。

## 卸载

```bash
magpie plugin rm codeplan-usage
rm ~/.config/magpie/codeplan-usage.json
```
