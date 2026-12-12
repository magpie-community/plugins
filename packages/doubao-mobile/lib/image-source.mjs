/**
 * 把 OpenAI 的 image_url / file 取成字节。
 *
 * 支持三种：
 *  - data:<mime>;base64,...  内联 base64（最常见）
 *  - 纯 base64（OpenAI file.file_data 可能不带 data: 前缀，配合 filename 使用）
 *  - http(s): 公网地址          远程资源，经 net-guard 校验后下载
 *
 * 不接受本地路径和 file://：那些字符串来自请求方，放行就等于让请求读本机文件
 * 再上传到豆包账号。
 */
import { ProviderError } from './errors.mjs'
import { sniffImage } from './image.mjs'
import { fetchPublicBytes } from './net-guard.mjs'
import { basename } from 'node:path'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_FILE_BYTES = 200 * 1024 * 1024

const EXT_BY_MIME = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}

function defaultNameForMime(mime, fallback = 'file.bin') {
  const clean = String(mime || '').split(';')[0].trim().toLowerCase()
  if (!clean) return fallback
  if (EXT_BY_MIME[clean]) return `file.${EXT_BY_MIME[clean]}`
  const sub = clean.split('/')[1]
  if (sub && /^[a-z0-9.+-]+$/.test(sub)) return `file.${sub.replace(/\+.*$/, '')}`
  return fallback
}

/** 守卫拒绝 → 附件层的错误：被挡的地址是 400，其余照原来的下载失败口径 */
function guardErrorFor(error, { requireImageDataMime, tooLargeMessage, kindLabel }) {
  if (error?.code === 'blocked_address') {
    return new ProviderError(error.message, 400, 'blocked_address')
  }
  if (error?.code === 'too_large') {
    return new ProviderError(tooLargeMessage, 400, requireImageDataMime ? 'image_too_large' : 'file_too_large')
  }
  // 地址本身的毛病（file://、ftp://、带用户名密码）是附件来源不支持，不是下载失败
  if (error?.code === 'invalid_url') {
    return new ProviderError(
      `${kindLabel}只接受 data: URL、带 filename 的 base64，或公网 http(s) 地址（不支持带用户名密码的地址）。`,
      400,
      'local_path_not_supported',
    )
  }
  const prefix = error?.code === 'download_failed' && error?.httpStatus
    ? `下载${kindLabel}失败（HTTP ${error.httpStatus}）。`
    : ''
  return new ProviderError(
    `${prefix}${error?.message || '下载失败。'}`,
    error?.status === 504 ? 504 : 502,
    requireImageDataMime ? 'image_download_failed' : 'file_download_failed',
  )
}

async function readBytesFromSource(source, signal, { maxBytes, tooLargeMessage, kindLabel, requireImageDataMime, defaultName, explicitName, connect }) {
  const text = String(source || '')
  if (!text) {
    throw new ProviderError(`${kindLabel}地址为空。`, 400, requireImageDataMime ? 'invalid_image' : 'invalid_file')
  }

  // data URL
  const dataMatch = text.match(/^data:([^;,]+)?(;base64)?,(.*)$/s)
  if (dataMatch) {
    const mime = dataMatch[1] || (requireImageDataMime ? 'image/png' : 'application/octet-stream')
    if (requireImageDataMime && !/^image\//.test(mime)) {
      throw new ProviderError(`不支持的内容类型 ${mime}。`, 400, 'unsupported_image')
    }
    const data = dataMatch[2]
      ? Buffer.from(dataMatch[3], 'base64')
      : Buffer.from(decodeURIComponent(dataMatch[3]), 'utf8')
    if (data.length > maxBytes) throw new ProviderError(tooLargeMessage, 400, requireImageDataMime ? 'image_too_large' : 'file_too_large')
    const name = explicitName || (requireImageDataMime ? `image.${mime.split('/')[1] || 'png'}` : defaultNameForMime(mime, defaultName))
    return { data, name, mime }
  }

  // 远程：只走公网 http(s)，守卫拦下的地址一律 400
  if (/^https?:\/\//i.test(text)) {
    let downloaded
    try {
      downloaded = await fetchPublicBytes(text, { maxBytes, signal, ...(connect ?? {}) })
    } catch (error) {
      throw guardErrorFor(error, { requireImageDataMime, tooLargeMessage, kindLabel })
    }
    const { data, contentType } = downloaded
    const mime = contentType.split(';')[0]?.trim() || ''
    // 图片必须真的是图片：服务端按内容类型放行的话，一个 HTML 错误页也能被当成图片传上去
    if (requireImageDataMime && !sniffImage(data)) {
      throw new ProviderError('下载到的内容不是 png / jpeg / webp / gif 图片。', 400, 'unsupported_image')
    }
    const urlName = basename(new URL(downloaded.finalUrl).pathname)
    const name = explicitName || (urlName && urlName !== '/' ? urlName : '') || (requireImageDataMime ? defaultName : defaultNameForMime(mime, defaultName))
    return { data, name, mime }
  }

  // OpenAI Chat Completions `file.file_data` 可能是裸 base64 字符串（不带 data: 前缀）
  if (!requireImageDataMime && explicitName && !text.startsWith('file://') && !/[\\/:]/.test(text) && /^[A-Za-z0-9+/=\r\n]+$/.test(text) && text.length >= 4) {
    const data = Buffer.from(text, 'base64')
    if (data.length > maxBytes) throw new ProviderError(tooLargeMessage, 400, 'file_too_large')
    return { data, name: explicitName, mime: '' }
  }

  // 走到这里的都是本地路径 / file:// / 别的协议：一律拒绝
  throw new ProviderError(
    `${kindLabel}只接受 data: URL、带 filename 的 base64，或公网 http(s) 地址；不支持本地路径和 file://。`,
    400,
    'local_path_not_supported',
  )
}

export async function loadImage(url, signal, connect) {
  const { data, name } = await readBytesFromSource(url, signal, {
    maxBytes: MAX_IMAGE_BYTES,
    tooLargeMessage: '图片超过 20MB。',
    kindLabel: '图片',
    requireImageDataMime: true,
    defaultName: 'image.png',
    connect,
  })
  return { data, name }
}

/**
 * 读取任意文件（PDF / Word / TXT / ZIP 等），支持 data: URL、裸 base64 和公网 http(s) 地址。
 */
export async function loadFile(input, signal, connect) {
  if (input && typeof input === 'object' && Buffer.isBuffer(input.data)) {
    if (input.data.length > MAX_FILE_BYTES) throw new ProviderError('文件超过 200MB。', 400, 'file_too_large')
    if (input.data.length === 0) throw new ProviderError('文件内容为空。', 400, 'empty_file')
    return { data: input.data, name: input.name || input.filename || 'file.bin', mime: input.mime || '' }
  }
  const source = typeof input === 'string' ? input : (input?.file_data ?? input?.url ?? input?.data ?? '')
  const explicitName = typeof input === 'object' ? (input?.filename || input?.name || '') : ''
  const loaded = await readBytesFromSource(source, signal, {
    maxBytes: MAX_FILE_BYTES,
    tooLargeMessage: '文件超过 200MB。',
    kindLabel: '文件',
    requireImageDataMime: false,
    defaultName: 'file.bin',
    explicitName,
    connect,
  })
  if (loaded.data.length === 0) throw new ProviderError('文件内容为空。', 400, 'empty_file')
  return loaded
}
