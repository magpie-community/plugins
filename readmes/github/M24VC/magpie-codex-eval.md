# Magpie Codex Eval · 逐帳號降智測試

這是一個 **Magpie Page 外掛**，在 Magpie 裡逐個帳號執行 **糖果題、指紋檢測、畫鵜鶘**。每個請求都會帶上 `X-Magpie-Account`，固定送到你選的那個帳號或 API Key；失敗時直接回報，不會自動換號或改用其他帳號。

> 原始碼：[M24VC/magpie-codex-eval](https://github.com/M24VC/magpie-codex-eval) · [Releases](https://github.com/M24VC/magpie-codex-eval/releases) · [GitHub Packages](https://github.com/users/M24VC/packages?repo_name=magpie-codex-eval)

![糖果題逐帳號測試（模擬 Gateway 示範）](docs/preview-candy.png)

## 功能

- **帳號列表**：讀取 `GET /v1/magpie/accounts?models=1`，顯示 Magpie 的訂閱帳號與 API Key（不含密鑰），包含已停用的帳號。
- **模型列表**：只顯示所選帳號可用的模型，來源是 Magpie 的帳號清單與 `/v1/models`。
- **三種測試**：
  - **糖果題**：1–10 輪，評分標準為獨立出現的 `21`，顯示正確率、作答分布與原始回答。
  - **指紋檢測**：三道並行挑戰，使用與桌面版相同的參考庫與過渡序列重排演算法；完整 3 題有效時顯示候選模型歸因機率。
  - **指紋庫更新**：內建 2026-12-18 的 84 模型參考庫；指紋頁可一鍵從 Dubias 官方來源檢查更新，下載後驗證 SHA-256，並保留離線內建版本。
  - **畫鵜鶘**：原版 HTML 或多合一版 SVG，結果直接在頁面下方以沙盒 iframe 預覽（停用模型產生的 JavaScript）。
- **請求模式**：可選標準 Responses API 或 Chat Completions，由 Magpie Gateway 負責轉換與認證。
- **介面語言**：English、繁體中文、简体中文，選擇會記在瀏覽器 localStorage。
- **不重試已成功結果**：每個請求最多 3 次嘗試（只在可重試的錯誤或無效回答時重試）；取消會中止目前請求，但不保證上游立即停止計費。

## 安裝到 Magpie

需要：

- 支援 `page.service` 的 Magpie（建議使用包含 `/v1/magpie/accounts` 與 `X-Magpie-Account` 的近期版本；非 ASCII 帳號名稱需要 v0.1.2658+）。
- Magpie 內建的 Bun 外掛宿主（Bun 1.4.2+），或本機有 Node.js 20+ 可用來跑獨立示範。

在已安裝 Magpie 的電腦上，建議直接從 GitHub 安裝：

```powershell
magpie plugin add github:M24VC/magpie-codex-eval
```

也可以從本機資料夾安裝：

```powershell
magpie plugin add "D:\原碼\AI降智測試桌面板\magpie-codex-eval"
```

### GitHub Packages

版本 `0.2.0` 也會發佈到 GitHub Packages：`@m24vc/magpie-codex-eval`。GitHub Packages 需要 npm 驗證（token 至少要有 `read:packages`），所以一般使用者仍建議用上面的 GitHub repo 安裝。若已設定好 GitHub Packages registry 與 token，可使用：

```powershell
magpie plugin registry https://npm.pkg.github.com
magpie plugin add @m24vc/magpie-codex-eval
```

也可直接從 [Releases](https://github.com/M24VC/magpie-codex-eval/releases) 下載 `v0.2.0` 原始碼壓縮檔。

如果 Magpie 的 CLI 不在 PATH，請在 Magpie 的設定或安裝資料夾找到 `magpie` 執行檔後再執行。安裝後開啟 Magpie → **Plugins → Codex Eval**（或「Codex 降智測試」）。

> 外掛會啟動只綁定 `127.0.0.1` 的本機服務（預設連接埠 `3492`）。若連接埠被佔用，可在 Magpie 外掛選項把 `port` 改成其他號碼；外掛頁面的 `boot.js` 會讀取選項並連到相同連接埠。

## 使用方式

1. 開啟 **Codex Eval** 頁面，按 **重新整理** 讀取 Magpie 的帳號與模型。
2. 在左側選擇 **帳號**（例如某個訂閱帳號或 API Key）與該帳號可用的 **模型**。
3. 選擇 **糖果題 / 指紋檢測 / 畫鵜鶘**，設定輪數、推理強度、圖片版本或請求模式。
4. 按 **開始測試**。請求會固定帶 `X-Magpie-Account: <pin>`，只會嘗試該帳號。
5. 查看 KPI、圖表與 **原始明細**；畫鵜鶘成功後會直接顯示沙盒預覽。
6. 切到 **指紋檢測** 時可看到目前參考庫日期與模型數；按 **更新參考庫** 會向 `https://lm.ikale.io/data/`（必要時使用 jsDelivr 鏡像）檢查是否有新版。

> 指紋庫更新需要 Magpie 內建的 Bun，或 Node.js 22.15+ 提供的 zstd 解壓縮。較舊的 Node.js 仍可使用內建參考庫，只是不能下載新版。

每次請求都會消耗所選帳號的供應商額度。`X-Magpie-Account` 只會被 Magpie 消費，不會轉送到上游供應商。

## 開發與獨立示範

不需要先安裝 Magpie，也能用內建的模擬 Gateway 預覽介面：

```powershell
cd magpie-codex-eval
node dev.mjs
```

開啟終端機印出的網址（預設 `http://127.0.0.1:3492/`）。`dev.mjs` 只連本機模擬 Gateway，不會呼叫真實模型或消耗額度。可用 `CODEX_EVAL_PORT=0 node dev.mjs` 隨機挑選空閒連接埠。

執行測試：

```powershell
cd magpie-codex-eval
node test/run.mjs
```

`npm test` 也會執行同一支 `test/run.mjs`。

測試包含：

- 指紋歸因結果與 Go 版 `internal/fingerprint/testdata/analyze.json` 的數值對照（誤差 < 1e-9）。
- 糖果題評分、畫鵜鶘 HTML/SVG 抽取、指紋三道並行取樣。
- Gateway 的帳號列表、Responses/Chat SSE 解析、`X-Magpie-Account` 固定與錯誤分類。
- 外掛本機服務的 token 驗證、目錄、三種測試、預覽端點與狀態輪詢。

## 運作方式

```
Magpie 外掛頁（ui/）
  └─ 本機服務 127.0.0.1:3492（lib/server.mjs）
       ├─ GET  /api/catalog  → Magpie Gateway /v1/magpie/accounts + /v1/models
       ├─ POST /api/run      → 建立背景工作（固定 account.pin）
       ├─ GET  /api/state    → 輪詢進度與結果
       └─ POST /api/cancel   → 中止目前工作
            └─ lib/gateway.mjs → POST /v1/responses 或 /v1/chat/completions
                                 Header: X-Magpie-Account: <pin>
                                         X-Magpie-Session: <uuid>
```

### Gateway 認證

外掛服務只在伺服器端讀取 Gateway 呼叫金鑰，來源優先順序如下：

1. 環境變數 `MAGPIE_API_KEY` 或 `MAGPIE_GATEWAY_KEY`。
2. 外掛選項 `gatewayKeyName` 指定的 `caller-keys.json` 啟用項目（精確名稱）。
3. `caller-keys.json` 中第一個啟用且含 `secret` 的項目。

設定資料夾依序使用 `MAGPIE_CONFIG_DIR`、`XDG_CONFIG_HOME/magpie`、`~/.config/magpie`；Gateway 位址使用 `MAGPIE_ADDR`、`settings.json` 的 `port`，否則預設 `http://127.0.0.1:3425`。外掛只允許連到 loopback，不會把呼叫金鑰送到遠端位址。金鑰不會傳到瀏覽器頁面。

### 外掛結構

| 檔案 | 用途 |
| --- | --- |
| `package.json` | Magpie 外掛 manifest、`page.service` 連接埠與選項 |
| `index.mjs` | OpenCode v1 形式的 `{ id, server }` 入口，啟動本機服務 |
| `page/index.html`、`page/boot.js` | Magpie 沙盒頁面啟動器，導向本機服務 |
| `ui/index.html`、`ui/app.mjs`、`ui/style.css` | 三語儀表板介面與圖表 |
| `lib/gateway.mjs` | 帳號／模型查詢、Gateway 呼叫、SSE/JSON 解析 |
| `lib/core.mjs` | 糖果題、指紋、畫鵜鶘工作流程與重試 |
| `lib/fingerprint.mjs` | 由 Go 核心移植的指紋特徵與歸因演算法 |
| `lib/rerank.mjs`、`lib/rerank-wasm.mjs` | Dubias 短名單重排的核心，維持與 Go／TypeScript SDK 相同的數值結果 |
| `lib/prompts.mjs` | 原插件題目與 HTML/SVG 抽取 |
| `data/fingerprint/` | 指紋參考庫、模型資料、挑戰題庫與授權 |
| `dev.mjs` | 不含真實模型的獨立示範伺服器 |

## 安全與限制

- 頁面使用隨機 token 與 `X-Codex-Eval-Token` 驗證 API；只接受本機 Host 與 Magpie 沙盒來源。
- 模型產生的 HTML/SVG 以 `sandbox` iframe 顯示，內層 CSP 禁止 script、網路與外部資源。
- 只測試 Magpie 帳號列表中存在的帳號，且模型必須在該帳號的 `models` 清單內；不支援繞過 Magpie 直接填外部 Base URL + API Key。
- `auto/`、`group/` 等動態路由不屬於單一帳號，因此此頁面只使用 `<provider>/<model>` 與明確的帳號 pin。
- 指紋歸因是基於參考庫的證據，不是模型身分的絕對證明；完整 3 題有效樣本才有歸因機率。
- SIWC 檢測依賴 CPA 的 OAuth 綁定，不在此 Magpie 外掛範圍。
- 模型生成的 HTML/SVG 若包含無限動畫或大量 SVG 節點，仍可能拖慢瀏覽器；此服務不執行模型產生的 JavaScript。

## 來源與授權

題組、評分與指紋參考資料源自 [haowang02/cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval/tree/33d580559423cb0f2a6cf35bc2f3e0b1b5863416) 與 [Ikaleio/dubias](https://github.com/Ikaleio/dubias/tree/9db0f219503bbad738f98d26624992486e47108a)，依 MIT 授權使用。授權全文見 [LICENSE](LICENSE) 與 [data/fingerprint/LICENSE](data/fingerprint/LICENSE)。

## English

Magpie Codex Eval is a page plugin for Magpie that tests one selected account or API key at a time. It reads `/v1/magpie/accounts?models=1`, pins every gateway request with `X-Magpie-Account`, and runs the candy benchmark, numeric fingerprint detection, and pelican artwork tests without falling back to another account.

Install from this folder with `magpie plugin add <path-to-magpie-codex-eval>`, then open **Plugins → Codex Eval**. The fingerprint panel shows the active 84-model bank and can fetch the latest official Dubias detector without reinstalling; downloads are verified and cached locally. For a standalone UI preview without a real Magpie gateway, run `node dev.mjs` from this folder. The UI supports English, Traditional Chinese, and Simplified Chinese. See the sections above for protocol, security, and licensing details.
