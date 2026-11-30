// Video through the plan's Model Studio endpoint: magpie hands the three
// OpenAI video paths to the plugin, which starts a task, polls it and streams
// the finished file.
const SYNTH = "https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/video-generation/video-synthesis"
const TASKS = "https://token-plan.maas.qwencloudapi.com/api/v1/tasks"

const MODELS = {
  "wan3.0-video": { name: "Wan3.0-Video" },
  "happyhorse-1.1-r2v": { name: "HappyHorse-1.1-R2V", image: true },
  "happyhorse-1.1-t2v": { name: "HappyHorse-1.1-T2V" },
  "happyhorse-1.1-i2v": { name: "HappyHorse-1.1-I2V", image: true },
}

export const videoModels = () =>
  Object.fromEntries(
    Object.entries(MODELS).map(([id, spec]) => [
      id,
      {
        id,
        name: spec.name,
        attachment: true,
        tool_call: false,
        reasoning: false,
        limit: { context: 0, output: 0 },
        cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        modalities: { input: ["text", "image"], output: ["video"] },
        variants: {},
      },
    ]),
  )

export function videoPath(input) {
  let path
  try { path = new URL(String(input), "https://local").pathname } catch { return null }
  if (/\/v1\/videos\/?$/.test(path)) return { kind: "create" }
  const found = /\/v1\/videos\/([^/]+)(?:\/(content))?\/?$/.exec(path)
  if (!found) return null
  let id
  try { id = decodeURIComponent(found[1]) } catch { id = found[1] }
  return { kind: found[2] === "content" ? "content" : "get", id }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const err = (status, message) => json({ error: { message, type: status === 429 ? "rate_limit_error" : status < 500 ? "invalid_request_error" : "upstream_error" } }, status)

const NOW = () => Math.floor(Date.now() / 1000)
const splitId = (id) => {
  const i = String(id).indexOf("::")
  return i < 0 ? { model: "wan3.0-video", task: String(id) } : { model: String(id).slice(0, i), task: String(id).slice(i + 2) }
}

function statusOf(body) {
  const out = body?.output ?? body ?? {}
  const s = String(out.task_status ?? out.status ?? "").toUpperCase()
  if (["SUCCEEDED", "SUCCESS", "COMPLETED", "DONE"].includes(s)) return { status: "completed", progress: 100 }
  if (["FAILED", "CANCELED", "CANCELLED", "UNKNOWN"].includes(s)) return { status: "failed", progress: 0 }
  if (["RUNNING", "PROCESSING", "IN_PROGRESS"].includes(s)) return { status: "in_progress", progress: 50 }
  return { status: "queued", progress: 0 }
}

async function create(input, init, key, fetchImpl) {
  let req = {}
  try { req = JSON.parse(typeof init.body === "string" ? init.body : await new Response(init.body).text()) } catch { /* refused below */ }
  const prompt = String(req.prompt ?? "").trim()
  if (!prompt) return err(400, "a video request needs a prompt")
  const model = String(req.model ?? "").split("/").pop() || "wan3.0-video"
  // an image-driven model takes the picture magpie was given (a URL, or the
  // reference's own url field)
  const ref = req.image_url ?? req.input_reference ?? req.image
  const img = typeof ref === "string" ? ref : typeof ref?.url === "string" ? ref.url : ""
  const payload = { prompt, ...(img && MODELS[model]?.image ? { img_url: img } : {}) }
  const seconds = Number(req.seconds)
  const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
  const body = JSON.stringify({ model, input: payload, ...(duration ? { parameters: { duration } } : {}) })
  const res = await fetchImpl(SYNTH, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-dashscope-async": "enable" },
    body,
  })
  const out = await res.json().catch(() => null)
  const task = out?.output?.task_id
  if (!task) return err(res.ok === false ? res.status : 502, out?.message ?? "the video endpoint gave no task")
  return json({ id: `${model}::${task}`, object: "video", created_at: NOW(), status: "queued", progress: 0, model, seconds: req.seconds ? String(req.seconds) : "5" })
}

async function read(id, key, fetchImpl) {
  const { model, task } = splitId(id)
  const res = await fetchImpl(`${TASKS}/${encodeURIComponent(task)}`, { headers: { authorization: `Bearer ${key}` } })
  const body = await res.json().catch(() => null)
  if (res.ok === false) return err(res.status, body?.message ?? "the video task could not be read")
  const state = statusOf(body)
  const out = { id, object: "video", created_at: NOW(), status: state.status, progress: state.progress, model }
  const url = body?.output?.video_url
  if (url) out.url = url
  if (state.status === "failed") {
    const o = body?.output ?? body ?? {}
    out.error = { code: String(o.code ?? "failed"), message: String(o.message ?? "video generation failed") }
  }
  return json(out)
}

async function content(id, key, fetchImpl) {
  const { task } = splitId(id)
  const res = await fetchImpl(`${TASKS}/${encodeURIComponent(task)}`, { headers: { authorization: `Bearer ${key}` } })
  if (res.ok === false) return err(res.status, `the video task could not be read (HTTP ${res.status})`)
  const body = await res.json().catch(() => null)
  const url = body?.output?.video_url
  if (!url) return err(409, "the video is not ready yet")
  const file = await fetchImpl(url)
  if (file.ok === false) return err(502, `the video file could not be read (HTTP ${file.status})`)
  return new Response(await file.arrayBuffer(), {
    status: 200,
    headers: { "content-type": file.headers?.get?.("content-type") ?? "video/mp4" },
  })
}

export async function handleVideoFetch(input, init = {}, { key, fetchImpl = fetch } = {}) {
  const route = videoPath(input)
  if (!route) return null
  const method = String(init.method ?? "GET").toUpperCase()
  try {
    if (route.kind === "create") return method === "POST" ? await create(input, init, key, fetchImpl) : err(405, "use POST to start a video")
    if (method !== "GET") return err(405, "use GET to read a video")
    return route.kind === "content" ? await content(route.id, key, fetchImpl) : await read(route.id, key, fetchImpl)
  } catch (e) {
    return err(502, String(e?.message ?? e))
  }
}