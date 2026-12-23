// 决策模型（SystemOne）的请求转发。
//
// magpie 把决策请求发到 provider 的 `{baseURL}/systemone`，由插件的 fetch 接住。
// 端砚的 /v1/systemone 与 magpie 的协议形状一致，只差三处，这里补齐：
//   - model 归一成 intern-decision-4b（magpie 传的是 `provider/model`）；
//   - noul 题缺 criteria 时补上 true/false 两个键（端砚要求，见 zuosus/dsh-decision-engine#3）；
//   - choice 题的 choices 数组转成端砚的 criteria 对象（端砚的 choice 只收对象）。
// 答案与错误原样返回。

import { DECISION_MODEL_ID } from "./models.mjs"

const NOUL_CRITERIA = { true: "The stated condition is true.", false: "The stated condition is false." }

/** 改写请求体；不是 JSON 对象的原样返回。 */
export function systemOneBody(text) {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return text
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return text
  body.model = String(body.model ?? "").split("/").pop().trim() || DECISION_MODEL_ID
  for (const question of Object.values(body.questions ?? {})) {
    if (!question || typeof question !== "object") continue
    if (question.type === "choice" && Array.isArray(question.choices)) {
      question.criteria = Object.fromEntries(question.choices.map((value) => [value, value]))
      delete question.choices
    }
    if (question.type === "noul" && question.criteria == null) question.criteria = { ...NOUL_CRITERIA }
  }
  return JSON.stringify(body)
}

/** 用插件持有的 key 把决策请求发给端砚，回包原样给回去。 */
export function systemOneFetch(input, init = {}, apiKey) {
  const isRequest = typeof input === "object" && typeof input?.text === "function" && init.body === undefined
  const url = isRequest ? input.url : input
  const raw = isRequest ? input.text() : Promise.resolve(init.body ?? "")
  return raw.then((data) => {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data)
    const headers = new Headers(isRequest ? input.headers : init.headers)
    headers.delete("content-length")
    headers.set("authorization", `Bearer ${apiKey}`)
    headers.set("content-type", "application/json")
    return globalThis.fetch(url, {
      method: "POST",
      headers,
      body: systemOneBody(text),
      signal: init.signal ?? (isRequest ? input.signal : undefined),
    })
  })
}
