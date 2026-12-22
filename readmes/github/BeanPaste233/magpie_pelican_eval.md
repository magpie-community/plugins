# 鹈鹕测评 · Pelican Eval

在 Magpie 里用同一道「鹈鹕骑自行车」绘图题轮测多个 ChatGPT 订阅账号。双队列展示正在测试和正常调度的账号，每张账号卡片集中显示最近成绩、历史趋势和复评入口。

**Pelican Eval** is a Magpie page plugin for comparing ChatGPT subscriptions. Run the same drawing task on several accounts, inspect the rendered HTML, and score each response. Account routing is optional and requires a local admin key.

| 浅色主题 | 深色主题 |
| --- | --- |
| [![浅色主题下的双队列和账号卡片](docs/screenshots/ui-smoke.png)](docs/screenshots/ui-smoke.png) | [![深色主题下的双队列和账号卡片](docs/screenshots/ui-dark.png)](docs/screenshots/ui-dark.png) |

截图使用模拟网关和示例账号。页面跟随 Magpie 的主题和强调色，切换时保留勾选项和未保存的评分。生成截图的模拟响应只有毫秒级耗时，因此演示截图把门限设为 0–30 秒；实际默认合格范围为 60–120 秒，可在顶部修改。

- **账号范围**　支持 `codex` 和 `chatgpt-api` 订阅账号（`kind: "account"`）。不测试 API key。
- **集中设置**　在顶部「测试配置」点「设置」，修改常规测试、评分、管理密钥、轮测、降智、限额和周期选项，统一点「保存设置」。更改评分阈值会提示在同一按钮上再次确认。未保存的设置不会用于正在运行的任务。
- **额度与并发**　每个账号每批 1–10 次，最多同时执行 1–10 个请求。新安装默认并发 3，升级保留已保存值。手动、周期和自动复测都会消耗真实额度。后台巡检约每 15 秒执行一次，关闭网页后继续运行，需插件服务在线。
- **自动评分**　默认 60–120 秒含边界，完成耗时合格记 60 分，超出记 0 分并标记降智。评分阈值默认 60 分。可人工复评或覆盖状态。失败、限额和取消均不评分，不增减连续降智次数。插件不自动判图。

## 轮测与调度保护

启用滚动轮测并配置本机管理密钥后，只有实际取得测试位的账号会暂时停止普通调度。通过且符合评分阈值的账号恢复调度，降智账号保持停调。测试取消或网络失败时，插件尝试撤销临时停调。用户原本关闭的账号不会被自动打开。没有密钥时仍可测试和记录结果，无法控制 Magpie 开关。

