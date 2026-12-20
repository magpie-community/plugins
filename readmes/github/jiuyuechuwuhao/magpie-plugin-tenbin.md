# magpie-plugin-tenbin

**[English]** Turn your GMO Tenbin AI (tenbin.ai) plan into a magpie provider. 53 models (Claude / GPT / Gemini / Grok / Kimi / Perplexity…), tiered labels by credit cost (free / 1 / 4 / 25 / 40), live credit sync, one browser sign-in. Architecture: "browser as backend" — a resident Chrome drives the real web UI, so Cloudflare Turnstile is handled by the site itself, no token reverse-engineering to maintain.

> Requires: macOS + Google Chrome + a GMO Tenbin AI account (Free plan works). ⚠️ GMO announces the personal Free/Lite plan ends 2027-02-12.

**安装 / Install：**

```bash
magpie plugin add github:jiuyuechuwuhao/magpie-plugin-tenbin
```

GMO天秤AI（tenbin.ai）→ magpie 本地网关的供应商插件。**路线 A「浏览器即后端」**：
插件（Bun 宿主）spawn 一个常驻系统 Chrome 的守护进程（daemon.mjs，Node + playwright-core），
发送动作直接驱动 tenbin 网页版 UI——让前端自己完成 Cloudflare Turnstile → 换执行令牌 → 提交
的全流程，插件只负责收割回答并翻译成 OpenAI 格式。

## 架构

```
agent → magpie 网关(127.0.0.1:3425) → 本插件(loader)
      → daemon(127.0.0.1:39017) → 常驻 Chrome → tenbin.ai 网页 UI → GraphQL 后端
```

- daemon 用持久 profile（`~/.config/magpie-plugin-tenbin/chrome-profile`），登录态跨重启保留
- 登录：magpie 面板/CLI 对 tenbin 执行登录 → daemon Chrome 弹出 → 在该窗口登录 GMO 账号
- cookie 种子（`~/.config/magpie-plugin-tenbin/cookie-seed.json`）可免二次登录（sessionId 7 天有效）
- 模型选择：改 `localStorage.selectedChatModels` + reload，发送前有「送信先 1/N」安全阀防多模型齐扣分
- 模型库：`models.json`（2026-12-20 从 ChatModelInfos 抓取，62 个活跃模型，含 credit 分数）

## 使用

```bash
# 方式一：GitHub 安装（其他用户）
magpie plugin add github:jiuyuechuwuhao/magpie-plugin-tenbin

# 方式二：本地文件夹（开发者）
magpie plugin add ~/Tools/magpie-plugin-tenbin   # 文件夹就地加载
magpie plugin login tenbin                        # daemon 弹 Chrome，登录一次
# 之后 agent 里用 tenbin/<内部模型ID>，如 tenbin/OpenAIgpt6Luna
```


## 内置机制（2026-12-20 定型）

- **积分影子同步**：daemon 每 60s 主动查 Tenbin 官方 MeForChatUsages（原始三字段零变造），magpie 卡片与官方侧栏一条线；重置时刻=北京时间 23:00（日本 0 点，实测）
- **连通性测试拦截**：单条 ≤40 字的短消息被识别为连接测试 → 只验证 daemon 在线+登录态+真实只读查询（~0.5s 往返），不发送不扣分
- **档位标注**：模型名带「（1分）/（4分）/（40分）」，0 分模型带「免费 · 」前缀 + free:true 官方标识；详情页筛选框输入「免费」「1分」「4分」即实时筛出该档
- **稳定性四件套**：gql 导航失败自动重试、Chrome 手关自动重启、daemon 死亡自动拉起、兜底文案零硬编码

## magpie UI 边界（实测结论）

模型列表的分组标题=magpie 按厂商自动生成（Anthropic/OpenAI/Google…），**插件无法自定义积分分组或注入筛选按钮**；页面插件被沙盒限制（connect-src 'none'）连 daemon 都不可达；卡片操作按钮只能返回消息/链接。按档选模型的原生路径就是筛选框。

## 分数体系（Free 计划每日 80 分，24 小时窗口重置）

0 分（免费）：Gemini 2.5/3.0 Flash、GPT 4o mini / 5.4 mini / 5.4 nano、图像模型等
1 分：GPT 5.x / 6 Luna、Claude Haiku/Opus 4.5-4.7、Gemini Pro、Perplexity
4 分：GPT 6.2 Sol、Claude Sonnet/Opus 5.5、Gemini 3.8 Flash、Grok 4.7、Kimi K3 等
25/40 分：Pro 级、Nano Banana 3、Deep Research

## 已知限制

- 发送为 UI 驱动，串行排队（maxConcurrency=2 由 magpie 侧限流）
- 非流式实现（整段返回后伪装 SSE 单块），agent 端表现为「等待→一次性输出」
- 每条消息消耗所选模型的 credit 分；测试请用 0 分模型（OpenAIgpt54Nano 等）
- ⚠️ GMO 官方公告：个人版 Free/Lite 计划 **2027-02-12 停止服务**，Biz 版继续
- Turnstile 升级反制时 daemon 的 UI 驱动路线可能失效，届时需适配
