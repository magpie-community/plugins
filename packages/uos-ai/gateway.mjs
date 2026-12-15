// gateway.js — read magpie's catalogue from the gateway the bridge names.
//
// magpie serves a local gateway (127.0.0.1:3425 by default) and writes its
// OpenAI base into the bridge file. GET /api/hello answers {"name":"magpie"}
// when it is magpie, and GET /v1/models lists what the user has turned on.
// Both read from magpie's own docs (docs/integrating.md), and neither writes
// magpie's files.

/**
 * The gateway's root, from either address a caller may hold: the root itself
 * ("http://127.0.0.1:3425") or the OpenAI base magpie writes into an agent's
 * config ("…:3425/v1", what the bridge file carries).
 * Without this, a bridge's address would ask for /v1/api/hello and /v1/v1/models.
 */
export function apiRoot(baseURL) {
  return String(baseURL ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "")
}

/** Whether something at this address says it is magpie. */
export async function hello(baseURL, opts = {}) {
  const signal = opts.signal ?? AbortSignal.timeout(4000)
  const res = await fetch(`${apiRoot(baseURL)}/api/hello`, { signal })
  if (!res.ok) throw new Error(`magpie's gateway answered ${res.status} at ${apiRoot(baseURL)}`)
  const body = await res.json().catch(() => ({}))
  if (body?.name !== "magpie") throw new Error(`nothing that says it is magpie answered at ${baseURL}`)
  return { version: String(body.version ?? "") }
}

/** The models the user has turned on in magpie, from GET /v1/models. */
export async function fetchCatalog(baseURL, opts = {}) {
  const signal = opts.signal ?? AbortSignal.timeout(15000)
  const res = await fetch(`${apiRoot(baseURL)}/v1/models`, {
    signal,
    headers: { authorization: `Bearer ${opts.apiKey ?? "magpie-uos-ai"}`, "user-agent": "uos-ai/0.4.0" },
  })
  if (!res.ok) throw new Error(`GET /v1/models answered ${res.status}`)
  const body = await res.json().catch(() => ({}))
  const data = Array.isArray(body?.data) ? body.data : []
  // magpie lists a routing group as `auto/<model>` beside the plain
  // `<provider>/<model>` entries the group was made from (docs: "the groups
  // magpie finds (a model two providers serve, auto/<model>)"). UOS AI draws
  // one row per model with its name, so both would show as two identical
  // entries that route differently. Keep the plain one; a group with no
  // plain twin stays, since it is the only way to reach that model.
  const plain = new Set(data.map((m) => String(m?.id ?? "")))
  return data.filter((m) => {
    const id = String(m?.id ?? "")
    if (!id) return false
    const slash = id.indexOf("/")
    if (slash < 0) return true
    if (id.slice(0, slash) !== "auto") return true
    const rest = id.slice(slash + 1)
    // keep the group when no provider lists the same model on its own
    for (const other of plain) {
      if (other === id) continue
      const s = other.indexOf("/")
      if (s > 0 && other.slice(0, s) !== "auto" && other.slice(s + 1) === rest) return false
    }
    return true
  })
}