- 按所测模型预留调度容量，默认 80%，向上取整。多账号池最多保留总数减一，非零比例至少保留一个账号。仅有一个账号时，可将比例设为 0 或关闭滚动轮测后再测。可用容量不足时暂停取号，不会主动打断已开始的测试。
- 限额恢复和冷却到期任务优先，其后优先测试降智、尚无成绩及最久未测的账号。同一账号在滚动轮测时串行。点击「暂停补位」会暂停所有新任务出站，点「继续补位」恢复。
- 当 [Magpie 并发接口](https://github.com/yetone/magpie/blob/main/internal/gateway/concurrency.go#L663-L715) 提供可识别的账号计数时，开启空闲优先会暂缓正在处理请求或已有请求排队的账号。旧版缺少数据时按可用信息轮换。插件不终止在途回答，不删除会话，不保证定向迁移。后续普通请求由 Magpie 选路。

## 降智与恢复

每次有效测试判为降智后立即尝试停调。连续次数决定下次复测时间。下表为新安装时的默认设置。

| 判定 | 操作 |
| --- | --- |
| 第 1 次降智 | 30 分钟后复测 |
| 第 2 次降智 | 2 小时后复测 |
| 第 3 次降智 | 保持停调 2 天，到期自动复测 1 次 |
| 到期复测仍降智 | 从本次结果起再停调 2 天 |
| 复测通过且分数达标 | 清零连续次数并尝试恢复插件关闭的账号 |

「降智冷却与长期停调」支持调整前两档分钟数、连续次数（1–30）和停调天数（1–365，每天按 24 小时计算）。短冷却可手动提前测试。长期停调期间会跳过手动和周期任务，已排队的重复测试也会在发出前取消。关掉短间隔复测、普通周期或限额自动复测都不会取消长期停调到期检查。已开始的长期停调保留原截止时间。

到期后沿用判定降智时的模型和思考等级。复测期间保持停调。遇到限额按重置提示等待，网络错误、测试中断或无法匹配原模型时保留标记并稍后重试。服务重启后会继续检查过期任务。人工复评通过或明确恢复插件关闭的账号可以提前解除停调。

**限额恢复复测**　普通账号触发限额时保留原有评分和开关，周期任务跳过该账号。默认启用，优先读取上游重置时间，其次使用 `Retry-After`，没有时间提示时约 15 分钟后试一次。仍限额会重新排期。模型选「自动」时沿用最近一次测试，也可指定模型与思考等级。手动成功后取消尚未发出的重复复测。

## 安装

需要支持 `page.service` 的 Magpie 0.1.7013 或更新版本。使用 Magpie 内置的 Bun 插件宿主，插件无需额外安装运行依赖。

### 从 GitHub 安装

在「插件 → 发现 → 非官方插件 · GitHub」搜索「鹈鹕测评」。若索引尚未刷新，可在运行 Magpie 的机器或容器内执行以下命令。

```sh
magpie plugin add github:BeanPaste233/magpie_pelican_eval
magpie plugin list
```

安装后重新加载 Magpie，打开侧栏「鹈鹕测评」。使用本地源码时，也可以将仓库绝对路径传给 `magpie plugin add`。在同一实例中选择一种安装方式，避免两个副本竞争端口。

### Docker / 1Panel 离线安装与更新

1. 在 [GitHub Releases](https://github.com/BeanPaste233/magpie_pelican_eval/releases) 选择发布包与同名 `.sha256` 校验文件。也可在源码目录运行 `npm run pack:release` 自行生成。
2. 用 1Panel 文件管理将这两个文件上传到宿主机 `/tmp`。先在容器详情确认 `/config` 已挂载持久卷。
3. 在 **1Panel 宿主机终端** 执行以下命令。将 `C` 改为实际容器名。

```sh
C=magpie
PKG=magpie-pelican-eval-0.8.0.tgz
(cd /tmp && sha256sum -c "$PKG.sha256") &&
docker exec -i "$C" sh -ec '
  dir=/config/magpie/plugin-sources/pelican-eval
  mkdir -p "$dir"
  tar -xzf - -C "$dir" --strip-components=1
' < "/tmp/$PKG"
```

首次安装成功解压后，继续在同一个终端注册插件。

```sh
docker exec "$C" magpie plugin add /config/magpie/plugin-sources/pelican-eval
docker exec "$C" magpie plugin list
```

**更新原目录**时先等正在进行的测试完成，备份插件源码目录和数据卷。校验并覆盖解压后，在 Magpie 里停用再启用该插件，强制刷新 Web 面板。更新不需要重复注册或新建密钥。早期安装包没有校验文件，更新时使用新版配套的两个文件。

- 继续使用现有的 Magpie Web 域名访问。插件通过 `window.magpie.service` 使用同源反向代理，支持子路径。**不要映射或公开 3491 端口**。
- 官方镜像的 `MAGPIE_ADDR=0.0.0.0:3425` 会被转换为容器内的 `127.0.0.1:3425`。插件源码和账号记录分别存放在 `/config/magpie/plugin-sources/pelican-eval/` 和 `/config/magpie/pelican-eval/`。
- 侧栏没有出现插件时，先检查 `magpie plugin list` 和容器日志。页面提示服务未打开时，确认宿主支持页面服务、没有端口冲突、插件已启用。

## 调度联动（可选）

只在需要联动时创建专用密钥。以下命令在 **Magpie 所在环境** 执行。使用 1Panel 时，请打开 Magpie 容器的终端。

```sh
magpie gateway-key add "Pelican Eval Admin"
magpie gateway-key list
```

第一条命令只显示一次密钥，保存后勿分享。第二条命令列出 ID，找到刚创建的一行，用实际 ID 替换下方的 `KEY_ID`。

```sh
magpie gateway-key admin KEY_ID local
```

在「测试配置 → 设置 → 管理密钥」填入密钥，点「保存设置」。只授予 `local` 本机权限，不要使用 `any`。环境变量 `MAGPIE_PELICAN_ADMIN_KEY` 优先于本机保存的密钥。清除本地密钥不会撤销环境变量或网关端的密钥。

## 使用

1. 在顶部展开「设置」，选择模型、思考等级、每账号测试次数和合格时间等，统一点「保存设置」。
2. 周期测试默认关闭。需要时设置间隔（1 分钟到 365 天，默认 12 小时）、模型、等级、次数和目标账号。可以导入手动勾选项，保存后两份勾选相互独立。
3. 在账号卡片勾选需要测试的账号，或用「全选匹配账号」，点「开始测试」。上方的队列显示本轮进度、测试阶段和调度容量。点击账号编号可定位对应卡片。
4. 用名称、编号、邮箱或状态筛选账号。趋势展示最近 8 条结束记录，通过率仅计已评分的有效结果。打开历史记录可查看具体某次测试，点「查看 / 复评」可打开预览、原始回答和人工评分。
5. 联动失败可从卡片重试。卸载之前，请先等待正在运行的测试结束，再按需点「恢复本插件关闭的账号」。停用或卸载后插件无法继续复测或恢复。

## 调度联动的边界

- 只约束经过 Magpie 网关的普通请求。用 `X-Magpie-Account: <pin>` 明确指定的请求仍能打到 Off 账号——复测降智账号正好需要它。
- 直接使用 Codex/Claude 自己登录态、不经过 Magpie 网关的调用不受此控制。
- 管理 API 拒绝操作、账号无法被关闭（如官方保护）或状态校验不一致时，插件只显示「未生效」，不绕过官方规则。
- 账号状态是**账号级**的，不按模型分别存状态。评分上下文（模型、思考等级、题面）存在 `scoreContext` 中。
- 官方若把某模型的所有账号都关掉，官方会返回无可用账号，这是预期结果；页面不会自动把最后一个打开。

## 工作方式与数据边界

- 固定题面为 `pelican-original-v1`，每次保存题面 SHA-256。请求发送到本机网关 `POST /v1/chat/completions`，通过 `X-Magpie-Account` 固定账号并使用独立会话。
- 评分保存与 Magpie 调度开关尝试分别返回结果。低于阈值时请求 `login/off`，仅在插件曾经关闭该账号时用 `login/on` 恢复；操作后重读账号状态确认开关是否生效。评分或开关失败会显示各自原因，可重试。
- 时间门限按从开始执行到完整返回的耗时（不含排队）判断，只评价状态为已完成的回答。自动判定写入普通评分字段，记录来源为 `timing`；人工重新评分后来源改为 `manual`，不会自动再覆盖。自动 0 分的降智状态不参与评分阈值重算；自动 60 分按阈值规则换算。
- 自动恢复复测创建来源为 `recovery` 的任务，每个到期的限额账号仅创建 1 条。复测未出站前若账号已被手动测试恢复，该自动任务会取消；排队中的自动复测也可手动取消。测试结果会标注「自动复测」并照常按耗时门限评分，记录来源保存在任务中。
- 周期测试创建来源为「周期」的任务，完成后执行与手动测试相同的自动计时评分和人工复评。到达周期时若某些目标账号已被移除、不再支持保存的模型/等级或仍标记为限额，会跳过它们并将原因显示在周期面板；全部不可用则本周期不创建任务并等待下一周期。已进入队列的周期任务在开始出站前还会复核一次限额标记，被跳过的任务标记为「限额」并取消，不调用 Magpie。若上一周期还有排队或运行中的任务，本周期跳过，避免积压重复消耗额度。
- 周期状态与 `nextRunAt` 存在 `state.json`。插件或 Magpie 重启后会恢复；停机期间错过的多个周期只补触发一次，不连续补跑。停止周期测试会取消尚未完成的周期任务，不影响手动任务或已完成结果。
- 每个账号保留最近 8 条记录、评分引用的记录和未完成的任务。单条回答最多 256 KiB。模型 HTML 在隔离的 `sandbox="allow-scripts"` 框架中预览，并通过 CSP 限制联网。
- 本地服务仅监听 `127.0.0.1`，验证 Host、Origin 和随机页面凭证。插件不读取 Magpie 的登录凭据文件。
- 插件数据目录按顺序取 `$MAGPIE_CONFIG_DIR/pelican-eval`、`$XDG_CONFIG_HOME/magpie/pelican-eval` 或 `~/.config/magpie/pelican-eval`。`state.json` 包含账号标识、回答、评分、连续降智次数、停调截止时间、限额标记、恢复复测配置/等待与尝试状态，以及阈值、并发数、最短/最长耗时和周期测试设置，`secrets.json` 可能包含明文管理密钥。请限制目录和备份的读取权限，提交问题时不要上传这两个文件。

## 开发与验证

源码测试需要 Node.js 22 或更新版本。使用模拟网关、可控时钟和 Chrome 沙箱测试，覆盖滚动隔离、容量保护、连续降智、到期复测、限额与异常、重启、统一设置和旧数据兼容。

运行中的测试会通过 `GET /v1/magpie/route?session=...` 读取路由阶段，不将账号、提示词或原文写入进度。路由查询失败不会取消测试；旧版 Magpie 会自动回退到字符进度。容器日志记录 `queued`、`run started`、`request dispatched`、`response headers`、`route observed`、`run done/failed`，可用来区分请求未发出、等待离线与返回处理。

```sh
npm test
npm run pack:release
```

浏览器测试需要 Chrome。可用 `CHROME_PATH` 指定浏览器位置，只有 `--screenshots` 会更新文档图片。

```sh
npm install --no-save --package-lock=false --ignore-scripts playwright-core@1.66.1
node scripts/ui-smoke.mjs --screenshots
```

在 Linux 或 WSL 的 Docker 环境中验证打包结果。脚本使用固定摘要的 Magpie 官方 amd64 镜像，容器没有外部网络，只挂载安装包和测试夹具。测试使用镜像内的 Node.js 和模拟账号，无法代替真实订阅的端到端验证。

```sh
bash scripts/docker-check.sh dist/magpie-pelican-eval-0.8.0.tgz
```

[维护者发布指南](https://github.com/BeanPaste233/magpie_pelican_eval/blob/main/docs/releasing.md) · [设计与首次实机验证](https://github.com/BeanPaste233/magpie_pelican_eval/blob/main/docs/pelican-eval-scheduling-final-plan.md) · [Magpie 插件开发文档](https://usemagpie.ai/docs/zh/plugins)

## 许可与来源

[MIT](LICENSE)。题面来源于 [cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval/blob/33d580559423cb0f2a6cf35bc2f3e0b1b5863416/internal/plugin/pelican.go)（MIT）。
