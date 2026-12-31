# magpie-plugin-raccoon

商汤小浣熊（SenseTime Raccoon，`xiaohuanxiong.com`）Magpie 插件定制增强版，通过 Magpie 原生插件管理功能直接安装与更新，无需看门狗（watchdog）。

## 安装方式

在 Magpie → 插件（Plugins）页面搜索或手动添加：

```
github:szz678066-pixel/magpie-plugin-raccoon
```

或用命令行：
```bash
magpie plugin add github:szz678066-pixel/magpie-plugin-raccoon
```

> 若同时装有官方社区包 `@magpie-community/opencode-raccoon-auth`，请先用 `magpie plugin rm @magpie-community/opencode-raccoon-auth` 卸载官方包（或卸载后在 Magpie 里安装本插件），避免两个插件注册同一个 provider。账号数据保存在 Magpie 的 `plugin-auth.json` 中，卸载官方插件不会丢失登录状态。
> 另外可在插件列表对本插件执行 `magpie plugin use magpie-plugin-raccoon raccoon`（或界面 Use 按钮）确保指定由它提供 `raccoon` 服务。

## 主要特性

- **官方协议与风控对齐**：对齐官方客户端请求头、`x-raccoon-call-kind`、Turn-ID/Session-ID 规则，严格区分风控码（`200109`/`200103` 立即保护账号，绝不换号连环重试）与普通限流/积分耗尽/模型权限码。
- **续期安全与并发互斥**：跨进程续期文件锁 + 进程内单飞，杜绝并发双花 refresh_token；精确槽位原子写盘（`plugin-auth.json.lock` 兼容宿主锁），不串号、不复活已注销槽位。
- **登录与签到弹窗**：一键登录/签到弹出带登录态的真实 Chrome 窗口（内存 CDP 注入 `xhx_token` / `electron_xhx_token` 等 cookie），复用已开窗口、不堆标签页；自带 Python keeper 与种子脚本（`scripts/`）。
- **三项新手任务自动领取**：
  1. `register_pack`（注册礼包自动核对入账）
  2. `desktop_login`（桌面端首次登录奖励，签到时自动领）
  3. `mobile_login`（移动端首次登录奖励，内置真人节流调度：仅北京时间 09:00–23:00、新号首次发现随机等待 35–110 分钟、跨号间隔 20–60 分钟、领后服务端回查确认）
- **多账号池与限流保护**：普通 429 有界换号（最多 6 号、POST 总预算 10 次），尊重 `Retry-After`；后台摘要类请求并发 1 与最小间隔保护，正常用户交互对话本地不限并发。

## License
MIT

## 更新记录

- v1.0.1：补充 GitHub 原生安装闭环验证与自包含脚本打包。
- v1.0.0：自包含增强首发。
