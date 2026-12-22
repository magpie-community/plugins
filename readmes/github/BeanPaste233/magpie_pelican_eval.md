# 鹈鹕测评 · Pelican Eval

在 Magpie 里用同一道「鹈鹕骑自行车」绘图题对比多个 ChatGPT 订阅账号。查看模型输出、手动打分，再决定是否让 Magpie 根据分数切换账号的调度状态。

**Pelican Eval** is a Magpie page plugin for comparing ChatGPT subscriptions. Run the same drawing task on several accounts, inspect the rendered HTML, and score each response. Account routing is optional and requires a local admin key.

| 浅色主题 | 深色主题 |
| --- | --- |
| [![浅色主题下的测试配置、结果和账号卡片](docs/screenshots/ui-smoke.png)](docs/screenshots/ui-smoke.png) | [![深色主题下的测试配置、结果和账号卡片](docs/screenshots/ui-dark.png)](docs/screenshots/ui-dark.png) |

截图使用模拟网关和示例账号。页面跟随 Magpie 的主题和强调色，切换时保留勾选项和未保存的评分。生成截图的模拟响应只有毫秒级耗时，因此截图使用演示用耗时范围；实际默认参考 90 秒、允许误差 ±30 秒。

- **适用范围**　Magpie 的 `codex` 和 `chatgpt-api` 订阅账号（`kind: "account"`）。不支持 API key 或其他供应商。
- **额度与并发**　每个账号每批测试 1–10 次；并发数默认 1，可在顶部设为 1–10。并发槽位限制同时执行的请求总数，超出会排队；提高并发会立即启动等待的任务，降低不会中断已运行请求。测试会消耗真实额度，排队或生成中均可取消。
- **耗时初判**　从开始执行到完整返回的耗时（不含排队）默认以 90 秒为参考、±30 秒为误差，即 60–120 秒初判正常；过快或过慢标记为「疑似降智」。仅供参考，不自动修改评分或账号开关，可在顶部调整参考耗时和误差。
- **周期测试**　默认关闭（默认周期 12 小时），可设置在顶部。到达周期后自动按保存的账号与模型配置创建一批测试，只进入「待评分」，**不自动改分、不自动降智或开关账号**。支持按分钟、小时或天设置，最短 1 分钟、最长 365 天；停止时取消尚未完成的周期任务。
- **评分阈值**　人工评分默认 60 分及以上为可调度。保存评分后才会按阈值或手动覆盖结果尝试同步 Magpie 账号开关。
- **人工评审**　分数为 0–100 的整数。插件不自动判图。无管理密钥也可测试、评分和保存记录。
- **实时进度**　运行中的卡片显示已用时间、Magpie 路由阶段、模型思考或输出字符数；在第一个可见字符出现前也能看到是否已到达网关。路由状态查询不阻塞测试，旧版 Magpie 会自动回退到字符进度。
- **调度影响**　启用联动后，低分可能将账号从整个 Magpie 网关的普通调度中移除。请保留至少一个可用账号。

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
PKG=magpie-pelican-eval-0.4.1.tgz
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

在页面顶部的「调度联动」里保存密钥。只授予 `local` 本机权限，不要使用 `any`。环境变量 `MAGPIE_PELICAN_ADMIN_KEY` 优先于本机保存的密钥。清除本地密钥不会撤销环境变量或网关端的密钥。

## 使用

1. 打开侧栏「鹈鹕测评」。
2. 如需自动同步账号开关，在「调度联动」保存本机管理密钥。配置成功后输入框会收起，点「管理密钥」可重新展开。
3. 在「鹈鹕测试配置」选择模型、思考等级、每个账号测试次数和并发数。次数范围 1–10，并发数范围 1–10；修改并发数后自动保存并立即生效。评分阈值默认 60，输入后点「保存阈值」并再次确认，才会重算并同步「按评分换算」的账号。
4. 在「耗时初判」设置参考耗时和允许误差，修改后自动保存。默认 90 秒、±30 秒；结果卡和评审弹窗会按当前设置重新给出耗时正常或疑似降智（偏快/偏慢）的提示。它只做初步提示，不自动改分、覆盖状态或开关账号。
5. 需要自动复测时，在「周期测试」勾选「启用周期测试」，设置每隔多少分钟、小时或天（最短 1 分钟、最长 365 天），再点「保存并启用」。保存时使用**当前下方已勾选的账号、顶部模型/思考等级/次数**作为该周期的固定配置；之后为手动测试更改勾选不会改变已保存周期，需再点「更新周期设置」。周期面板会显示目标、配置及下次预计运行时间。
6. 点「前往账号」到「账号状态」，勾选一个或多个账号，或用「全选匹配账号」。核对总请求数、并发上限和额度提示后点「开始测试」。手动测试与周期任务共用并发槽位；每个周期都会消耗真实账号额度。
7. 「测试结果」默认显示最近三条，点「展开全部」查看其余记录。运行中可见路由阶段、思考与输出进度；完成后点「查看 / 评分」，在弹窗中查看预览、原始回答、耗时初判，填写分数与备注，再点「保存评分并应用」。保存成功与调度开关是否生效分别提示。周期任务的卡片和评审信息标注「周期」，同样需要人工查看并评分。
8. 账号卡片会显示调度状态、评分和 Magpie 的 On/Off 开关。联动失败可重试，手动重新开启的账号需点「重新应用」才会再次关闭。
9. 停用或卸载前，如看到「由本插件关闭」，先点「恢复本插件关闭的账号」。插件停用或卸载后**不会自动**打开这些账号。

