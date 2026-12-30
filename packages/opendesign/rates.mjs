// The Design Plan's own deduction multipliers — the "额度扣除倍率" table that
// https://open-design.ai/zh/model-credits/ publishes: one table under Go,
// Plus, Pro and Max. https://open-design.ai/pricing.md says the same (both
// read 2026-12-24). The vendor calls the current multipliers limited-time
// ones that it may change. They apply only to Coding Plan
// allowance. A rate is what one dollar of model spend takes out of that
// allowance: 0.27× is cheaper than 1×, 4× is four times dearer.
//
// The catalog's cost words are a different thing, and mostly disagree:
// amr-link calls Claude Haiku 5.5, GPT-6 Luna and MiMo V2.6 Flash "low"
// while the plan charges 4× for them, calls GLM-5.3 Flash "low" while the
// plan charges 1×, and calls DeepSeek V4 Pro "high" while the plan charges
// 1×. So a rate read off those words is wrong for most models; the table
// below wins, and only a model it doesn't name (a new one, or one the table
// stopped naming) falls back to its catalog word.
//
// The table names DeepSeek V4.1 Flash 1214 (0.42×). The page says DeepSeek
// V4.1 Flash itself was upgraded to
// that 1214 version, and the pricing page lists the unsuffixed id
// (data-model-id="deepseek-v4-1-flash") under the name "DeepSeek V4.1 Flash
// 1214", so both ids are 0.42×. Its "限时谷价" row (0.21×) is a time-limited
// promotional price, not a model id. GLM-5.3 FlashX is no longer named, so it
// falls back to its catalog word. DeepSeek V4.1 Flash Eco is the same model on the low-priority,
// high-quota schedule (the vendor's announcement: 模型效果完全无损), charged
// 0.27×. The live catalog also lists the 1214 eco id
// (deepseek-v4.1-flash-eco-1214); the vendor's official X gives the current
// Eco rate as 0.27×, so it is 0.27× too. Left unnamed it falls back to its
// catalog word low → 0.5×. Kimi K3.2 Flash is 0.6× in the table (it was
// 0.75× when read 2026-12-22); its catalog word low would fall back to 0.5×,
// so it is named too.
export const RATES = {
  "claude-haiku-5.5": 4,
  "deepseek-v4-flash": 1,
  "deepseek-v4-flash-vision-exp": 1,
  "deepseek-v4-pro": 1,
  "deepseek-v4.1-flash": 0.42,
  "deepseek-v4.1-flash-1214": 0.42,
  "deepseek-v4.1-flash-eco": 0.27,
  "deepseek-v4.1-flash-eco-1214": 0.27,
  "glm-5.3-flash": 1,
  "gpt-6-luna": 4,
  "hy4-flash": 1,
  "hy4-preview": 1,
  "hy4.1-flash": 1,
  "kimi-k2.7-code": 1,
  "kimi-k3.2-flash": 0.6,
  "mimo-v2.6-flash": 4,
  "mimo-v2.6-pro": 4,
  "minimax-m3.1-flash": 1,
  "minimax-m4": 1,
}
