// Everything `cloudflared` cannot do from the command line — listing zones,
// reading or deleting a DNS record, editing a remotely managed tunnel — needs a
// Cloudflare API token. It stays optional: without one the plugin still runs
// quick tunnels, named tunnels, CNAME creation and private routes.
import { fetchJson, HttpError, redact } from "./util.mjs"

// Tests point this at a closed port so nothing leaves the machine.
const API = process.env.CLOUDFLARE_API_BASE || "https://api.cloudflare.com/client/v4"

function tokenOf(store) {
  const token = store.apiToken()
  if (!token) throw new HttpError(400, "no Cloudflare API token is saved. Add one in Settings to manage DNS records and remote tunnel configuration.")
  return token
}

async function call(store, path, { method = "GET", body, query } = {}) {
  const token = tokenOf(store)
  let url = `${API}${path}`
  if (query) {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") q.set(k, String(v))
    if ([...q].length) url += `?${q}`
  }
  const res = await fetchJson(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body,
    timeout: 20000
  })
  const data = res.data
  if (!res.ok || (data && data.success === false)) {
    const err = Array.isArray(data?.errors) ? data.errors.map((e) => e.message).filter(Boolean).join("; ") : ""
    throw new HttpError(res.status === 401 || res.status === 403 ? 401 : 502, err || `Cloudflare API answered ${res.status}`)
  }
  return data
}

export function createCloudflareApi(store) {
  let cache = { at: 0, value: null }

  async function verify() {
    const data = await call(store, "/user/tokens/verify")
    return { ok: data?.result?.status === "active", status: data?.result?.status || "" }
  }

  async function accounts() {
    const data = await call(store, "/accounts", { query: { per_page: 50 } })
    return (data?.result || []).map((a) => ({ id: a.id, name: a.name }))
  }

  async function zones() {
    const now = Date.now()
    if (cache.value && now - cache.at < 60000) return cache.value
    const data = await call(store, "/zones", { query: { per_page: 200 } })
    const rows = (data?.result || []).map((z) => ({
      id: z.id,
      name: z.name,
      status: z.status,
      accountId: z.account?.id || "",
      accountName: z.account?.name || ""
    }))
    cache = { at: now, value: rows }
    return rows
  }

  function clearCache() {
    cache = { at: 0, value: null }
  }

  async function zoneFor(hostname) {
    const all = await zones()
    const name = String(hostname).toLowerCase()
    let best = null
    for (const z of all) {
      if (name === z.name || name.endsWith(`.${z.name}`)) {
        if (!best || z.name.length > best.name.length) best = z
      }
    }
    return best
  }

  async function dnsRecords(zoneId, { name = "", type = "" } = {}) {
    const data = await call(store, `/zones/${zoneId}/dns_records`, { query: { per_page: 100, name, type } })
    return (data?.result || []).map((r) => ({
      id: r.id,
      zoneId: r.zone_id,
      type: r.type,
      name: r.name,
      content: r.content,
      proxied: r.proxied === true,
      ttl: r.ttl,
      comment: r.comment || "",
      modifiedOn: r.modified_on || ""
    }))
  }

  async function createCname(hostname, tunnelId, { proxied = true, overwrite = false } = {}) {
    const zone = await zoneFor(hostname)
    if (!zone) throw new HttpError(400, `no zone in this account contains ${hostname}`)
    const existing = await dnsRecords(zone.id, { name: hostname })
    const content = `${tunnelId}.cfargotunnel.com`
    if (existing.length && !overwrite) {
      throw new HttpError(409, `${hostname} already has a DNS record (${existing[0].type} → ${existing[0].content}). Overwrite it, or pick another name.`, {
        existing
      })
    }
    if (existing.length) {
      const rec = existing[0]
      const data = await call(store, `/zones/${zone.id}/dns_records/${rec.id}`, {
        method: "PATCH",
        body: { type: "CNAME", name: hostname, content, proxied, ttl: 1 }
      })
      return { record: data?.result, updated: true, zone }
    }
    const data = await call(store, `/zones/${zone.id}/dns_records`, {
      method: "POST",
      body: { type: "CNAME", name: hostname, content, proxied, ttl: 1 }
    })
    return { record: data?.result, updated: false, zone }
  }

  async function deleteRecord(zoneId, recordId) {
    const data = await call(store, `/zones/${zoneId}/dns_records/${recordId}`, { method: "DELETE" })
    return data?.result || null
  }

  async function updateRecord(zoneId, recordId, patch) {
    const data = await call(store, `/zones/${zoneId}/dns_records/${recordId}`, { method: "PATCH", body: patch })
    return data?.result || null
  }

  async function tunnelConfig(accountId, tunnelId) {
    const data = await call(store, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`)
    return data?.result?.config || null
  }

  async function putTunnelConfig(accountId, tunnelId, config) {
    const data = await call(store, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
      method: "PUT",
      body: { config }
    })
    return data?.result?.config || null
  }

  return {
    verify,
    accounts,
    zones,
    clearCache,
    zoneFor,
    dnsRecords,
    createCname,
    deleteRecord,
    updateRecord,
    tunnelConfig,
    putTunnelConfig,
    masked: () => redact(store.apiToken())
  }
}
