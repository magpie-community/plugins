# GPTFree 账号池 · 本地管理

适用于 Magpie 的独立 GPTFree 账号管理页面。将管理登记与原账号池分开存放，对邮箱和标签加密保存，可筛选异常、整理分组，并查看安全审计记录。

## 安装

在 Magpie 的「插件 → 发现」页面输入公开仓库地址，选择安装：

```text
https://github.com/CYoJkoY/Yoko-Magpie-GPTAccountPool
```

从 Magpie 打开「GPTFree 账号管理」。开发时也可使用 Node.js 20 以上版本运行 `npm install`、`npm start`，并在浏览器打开 `http://127.0.0.1:37991/ui`。

## 功能

- 管理库与 GPTFree 原号池分开保存：手动登记、批量导入邮箱，分常用组或备用组。
- 通过显式「本机同步」尝试导入本人有权管理的 GPTFree v1 号池。此操作使用原有 `pool.enc.json` 和 `master.key` 进行**只读解密**；只映射邮箱和分组，不写回原文件。无法解密时不会改变已登记记录。
- 搜索邮箱、账号编号、标签和备注，按分组、标签、健康度筛选，并按健康度、图片额度、检查时间排序。
- 在本机 `pool-stats.json` 存在时展示已有统计信息。只读取现成数据，**不会主动查询服务商、刷新额度或登录账号**。本机没有统计时显示「暂无数据」。
- 批量登记、分组、暂停和恢复；移除记录前须先暂停并二次确认。操作只改变加密管理库，**不会添加、删除、禁用、切换或更改原号池中的账号，也不会控制账号实际可用状态**。
- 操作审计最多保留最近 200 项，包含操作类型和数量，不写入邮箱、标签或备注。

## 隐私与存储

默认仅监听 `127.0.0.1`。随机页面会话密钥仅保留在内存中；页面启用 CSP、请求体大小限制和本地 Host/Origin 检查。邮箱、标签、备注写在独立的 `manager.enc.json` 中，以本机生成的 256 位 `manager.key` 采用 AES-256-GCM 加密；API 仅返回经过遮罩的邮箱。插件不联网，不自动提交账号信息。请不要将密码、验证码、令牌或其他凭据写进标签和备注。

默认数据目录为 `~/.magpie-gptfree`；可在**插件进程启动前**设置 `MAGPIE_GPTFREE_HOME`，并确保目录仅限本人访问。自助运行可设 `MAGPIE_GPTFREE_HOME` 和 `PORT`。备份须同时保管管理库 `manager.enc.json` 与对应 `manager.key`，并将审计文件 `account-audit.jsonl` 视为不加密的本地元数据；切勿上传、公开分享或放进 Git。丢失密钥无法恢复管理库。另请妥善保护源号池现有凭据文件。

## 开发与验证

```text
npm run check
npm test
npm pack --dry-run
```

本项目不提供模型代理、供应商侧账号管理、自动切换、账号登录、批量登录或验证绕过功能；使用者须确保账号和数据读取均获授权。当前已验证 Node.js、本机管理 API 和独立 iframe 页面；尚未实测 Magpie 桌面宿主。

## 设计参考与许可

参考 [jm866866/magpie-gpt-pool](https://github.com/jm866866/magpie-gpt-pool)、[puaicg/magpie-gptpool](https://github.com/puaicg/magpie-gptpool) 和 [yang0/magpie-gptfree](https://github.com/yang0/magpie-gptfree) 的 Magpie 插件形式与本地号池管理设计。项目采用 MIT 许可；上游组件及通知归属仍以 [`LICENSE`](LICENSE) 中保留的原许可声明为准。
