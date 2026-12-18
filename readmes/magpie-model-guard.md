# 模型哨兵 · Magpie Model Guard

喜鹊的第三方插件。后台 Edge 打开 [Dubias 官网 API 模式](https://lm.ikale.io/#/?mode=api)，读取页面显示的前三名和百分比。检测使用官网生成的随机题。评分由网页在本机浏览器中执行，插件根据结果标记状态。

## 安装

需要喜鹊桌面版（验证版本 0.1.6555）、Node.js 22 或更新版本、npm 和 Microsoft Edge。请将 node 加入 PATH。插件优先使用喜鹊提供的 MAGPIE_EXE 和 MAGPIE_ADDR，缺省时从 PATH 查找 magpie，并读取喜鹊配置目录中的 gateway.json。支持 XDG_CONFIG_HOME，网关请求仅发往本机回环地址。Windows 已验证，其他系统待测。

在终端中从 npm 安装。

```sh
magpie plugin add npm:magpie-model-guard
```

也可以解压源码包到固定目录，进入含有 package.json 的文件夹。预编译入口与页面已随包附上。

```powershell
npm ci --ignore-scripts
magpie plugin add .
```

若使用 npm 压缩包，先在空目录解压并进入 package 子目录，再执行以下命令。

```powershell
npm install --omit=dev --ignore-scripts
magpie plugin add .
```

喜鹊按路径加载本地插件，请保留该目录。更新时先暂停监控并等待当前任务结束，备份喜鹊配置目录中的 plugin-data/model-guard。安装到新目录时先停用旧路径，避免端口冲突。停用时在喜鹊插件管理中关闭模型哨兵。

## 使用

### 手动检测

打开「手动检测」，或从喜鹊供应商菜单选择「模型哨兵检测」。切换供应商时保留已选模型，可跨供应商排队检测。支持按供应商选择喜鹊列出的账号。账号以当次运行的随机化编号显示，重启后编号会改变。可用预设或填写允许的请求头，实际转发取决于喜鹊和供应商。请求头仅用于本次任务及其复测。

点击「开始检测」后可以查看三次取样进度、取消任务、对比官网排名和核验通过的路由，或复制结果 JSON。排队中取消不扣额度，已经开始的轮次保留预算占用。取消后自动任务等待一个检测间隔，仍可手动重试。

### 自动监控

1. 从喜鹊侧栏打开「模型哨兵」。首次安装需在「监控设置」启用自动监控，当前用户已启用的设置随 SQLite 保留。
2. 默认按第三方供应商及品牌预选官网支持的高阶型号。型号优先级来自名称规则，官方订阅可手动勾选。模型列表每两分钟刷新，新发现型号需手动选择。参考型号映射支持自定义，点表格的参考模型可修改。
3. 保存后首次成功使用会在约 10 秒内进入检测队列。未使用的模型到达间隔后巡检。每个模型独立计时，默认 3 小时。手动检测跳过间隔，暂停期间也可执行。关闭页面后喜鹊插件宿主继续运行，退出喜鹊后停止。
4. 每轮最多发送 3 次取样请求，按轮预留 3 次额度。单模型默认上限是每天预计请求数的两倍，3 小时间隔即 48 次。消耗按本机自然日计。异常复测与手动触发均计入。失败轮也可能占用预留额度，详情列出实际发起次数和可取得的 Token、费用。
5. 阈值默认 90%。两轮均超过或达到阈值且指向同一其他型号，显示疑似降智。低于阈值或结论冲突时待确认。取样失败、官网无排名、路由无法核验时显示失败。官网指纹只反映库内相似性，供应商自报型号单独展示。
6. 在「检测记录」查看详情、筛选并导出 CSV 或 JSON。「异常时段」记录复测确认的事件，连续相同异常合并，后续高置信度匹配标记恢复。提醒仅在喜鹊页面显示。

## 数据与权限

本机服务绑定 127.0.0.1，默认端口 43876，避开喜鹊社区插件常见的 3486 端口冲突。可在插件选项修改端口。宿主启动时会短暂等待端口释放，并在端口持续占用时给出明确提示。页面通过每次启动重新生成的令牌调用。数据库 guard.sqlite 和用户导出存放在喜鹊配置目录下的 plugin-data/model-guard。历史长期保存。

插件读取 magpie models、gateway.json 和 usage.jsonl 的新增记录。每轮用 magpie gateway-key issue 签发有效期 10 分钟且绑定单个模型的临时密钥，结束撤销。浏览器只看到占位凭据，Node 子进程转发官网题目至回环网关，将回答文本交给网页。模型请求经喜鹊转到所选供应商。日志与导出仅包含检测记录。官网脚本、参考资料及页面均需联网，网页结构改变时可能暂停出分。

## 开发与验证

```sh
npm ci --ignore-scripts
bun run build
bun test
npm pack --dry-run
```

Bun 编译插件和页面。playwright-core 驱动系统 Edge。MIT 许可。项目与 Magpie 及 Dubias 各自独立。

## English

Open Model Guard in Magpie and select providers and models. Enable monitoring in Settings. The plugin reads rankings from the live Dubias website in headless Edge. The default interval is three hours with up to three requests per round. A repeated high-confidence mismatch opens an incident. History and exports stay under plugin-data/model-guard. The website, local Magpie gateway, Node.js and Edge must be available.
