# End-to-end verification — 2026-12-16 20:30–20:50

This records the actual MiniMax Design turn after the first report, including
the error shown in the screenshot.

## Failed turn 20:30:36 (Design → Magpie → workbuddy-ai → 403)

- Design session `ses_dedf6205fffeP0Ys6WeGw7uLWG`, message `你好`, model
  `user-custom-magpie/__hub_reasoning__["workbuddy-ai/deepseek-v4.1-flash","max"]`.
- magpie usage record: `agent: minimax-design`, `provider: workbuddy-ai`,
  `req: workbuddy-ai/deepseek-v4.1-flash`, `status: 403`, `ms: 9359`,
  `err: WorkBuddy AI: request illegal — WorkBuddy restricted this account for
  unusual activity; it stays out until WorkBuddy lifts that, which an appeal
  (Submit feedback in WorkBuddy) asks for`.
- Design maps a custom provider 401/403 to `MODEL_PROVIDER_AUTH_FAILED`, whose
  UI text is `自定义模型认证失败，请在模型设置中检查 API Key、接口地址和自定义
  Headers。` This was an upstream account restriction, not a bad key, URL or
  header: magpie accepted the gateway key and attributed the call to
  `minimax-design`.

## Working turn 20:42:22 (Design → Magpie → routing group → 200)

- Changed the session model to the routing group `auto/deepseek-v4.1-flash`
  (the first `auto/…` item in the same Magpie model menu), then sent `你好`
  over Design's own workspace WebSocket (not a direct HTTP call).
- Received Design `message_accepted`, `part_delta` stream and final text:
  `你好！《哈吉米大战怪兽》的 61 秒成片已经导出好了，随时可以接着做。…`
- magpie usage record: `agent: minimax-design`, `provider: workbuddy`,
  `req: group/auto-deepseek-v4-1-flash`, `served: deepseek-v4.1-flash`,
  `status: 200`, `ms: 3863`, `ttft_ms: 2724`, `in: 82465`, `out: 132`,
  `reasoning: 83`, `request_type: stream`.
- Set `config.homeAgentModelId` in hub-config to the encoded
  `auto/deepseek-v4.1-flash,max` model id, restarted Design, and sent `你好`
  again: `session_switched.model_id` is the auto model and the turn returns
  `session_idle` with a normal reply. The default is now the working group.

## Takeaway

The Magpie ↔ Design connection and key are correct. A bare provider model can
be up or restricted by that vendor account (WorkBuddy AI here). Pick an
`auto/…` routing-group model first; it has failover across providers.