## 调度联动的边界

- 只约束经过 Magpie 网关的普通请求。用 `X-Magpie-Account: <pin>` 明确指定的请求仍能打到 Off 账号——复测降智账号正好需要它。
- 直接使用 Codex/Claude 自己登录态、不经过 Magpie 网关的调用不受此控制。
- 管理 API 拒绝操作、账号无法被关闭（如官方保护）或状态校验不一致时，插件只显示「未生效」，不绕过官方规则。
- 账号状态是**账号级**的，不按模型分别存状态。评分上下文（模型、思考等级、题面）存在 `scoreContext` 中。
- 官方若把某模型的所有账号都关掉，官方会返回无可用账号，这是预期结果；页面不会自动把最后一个打开。

## 工作方式与数据边界

- 固定题面为 `pelican-original-v1`，每次保存题面 SHA-256。请求发送到本机网关 `POST /v1/chat/completions`，通过 `X-Magpie-Account` 固定账号并使用独立会话。
- 评分保存与 Magpie 调度开关尝试分别返回结果。低于阈值时请求 `login/off`，仅在插件曾经关闭该账号时用 `login/on` 恢复；操作后重读账号状态确认开关是否生效。评分或开关失败会显示各自原因，可重试。
- 耗时初判只依据本次执行的实际耗时与参考范围，不调用模型判图，也不代表模型一定降智或账号已被切换为降智。若需改变调度状态，请由人工评分或手动覆盖最终状态。
- 周期测试只创建来源为「周期」的待评分任务。到达周期时若某些目标账号已被移除或不再支持保存的模型/等级，会跳过它们并将原因显示在周期面板；全部不可用则本周期不创建任务并等待下一周期。若上一周期还有排队或运行中的任务，本周期跳过，避免积压重复消耗额度。
- 周期状态与 `nextRunAt` 存在 `state.json`。插件或 Magpie 重启后会恢复；停机期间错过的多个周期只补触发一次，不连续补跑。停止周期测试会取消尚未完成的周期任务，不影响手动任务或已完成结果。
- 每个账号保留最近 8 条记录、评分引用的记录和未完成的任务。单条回答最多 256 KiB。模型 HTML 在隔离的 `sandbox="allow-scripts"` 框架中预览，并通过 CSP 限制联网。
- 本地服务仅监听 `127.0.0.1`，验证 Host、Origin 和随机页面凭证。插件不读取 Magpie 的登录凭据文件。
- 插件数据目录按顺序取 `$MAGPIE_CONFIG_DIR/pelican-eval`、`$XDG_CONFIG_HOME/magpie/pelican-eval` 或 `~/.config/magpie/pelican-eval`。`state.json` 包含账号标识、回答、评分以及阈值、并发数、耗时初判和周期测试设置，`secrets.json` 可能包含明文管理密钥。请限制目录和备份的读取权限，提交问题时不要上传这两个文件。

## 开发与验证

源码测试需要 Node.js 22 或更新版本。默认测试和浏览器测试均使用模拟网关。浏览器回归会在 `sandbox="allow-scripts"` 的 iframe 内实际保存评分并验证账号开关，也会验证两个流并发运行、动态调整并发数、耗时初判不会自动改分或切换账号，以及周期设置的启用、到期生成待评分任务和停止。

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
bash scripts/docker-check.sh dist/magpie-pelican-eval-0.4.1.tgz
```

[维护者发布指南](https://github.com/BeanPaste233/magpie_pelican_eval/blob/main/docs/releasing.md) · [设计与首次实机验证](https://github.com/BeanPaste233/magpie_pelican_eval/blob/main/docs/pelican-eval-scheduling-final-plan.md) · [Magpie 插件开发文档](https://usemagpie.ai/docs/zh/plugins)

## 许可与来源

[MIT](LICENSE)。题面来源于 [cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval/blob/33d580559423cb0f2a6cf35bc2f3e0b1b5863416/internal/plugin/pelican.go)（MIT）。
