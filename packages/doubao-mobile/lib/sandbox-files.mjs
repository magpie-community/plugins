/**
 * 云端沙箱产物下载与文件列表拉取。
 *
 * 豆包工作任务在云端沙箱写出文件后，会在 SSE 流里下发 `block_type: 10020`（file_block），
 * 里面已经带了 `uri`（tos-cn-i-...）和带签名的 `url`（可直接 HTTPS GET 下载）。
 * 若 `url` 缺失或签名过期（401/403），再调 `/alice/message/get_file_url` 换取最新签名地址；
 * 桌面体验模式同步的文件列表则走 `/alice/office/file_sync/get_files`。
 */
import { ProviderError } from './errors.mjs'
import { fetchPublicBytes } from './net-guard.mjs'

export const GET_FILE_URL_PATH = '/alice/message/get_file_url'
export const FILE_SYNC_GET_FILES_PATH = '/alice/office/file_sync/get_files'
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024

/** 只放行 https URL；解析失败或别的协议一律丢弃 */
export function httpsUrl(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.href : ''
  } catch { return '' }
}

/**
 * 从 10020 `file_block` 提取产物元信息；既没有有效 https url 也没有 uri 时返回 undefined。
 */
export function extractFileBlock(block) {
  if (block?.block_type !== 10020) return undefined
  const file = block.content?.file_block
  if (!file || typeof file !== 'object') return undefined
  const url = httpsUrl(file.url)
  const uri = typeof file.uri === 'string' ? file.uri.trim() : ''
  if (!url && !uri) return undefined
  const name = String(file.name || file.path?.split('/').pop() || uri.split('/').pop() || 'artifact').trim()
  const size = Number(file.size)
  return {
    key: uri || url || String(block.block_id || name),
    name,
    type: String(file.type || ''),
    size: Number.isFinite(size) && size >= 0 ? size : undefined,
    uri,
    url,
    path: String(file.path || ''),
  }
}

/**
 * 调 `/alice/message/get_file_url` 把 TOS `uri` 换成最新的签名下载链接。
 *
 * @returns {Promise<Array<{uri: string, mainUrl: string, backUrl: string}>>}
 */
export async function getFileUrls(session, uris, type = 'file', signal) {
  const list = (Array.isArray(uris) ? uris : [uris])
    .map((u) => String(u || '').trim())
    .filter(Boolean)
  if (!list.length) {
    throw new ProviderError('缺少要解析的文件 uri。', 400, 'missing_file_uri')
  }
  const resp = await session.json(GET_FILE_URL_PATH, { uris: list, type: String(type || 'file') }, signal)
  if (resp?.code !== undefined && resp.code !== 0) {
    throw new ProviderError(resp?.message || resp?.msg || `获取文件下载链接失败（code=${resp.code}）`, 502, 'file_url_failed')
  }
  const items = resp?.data?.file_urls ?? resp?.file_urls ?? []
  return items.map((item) => ({
    uri: String(item?.uri || ''),
    mainUrl: httpsUrl(item?.main_url),
    backUrl: httpsUrl(item?.back_url),
  }))
}

async function fetchUrlBytes(url, maxBytes, signal, connect) {
  const safe = httpsUrl(url)
  if (!safe) throw new ProviderError('文件下载地址必须是合法的 HTTPS URL。', 400, 'invalid_file_url')
  let downloaded
  try {
    downloaded = await fetchPublicBytes(safe, { maxBytes, signal, ...(connect ?? {}) })
  } catch (error) {
    if (error?.code === 'blocked_address') {
      throw new ProviderError(error.message, 400, 'blocked_address')
    }
    if (error?.code === 'too_large') {
      throw new ProviderError(`沙箱产物超过大小上限（${maxBytes} 字节）。`, 413, 'file_too_large')
    }
    const err = new ProviderError(
      error?.code === 'download_failed' && error.httpStatus
        ? `下载沙箱产物失败（HTTP ${error.httpStatus}）。`
        : `下载沙箱产物失败：${error?.message || error}`,
      error?.code === 'download_failed' && [401, 403].includes(error.httpStatus)
        ? error.httpStatus
        : (error?.status === 504 ? 504 : 502),
      'file_download_failed',
    )
    if (error?.code === 'download_failed') err.httpStatus = error.httpStatus
    throw err
  }
  return {
    data: downloaded.data,
    contentType: downloaded.contentType || 'application/octet-stream',
    size: downloaded.data.length,
    url: safe,
  }
}

