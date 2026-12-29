# 豆包语音 · Doubao Voice for Magpie

面向应用开发、会议转写、朗读和实时交互的独立豆包语音供应商。语音推理使用豆包语音 API Key，与火山方舟的 Coding Plan 和 Agent Plan 分开。无需部署额外的常驻服务。

[下载可搜索的音色库](https://github.com/calmaria-cloud/magpie-doubao-voice/releases/download/v0.4.0/doubao-voices.html) · [Magpie 插件页](https://usemagpie.ai/p/github/calmaria-cloud/magpie-doubao-voice) · [English quick start](#english-quick-start)

## 快速开始

在 Magpie 插件页添加 `github:calmaria-cloud/magpie-doubao-voice`。在「豆包语音 · Doubao Voice」供应商下选择登录方式并开启需要的语音模型。也可在管理机上执行下列命令，按提示输入独立的[语音 Key](https://console.volcengine.com/speech/new/setting/apikeys)。

    magpie plugin add github:calmaria-cloud/magpie-doubao-voice
    magpie plugin login doubao-voice 1 --no-open
    magpie quota doubao-voice --json

普通登录提供免费额度与资源包、用量统计、音色库与试听、账单详情四个控制台入口。不会自动申请管理权限。已有普通登录可继续使用。

| 功能 | 在哪里使用 |
| --- | --- |
| 合成、短语音和极速文件转写，共 8 种模型配置 | Magpie 标准音频接口 |
| 用量、开通检查、免费包和计费明细 | Magpie 用量卡片，可选只读授权 |
| 音色检索、复制 ID、官方样音 | 上方 HTML 文件，下载后在浏览器打开 |
| 试音、诊断、账单历史、长录音异步任务、复刻训练管理 | 配套命令行 |
| 实时识别、双向流式合成、端到端语音对话 | 配套命令行或 JavaScript 流接口，直连火山 |

**边界**　Magpie 的两个 HTTP 接口不承载双向 WebSocket 会话。配套工具与网关分开运行，不读取 Magpie 的登录文件。启用模型、获取凭据、安装插件不会自动合成、训练或购买任何服务。

## Magpie 音频请求

客户端使用自己的 Magpie 网关凭据。将 `MAGPIE_BASE` 指向不含 `/v1` 的网关根地址。以下为 Bash 示例，执行会调用上游，可能计费。

```bash
curl "$MAGPIE_BASE/v1/audio/speech" \
  -H "Authorization: Bearer $MAGPIE_KEY" -H "Content-Type: application/json" \
  -d '{"model":"doubao-voice/doubao-seed-tts-3.0","input":"欢迎收听本期节目。","voice":"multi_female_tuanzi_v3_uranus_bigtts","speed":1.05,"volume":0.9,"pitch":0,"style":"自然清晰","response_format":"wav"}' \
  --fail --output speech.wav

curl "$MAGPIE_BASE/v1/audio/transcriptions" \
  -H "Authorization: Bearer $MAGPIE_KEY" \
  -F model=doubao-voice/doubao-seed-asr-2.0 -F file=@speech.wav \
  -F language=zh -F hotwords=专有名词 -F response_format=verbose_json
```

| 模型 ID，网关调用加 `doubao-voice/` | 说明 |
| --- | --- |
| `doubao-seed-tts-3.0` | HTTP 流式合成，使用 3.0 音色 |
| `doubao-seed-tts-2.0` | HTTP Chunked 合成，使用 2.0 音色 |
| `doubao-seed-icl-2.0` | 使用已授权的 2.0 复刻音色，必须指定 `voice` |
| `doubao-seed-asr-2.0`、`doubao-seed-asr-2.0-concurrent` | 一句话识别，小时版与并发版 |
| `doubao-seed-asr-1.0`、`doubao-seed-asr-1.0-concurrent` | 一句话识别，历史兼容资源 |
| `doubao-seed-asr-file-flash` | 录音文件极速版，需开通 `volc.bigasr.auc_turbo` |

- 合成支持 `mp3`、`pcm`、`opus` 和 `wav`。WAV 在完整收到 PCM 后封装，其余逐段返回。默认 24 kHz，Opus 固定 48 kHz，PCM 可传 `sample_rate: 16000`。`speed` 和 `volume` 为 0.5–2 倍，`pitch` 为 −12 到 12 的整数。`emotion`、`style`、`instructions` 合为语音指令，效果取决于所选音色。3.0 可显式开启 `enable_inline_tag`。部分 2.0 音色只支持单向合成。
- 一句话识别直接接受最长 60 秒、16 kHz、单声道、16 位小端 PCM 的 WAV 或裸 `.pcm`。启用本地 FFmpeg 后可转 MP3、M4A、FLAC、AAC、Ogg、Opus、WebM 或非标准采样率的 WAV。裸 PCM 没有采样元信息，仍需按上述格式准备。
- 极速版直接接受 WAV、MP3 或 Ogg Opus，火山限制 100 MB、2 小时，Magpie 自身的请求大小和超时限制也会生效。启用转换后其他格式会先转成 WAV，受解码后 100 MB 限制。处理较大文件建议用标准版异步任务。
- 可重复传入 `hotwords`。`diarize=true` 请求说话人分离，`response_format` 可选 `json`、`text`、`verbose_json` 或 `srt`。分段时间以秒表示，SRT 使用毫秒。说话人是聚类编号，服务未返回分段或编号时没有人工补全。热词数量和语言能力受上游限制。
- 诊断依据 HTTP 状态及官方错误码区分鉴权、权限、额度、余额、频率、并发和音色错误。没有足够信息时仅报告通用问题。为保护隐私，原始上游报错不透传给客户端。

## 免费额度、按量账单和告警

如需卡片自动显示数字，选择「语音 API Key + 火山只读用量」。填入语音 Key、所属项目英文名（通常为 `default`）、查询范围和独立的只读 IAM 或 STS 凭据。临时凭据另需 Session Token，到期后重新登录。请按需授予最小权限，避免使用主账号密钥。

    magpie plugin login doubao-voice 2 --no-open
    magpie quota refresh doubao-voice --json

| 操作 | 权限与范围 |
| --- | --- |
| 免费额度和预付包 | `speech_saas_prod.ResourcePacksStatus`，每个有效包的已用、剩余、总量和到期日 |
| 同时查按量账单 | 另需 `billing.ListBillDetail`，按计费项、单位和币种显示账单用量、包抵扣及应付 |
| 点击检查开通状态 | `speech_saas_prod.ServiceStatus`，检查项目服务状态。实际 Key 和模型可用性需用测试请求验证 |
| 配套工具的 2.0 在线音色与复刻列表 | 分别需 `speech_saas_prod.ListSpeakers` 和 `speech_saas_prod.BatchListMegaTTSTrainStatus`，仅使用相关命令时查询 |

这些是 **项目数据**。其他 Key、应用和直接调用也可能计入。多张卡片关联同一项目时请勿相加。管理权限可能大于查询的项目。账单模式会请求该项目各产品当月的按量消费明细，在内存中筛选已识别的语音产品。默认显示北京时间当月，历史月份用下文 `bills` 命令。未包含购买预付包、退款、调账或未知新产品。账单有延迟，以火山费用中心为准。

免费包按 `Free_API_Package` 区分。在剩余 20%、10% 及耗尽时卡片显示提示。包和账单各自查询，单次最多 20 页，卡片超时 10 秒。无数据、读取失败或金额缺失会显示提示。纯文字行读取 `display`。卡片不改变路由。持续告警可使用配套命令 `watch`，每 5 分钟轮询，在进入新档位时输出提醒，适合接入自己的监控系统。

## 本机设置、统计和消费保护

默认不写调用历史，不启用预算、转码、回退或预置热词。用运行 Magpie 的系统账号执行 `bun cli.mjs init` 会新建配置并开启本机统计，已有文件不会覆盖。也可以直接创建 `~/.magpie-doubao-voice/settings.json`，或用 `DOUBAO_VOICE_HOME` 统一指定配置目录。下列示例启用历史和转码，保留其他默认值。

```json
{
  "history": true,
  "hotwords": [],
  "ffmpeg": true,
  "fallback": null,
  "freeOnly": false,
  "monthlyCny": null
}
```

- `history` 记录请求时间、模型、估计字符或时长、首包和总耗时、结果及抵扣前估价。用量卡片同时显示今天、本月和最近请求。数据按语音 Key 的本机指纹逐月隔离，端到端对话按 App ID 分开。配置对该系统账号的所有登录生效。档案保存在本地，需自行保护和管理保留期限。
- `hotwords` 填字符串数组，适合产品名、术语等。`ffmpeg` 需要系统 PATH 上存在可信的 FFmpeg。转换时使用私有临时文件并在结束后清理。
- `fallback` 可设为 `{"url":"http://127.0.0.1:9000/v1/audio/transcriptions","model":"local-asr"}`。仅限本机回环 HTTP 的 OpenAI 兼容转写服务，可以是 Paraformer 或其他引擎。短识别在云端连接失败、超时、限流或预算拦截时才回退，不转发密钥，禁止重定向。请使用独立的本地服务并避免回指同一个网关。回退仅返回文字，没有说话人和时间戳。
- `monthlyCny` 设置本机每个 Key 的月度抵扣前估价上限，`0` 拦截付费风险请求。`freeOnly: true` 每次调用前用只读凭据核实匹配的免费包。两者都启用时每个条件都要满足。保护模式需写入本机预留记录，失败、取消请求也会保守占用额度。遇到未知单价、可能激活复刻槽位、用量无法预知的双向会话、文件任务或训练会阻止请求。月内已有未定价记录会阻止预算模式继续放行。
- 免费模式取最大单个匹配包的剩余量和本机保守余额中的较小值。新赠包可能需要对账。确认没有在途请求并核对控制台后，可备份并清除对应资源的 `.remaining` 记录。若非正常退出留下 `reserved.lock`，请先确认没有写入进程。**保护只覆盖同一配置目录和 Key 的调用**。项目共享、云端计量延迟、供应商抵扣规则和价格调整都可能产生额外费用，不能保证零扣费。
- 本机按官方公开参考价估算。3.0 每万字符 1.5 元，一个汉字按两个字符。2.0 合成和复刻每万字符 3 元，一个汉字按一个字符。2.0 小时版识别每小时 1 元，按秒向上预留。未定价费用单独标记，统计中的 `micros` 为百万分之一元。历史估价与真实账单分开查看。

## 配套工具

另行下载 [源码](https://github.com/calmaria-cloud/magpie-doubao-voice/releases/tag/v0.4.0)，在解压目录运行 `bun cli.mjs help`。推荐 Bun，也可使用 Node.js 22 或更高版本。Node 的 WebSocket 需在工具目录另装 `ws@8`。Magpie 内运行插件无需这一步。

配套工具从当前进程环境读取 `DOUBAO_VOICE_API_KEY`。管理命令另读 `VOLC_ACCESSKEY`、`VOLC_SECRETKEY`、可选的 `VOLC_SESSION_TOKEN` 与 `VOLC_PROJECT`。端到端对话独立使用语音服务的 `DOUBAO_APP_ID` 和 `DOUBAO_ACCESS_TOKEN`。请从本机安全环境注入，勿放入命令参数、仓库或聊天。配套调用直连火山，不经过 Magpie；同一系统账户、配置路径及 Key 可共用本机用量账本。

### 查询与诊断

    bun cli.mjs voices 团子
    bun cli.mjs voices --refresh --out voices.html
    bun cli.mjs voices --online
    bun cli.mjs services
    bun cli.mjs quota --online --bills
    bun cli.mjs watch
    bun cli.mjs stats
    bun cli.mjs stats 2026-01-15 --calls
    bun cli.mjs stats --dialog
    bun cli.mjs bills 2026-01

离线目录包含 809 个音色 ID，来自公开文档。`--refresh` 重新拉取公开目录。`--online` 只查账号关联的 2.0 列表。HTML 本地检索无需密钥，只有点击试听才向火山 CDN 请求对应样音。语言为原声参考，账号可用性和语种支持以服务为准。

下列带 `--run` 的命令会上传指定内容或生成测试语音，可能产生费用。`check` 生成通用短句，在内存中送回识别，报告耗时和匹配结果，不会录音或外放。`--debug-text` 可为单次诊断输出文本到标准错误，请勿在共享日志环境使用。试听输出必须是新文件。

    bun cli.mjs check --run
    bun cli.mjs preview --voice multi_female_tuanzi_v3_uranus_bigtts --out sample.wav --run
    bun cli.mjs say --out narration.wav --speed 1.1 --pitch 1 --style 自然 --run < script.txt
    bun cli.mjs recognize speech.wav --word 行业术语 --run
    bun cli.mjs recognize meeting.mp3 --file-mode --speakers --srt --run > meeting.srt

### 标准版长录音和复刻音色

标准版只向火山提交它能获取的 HTTPS 链接。可用短期签名 URL，从标准输入提供，避免出现在进程参数中。命令不会建立公开存储。用返回的任务 ID 查询进度，完成后可加 `--srt`。`result` 只查状态，不会重提任务。

    bun cli.mjs submit --format wav --speakers --run < recording-url.txt
    bun cli.mjs result TASK_ID
    bun cli.mjs result TASK_ID --srt

只有对声音拥有使用和训练授权时才可提交复刻。准备清晰的授权录音，3.0 建议 10–60 秒，最大 10 MB。使用已开通的音色 ID，或在服务支持时配合 `--custom` 指定自定义名称。会占用训练次数，可能覆盖已有音色。首次合成自定义音色可能激活付费槽位。工具不自动购买、训练、合成或激活。可选 `--show-samples` 返回临时试听链接，按私密数据保护。

    bun cli.mjs clones Active
    bun cli.mjs clone-status SPEAKER_ID --version 3
    bun cli.mjs train SPEAKER_ID authorized.wav --version 3 --consent --run
    bun cli.mjs clone-status SPEAKER_ID --version 3 --show-samples

### 实时流

命令从标准输入读取，适用于支持二进制管道的终端。识别和对话的输入均为 16 kHz 单声道 S16LE 裸 PCM，识别每行输出一个 JSON 结果，`final` 表示最终结果。合成和对话输出 24 kHz 单声道 S16LE PCM。流式合成从标准输入读取 UTF-8 文本片段，可接语言模型的增量输出。双向 2.0 可在 `stream tts` 后加 `--model doubao-seed-tts-2.0`。

    bun cli.mjs stream asr --run < input.pcm
    bun cli.mjs stream tts --run < script.txt > speech.pcm
    bun cli.mjs stream dialog --run < question.pcm > answer.pcm

对话默认单轮，输入结束后等待答复。`--continuous` 使用服务端断句，持续提供音频直到结束连接，流结束就关闭会话。默认会话超时 10 分钟。JS 接口可用 `signal` 取消，`timeout` 单位为毫秒。连续对话可监听事件 450 清空播放器旧音频，359 表示本轮音频结束。应用自行选择音频输入和播放设备。

```js
import { live } from './lib/live.mjs'

async function* words() {
  yield '欢迎参加'
  yield '本次会议。'
}
for await (const event of live('tts', words(), { key: process.env.DOUBAO_VOICE_API_KEY })) {
  if (event.audio) process.stdout.write(event.audio)
}
```

## 隐私与验证

Magpie 的 `plugin-auth.json` 存储登录信息，选用管理查询后，管理凭据会写入账号 metadata，请按明文密钥保护文件、目录和备份。共享网关中有用量权限的人可能看到项目名和金额。插件不主动记录语音原文和音频，网关、配套工具标准输出及客户端自己的日志策略另行管理。

语音只发往 `voice.cn-beijing.volces.com` 和 `openspeech.bytedance.com`。管理操作仅签名至 `open.volcengineapi.com` 的上表只读接口，不向语音请求发送管理凭据。用户主动选择的本机回退、官方目录更新和试听各有独立目的地。

`npm test` 使用模拟云端响应。可用 FFmpeg 时会生成短静音测试格式转换。另已在隔离环境验证 Magpie 音频路由和参数传递，实际云端验证了 2.0/3.0 HTTP 及双向合成、2.0 短识别与实时识别。账单和免费包管理接口、长录音、复刻训练及端到端对话尚未做真实账号全流程验证。

## English quick start

Add `github:calmaria-cloud/magpie-doubao-voice` in Magpie. Sign in with a standalone Doubao Voice API key. Use `/v1/audio/speech` or `/v1/audio/transcriptions` with the model IDs above, prefixed by `doubao-voice/`. The second login method optionally queries project packs and monthly metered bills using separate read-only IAM credentials. Bill access reads project-wide usage rows and filters voice products in memory. Usage is delayed. Local spending controls cannot guarantee a zero bill.

[Download the searchable offline voice library](https://github.com/calmaria-cloud/magpie-doubao-voice/releases/download/v0.4.0/doubao-voices.html) and choose English. For optional streaming, recording jobs, and voice management, download the source and run `bun cli.mjs help`. The companion uses environment variables, independently of gateway logins. `--run` authorizes cloud input and potential charges. Only train on recordings you have permission to use.

## 参考与许可

[Magpie 插件](https://usemagpie.ai/docs/zh/plugins) · [音色 3.0](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-voice-list) · [官方样音](https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1) · [音色 2.0](https://docs.volcengine.com/docs/doubao-voice/tone-list-3) · [计费说明](https://docs.volcengine.com/docs/doubao-voice/billing-instructions) · [资源包状态](https://docs.volcengine.com/docs/doubao-voice/resource-packs-status-effect-package-status-information) · [账单明细](https://docs.volcengine.com/docs/billing-center/list-bill-detail-page-query-bill-details)

[HTTP 合成](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming) · [双向合成](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-websocket) · [流式识别](https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-automatic-speech-recognition-websocket) · [录音标准版](https://docs.volcengine.com/docs/doubao-voice/large-model-recording-file-recognition-standard-version-api) · [极速版](https://docs.volcengine.com/docs/doubao-voice/large-model-recording-file-lite-recognition-api) · [声音复刻](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-voice-cloning-register) · [端到端对话](https://docs.volcengine.com/docs/doubao-voice/end-to-endreal-time-speech-large-model-api-access-document)

插件代码采用 MIT 许可。音色名称、标识与外部样音归相应权利人所有，使用受服务条款约束。
