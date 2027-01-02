# `opencode-binnies-auth` — Binnies Azure Gateway Plugin for Magpie

輕量、**零外部依賴**嘅 Magpie / OpenCode Provider 插件（Provider ID：`binnies-plus`），專為 Binnies Azure AI Foundry Gateway（`https://llm.binnieshkdigital.com/v1`）而設。一次過處理 Codex、Claude Code、Alma 嘅跨客戶端相容性、真實 effort 控制（含 `max`）、動態模型／單價抽取，以及每條 API Key 每月 `$25 USD` 額度追蹤。

---

## 核心能力

### 1. 動態模型、原生 Effort 與真實單價抽取

登入後插件會用**每條 API Key** 即時 `GET /v1/models`（base URL `https://llm.binnieshkdigital.com/v1`），按該 key 真實回傳嘅模型清單建立 Magpie 模型目錄：

- 自動過濾非文字模型（`text-embedding-3-large`、`MAI-Image-*`、`nano-banana` 等 embeddings／image 模型）。
- 只保留上游真正支援嘅 thinking effort 檔位，**唔會擅自加減**；`max` 會如實宣告，避免被 Magpie 降級。
- 直接採用上游 pricing（USD / 1M tokens），修正 DeepSeek 定價為 `$0.30 / $1.20 / $0.006`（input / output / cache read）。

目前 Binnies `/v1/models` 嘅 5 個 text models（實際以每個 key 即時回應為準）：

| Model ID | 原生 effort levels | Input / Output / Cache Read (USD / 1M tokens) |
| --- | --- | --- |
| `gpt-6-luna` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `$0.10` / `$0.50` / `$0.01` |
| `gpt-6.1-terra` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `$1.00` / `$5.00` / `$0.05` |
| `gpt-6.1-sol` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `$2.00` / `$10.00` / `$0.10` |
| `gpt-6.2-sol` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `$2.00` / `$10.00` / `$0.10` |
| `DeepSeek-V4.1-Flash-1017` | `none`, `high`, `max` | `$0.30` / `$1.20` / `$0.006` |

### 2. 三端 Effort 真正對齊策略

| 模型家族 | 對外（Codex / Claude Code / Alma） | 插件實際出站 | 做咗咩 |
| --- | --- | --- | --- |
| GPT 系列（`gpt-6-*`） | Codex `/v1/responses`、Claude Code `/v1/messages`、Alma `/v1/chat/completions` | 統一 `/v1/responses`（`npm: "@ai-sdk/openai"`） | Codex / Claude Code / Alma 全部原生保留 `reasoning.effort: "max"`，唔會被 `max → xhigh` 降級；保留 `text.verbosity` |
| `DeepSeek-V4.1-Flash-1017` | 同上三端 | 統一 `/v1/chat/completions`（`npm: "@ai-sdk/openai-compatible"`） | 插件注入 nested `reasoning: { effort }`（優先讀 `X-Magpie-Effort`），修復 top-level `reasoning_effort` 被上游無視、`rt = 0`；同時避開 DeepSeek `/v1/responses` 多輪約 75% 失敗率，並保留 tool calling |

其餘出站正規化：剝離全部 `X-Magpie-*` headers、清除空 `tool_calls: []`、清理 `input` 陣列內 `item.type === "reasoning"` 嘅 `content`、處理 DeepSeek 唔支援嘅 `text.verbosity`。

> 上游冇原生 Anthropic `/v1/messages`；Claude Code 請求由 Magpie 翻譯，再由插件喺出站最後一跳修正。

### 3. 可選上游餘額自動探測 + 本地 `$25/月`（1 號重置）帳本兜底

- 插件會 best-effort 探測上游餘額 API（`/key/info`、`/v1/usage`、`/api/usage/token`、`/v1/dashboard/billing/subscription`）；上游日後一旦開啟，會自動採用回傳嘅 USD 餘額／限額。
- 目前上游未有原生 spend／budget API，會無縫 fallback 到本地原子帳本：以 API Key 嘅 **SHA-256 fingerprint（12 位 hex）** 作索引，按 `Asia/Hong_Kong` 每月 1 號 `00:00:00+08:00` 自動重置，並歸檔過去 12 個月。
- 每條 key 獨立 `$25 USD` 額度；`auth.usage()` 透過 Magpie 顯示 used%／`$x / $25`／下次重置時間。

---

## 安裝

### 由 GitHub 直接安裝（同事用）

```bash
magpie plugin add github:2210209z/opencode-binnies-auth
```

> Repo 已批准公開（`https://github.com/2210209z/opencode-binnies-auth`），公司 gateway URL 可以放喺公開 repo。

### 本地安裝（開發／實測）

喺專案目錄執行：

```bash
magpie plugin add ./
```

### 登入 4 條 API Key

每條 key 係一個獨立帳戶，重複執行 4 次入齊 4 條 key：

```bash
magpie plugin login binnies-plus
```

### 檢查每月額度

```bash
magpie quota binnies-plus
# 首次未有讀數時可強制刷新：
magpie quota refresh binnies-plus
```

預設應見到 4 行，每行對應一條 key 嘅當月 `$25` 額度與重置時間。

---

## 安全聲明