/**
 * 下载云端沙箱产物：优先直接用 10020 给的签名 `url`，缺失或遇 401/403 过期时再用 `uri`
 * 调 `/alice/message/get_file_url` 刷新地址后下载。
 */
export async function downloadSandboxFile(session, target = {}, signal, connect) {
  const rawUrl = typeof target === 'string' ? target : (target?.url ?? '')
  const uri = typeof target === 'object' ? String(target?.uri ?? '').trim() : ''
  const type = typeof target === 'object' ? String(target?.type || 'file') : 'file'
  const maxBytes = Number.isFinite(target?.maxBytes) && target.maxBytes > 0 ? target.maxBytes : MAX_DOWNLOAD_BYTES

  if (!rawUrl && !uri) {
    throw new ProviderError('缺少产物下载地址（url）或 uri。', 400, 'missing_file_target')
  }

  let safeUrl = ''
  if (rawUrl) {
    safeUrl = httpsUrl(rawUrl)
    if (!safeUrl) throw new ProviderError('文件下载地址必须是合法的 HTTPS URL。', 400, 'invalid_file_url')
    try {
      const downloaded = await fetchUrlBytes(safeUrl, maxBytes, signal, connect)
      return { ...downloaded, uri }
    } catch (error) {
      // 仅当给出了 uri 且直链返回 401/403（签名过期）时回退刷新；其它错误（大小超限/网络等）直接抛
      if (!uri || ![401, 403].includes(error?.httpStatus)) throw error
    }
  }

  const resolved = await getFileUrls(session, [uri], type, signal)
  const entry = resolved.find((item) => item.uri === uri) ?? resolved[0]
  const freshUrl = entry?.mainUrl || entry?.backUrl
  if (!freshUrl) {
    throw new ProviderError(`未能从服务端拿到 ${uri} 的可用下载链接。`, 502, 'file_url_empty')
  }
  try {
    const downloaded = await fetchUrlBytes(freshUrl, maxBytes, signal, connect)
    return { ...downloaded, uri }
  } catch (error) {
    if (entry?.backUrl && entry.backUrl !== freshUrl) {
      const fallback = await fetchUrlBytes(entry.backUrl, maxBytes, signal, connect)
      return { ...fallback, uri }
    }
    throw error
  }
}

/**
 * 查询 `/alice/office/file_sync/get_files`（经验/桌面同步文件列表）。
 */
export async function listSyncFiles(session, options = {}, signal) {
  const uid = Number(session?.uid) || session?.uid
  const body = {
    scope: options?.scope && typeof options.scope === 'object' ? options.scope : { scene_key: 'experience' },
    ...(uid !== undefined && uid !== '' ? { user_id: uid } : {}),
    ...(options?.localFileVersion !== undefined ? { local_file_version: options.localFileVersion } : {}),
  }
  const resp = await session.json(FILE_SYNC_GET_FILES_PATH, body, signal)
  if (resp?.code !== undefined && resp.code !== 0) {
    throw new ProviderError(resp?.message || resp?.msg || `拉取同步文件列表失败（code=${resp.code}）`, 502, 'file_sync_failed')
  }
  const data = resp?.data ?? {}
  return {
    files: Array.isArray(data.files) ? data.files : [],
    hasMore: Boolean(data.has_more),
    latestFileVersion: data.latest_file_version ?? 0,
    notModified: Boolean(data.not_modified),
  }
}
