// tests/model-variants.test.mjs —— 思考档位（variants）的语义锁

import test from "node:test"
import assert from "node:assert/strict"

import { _internal } from "../index.mjs"

const { staticModels } = _internal

test("reasoning 模型挂 low/medium/high 三档，值与网关口径一致", () => {
  const models = staticModels()
  const flash = models["qwen3.8-flash"]
  assert.deepEqual(Object.keys(flash.variants), ["low", "medium", "high"])
  assert.equal(flash.variants.low.reasoningEffort, "low")
  assert.equal(flash.variants.medium.reasoningEffort, "medium")
  assert.equal(flash.variants.high.reasoningEffort, "high")
})

test("非 reasoning 模型不挂档位（避免 UI 给出无效档）", () => {
  const models = staticModels()
  assert.equal(models["qwen3.8-max"].variants, undefined)
  assert.equal(models["glm-5.2"].variants, undefined)
})

test("每个挂档位的模型 capabilities.reasoning 都为真", () => {
  for (const model of Object.values(staticModels())) {
    if (model.variants) assert.equal(model.capabilities.reasoning, true, model.id)
  }
})