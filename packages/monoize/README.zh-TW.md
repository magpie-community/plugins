# Monoize 的 Magpie 供應商外掛

[English](README.md) · [简体中文](README.zh.md) · [日本語](README.ja.md)

Monoize 是以 Rust 編寫的 AI API 閘道。
它在 OpenAI Responses、Chat Completions、Anthropic Messages 和 Gemini GenerateContent 之間轉換協定。
它將一個邏輯模型路由至多個上游 Channel，並在同一個行程內提供管理主控台。

此外掛是第三方配接器，用於將一個或多個 Monoize 執行個體接入 [Magpie](https://usemagpie.ai/)。
每個帳號使用一個 Monoize 位址和 API Key。
Magpie 使用 OpenCode v1 供應商格式和密碼輸入類型。
外掛也包含適用於 OpenCode 2 的配接器。

## 安裝和登入

在社群套件可用之前，請加入此外掛目錄的絕對路徑：

```bash
magpie plugin add /absolute/path/to/plugin-directory
```

社群接收並發佈外掛後，可依套件名稱安裝，或在 Magpie 的外掛頁面搜尋 `Monoize`：

```bash
magpie plugin add @magpie-community/opencode-monoize-auth
```

登入並重新整理供應商：

```bash
magpie plugin login monoize
magpie provider refresh monoize
```

使用本機資料夾時，請保留該目錄：Magpie 會直接載入它。
依提示輸入 Monoize 位址和 API Key。
例如，使用 `http://localhost:8080` 或 `https://monoize.example.com/v1`。
位址可以包含部署子路徑。
儲存帳號前，外掛會透過 `GET /v1/models` 驗證金鑰。
Magpie 將金鑰保存在自己的外掛認證儲存區。
在應用程式中登入後，請在 Monoize 供應商頁面選擇「取得模型」。
OpenCode 2 會先儲存金鑰，再探索模型；登入時不會驗證金鑰。
其終端介面可能會在輸入時顯示金鑰。

重複登入可加入其他金鑰或執行個體。
加入帳號後，請重新整理供應商的模型清單。
所有帳號共用 `monoize` 供應商的模型池。
Magpie 會將模型請求路由至列出該模型 ID 的帳號。
請確保不同執行個體中相同 ID 的模型可以互換。
否則，請在 Magpie 中為每個帳號選擇合適的模型。

## 模型和請求

外掛列出每個金鑰可存取的模型。
如果 `GET /v1beta/models` 提供輸入和輸出限制，外掛也會讀取這些限制。
`claude-*` 預設使用 Messages，GPT-5、GPT-6、`o` 系列和 Codex 使用 Responses。
其他模型 ID 預設使用 Chat Completions。
外掛也根據模型 ID 推斷初始推理設定，因此自訂別名可能需要在 Magpie 中調整。

外掛向 Magpie 宣告 Chat Completions、Responses 和 Messages 協定。
Magpie 會先將 Gemini 用戶端請求轉換為宣告的協定，再轉發給 Monoize。
Magpie 可以透傳使用宣告協定的受支援用戶端請求。
Monoize 仍會套用已設定的路由、轉換和模型限制。
模型清單可能包含不支援對話的模型。
請只選擇適合用戶端和任務的模型。

## 餘額和限制

Magpie 可以在帳號檢視和 `magpie quota` 中顯示錢包餘額。
如果 API Key 啟用了子帳戶，顯示子帳戶餘額；否則顯示金鑰擁有者的餘額。
無限餘額顯示為 `Unlimited`。
餘額僅供參考，歸零時不會停用帳號。
有效方案或免費模型仍可能允許請求。
API Key 餘額端點不提供方案用量，因此外掛不會顯示方案額度視窗。
請在 Monoize 控制台查看方案用量和實際計費。