- **零明文 key 儲存**：repo、本地帳本、cache key、log 都唔會儲存或輸出 API Key；帳本只以 12 位 SHA-256 hex fingerprint 作索引。API Key 只交由 Magpie 自己嘅 auth store 管理。
- **零 key／零電郵**：原始碼、測試、文件、範例一律唔包含任何真實 API key、token 或個人電郵。
- **每次請求即時讀 key**：`auth.loader()` 冇 module-level key 快取，避免多帳戶併發時用錯 key。
- **不洩漏內部 headers**：所有 `X-Magpie-*` 喺出站前剝離。
- **記帳故障隔離**：帳本寫入錯誤唔會阻斷模型回應；HTTP 422 只喺 body 命中嚴格 regex `/max[_ ]?budget|\bbudget(?:[\s_-]+(?:has been|is|was))?[\s_-]+(?:exceeded|exhausted|reached)\b|spending[\s_-]+limit|quota[\s_-]+(?:exceeded|exhausted)|insufficient[\s_-]+(?:quota|credit|credits|balance|funds)/i` 時，才將該 key 標記為當月耗盡——即只認 `max_budget`、`budget ... exceeded/exhausted/reached`、`spending limit`、`quota exceeded/exhausted`、`insufficient quota/credit/credits/balance/funds`；唔會 match 淨係 `budget`／`quota`／`exceeded`。

---

## 已知上游邊界

- **`gpt-6.1-terra` 嘅 `none`**：上游仍會思考（實測行為）；插件只如實反映原生檔位，唔會假裝關閉 thinking。
- **`gpt-6.1-sol` 等動態模型**：屬 `/v1/models` 動態發現；上游新增／移除 text model、effort 檔位或 pricing 時，插件會自動跟隨，毋須改 code。
- **Multi-key Responses `encrypted_content` 400 提示**：多 key 輪換時，若把 Key A 產生嘅 reasoning item（`encrypted_content`）原封不動交去 Key B，Responses 請求可能回 400；遇到就開新 session／移除該 reasoning item，唔好跨 key 重用 encrypted reasoning。
- **DeepSeek `/v1/responses` 多輪**：上游多輪失敗率高（實測約 75%），所以插件統一將 DeepSeek 路由去 `/v1/chat/completions`；Codex 嘅 `/v1/responses` 入站會經 Magpie／插件轉譯。
- **上游額度 API**：現時未提供原生 `$25` 用量 API，故以本地帳本為準。

---

## 進階設定（`createBinniesPlugin` JS factory options）

> 以下全部係 **JS factory options**，即係喺 `createBinniesPlugin(input, options)` 傳入嘅選項；呢啲**唔係** Magpie `auth.options` boolean 開關，Magpie UI 冇對應 checkbox。

帳本預設路徑：`~/.config/magpie/binnies-plus-quota.json`（可用環境變數 `MAGPIE_BINNIES_QUOTA_FILE` 覆蓋）。

| Factory Option | 預設值 | 說明 |
| --- | --- | --- |
| `providerId` | `"binnies-plus"` | Magpie provider ID |
| `baseURL` | `"https://llm.binnieshkdigital.com/v1"` | 上游 gateway base URL |
| `quotaFile` | `~/.config/magpie/binnies-plus-quota.json` | 本地額度帳本路徑 |
| `monthlyLimitUsd` | `25` | 每條 key 每月上限（USD） |
| `timeZone` | `"Asia/Hong_Kong"` | 每月 1 號重置時區 |
| `deepseekVerbosityStrategy` | `"medium"` | DeepSeek 唔支援嘅 `text.verbosity` 處理（`"medium"` 或 `"remove"`） |
| `contextCap` | `500000` | GPT/Azure-LiteLLM context 上限；`0` 明確關閉 cap（保留 raw）；DeepSeek floor `1,000,000` 永不降低 |
| `balanceURL` | 未設定（自動探測） | 指定上游餘額 endpoint；未設定時 best-effort 探測 `/key/info` 等路徑 |
| `discoveryTimeoutMs` | `8000` | `/v1/models` 動態 discovery timeout |
| `discoveryTtlMs` | `300000` | discovery cache TTL（5 分鐘） |
| `lazyDiscoveryTimeoutMs` | `1500` | lazy／on-demand discovery timeout |
| `discoveryFailureBackoffMs` | `60000` | discovery 失敗後 backoff（1 分鐘） |
| `balanceTimeoutMs` | `5000` | 上游 balance probe timeout |
| `balanceMissTtlMs` | `21600000` | balance miss cache TTL（6 小時） |
| `balanceHitTtlMs` | `300000` | balance hit cache TTL（5 分鐘） |
| `fetch` | `globalThis.fetch` | DI：自訂 fetch implementation（測試用） |
| `now` | `() => new Date()` | DI：自訂時鐘（測試／rollover 用） |
| `discoveryCache` / `balanceCache` | `new Map()` | 可選 cache 容器（測試用） |

手動校準：可編輯帳本對應 fingerprint 嘅 `manualOffsetUsd`（例如安裝前當月已用 `$6.50`，就填 `6.5`）；毋須手動清零，下月 1 號會自動 rollover。

---

## 開發與驗證

需要 Node.js 18+，零 `npm install`：

```bash
npm test
node scripts/eval-e2e.mjs --mode all                    # G0–G5「得 / 唔得」實測驗收
node scripts/eval-e2e.mjs --mode all --skip-sol-61      # 慳預算：略過 gpt-6.1-sol 呼叫
node scripts/marketplace-check.mjs                      # 上架前安全／衞生檢查
```

`eval-e2e.mjs` 只會打本地 Magpie loopback gateway（預設 `http://127.0.0.1:3425`），所有報告輸出都會遮蔽敏感資料。
