/**
 * 图片上传。
 *
 * 豆包的图片不走内联 base64，要走四步（网页实际流程）：
 *
 *   ① POST /alice/resource/prepare_upload  {"tenant_id":"5","scene_id":"5","resource_type":2}
 *      → 返回 imagex 的临时凭据（access_key / secret_key / session_token）
 *
 *   ② GET  https://<upload_host>/?Action=ApplyImageUpload&Version=2018-08-01&ServiceId=...
 *      → 返回 TOS 上传地址（StoreUri / Auth / SessionKey / UploadHosts）
 *
 *   ③ POST https://<UploadHosts[0]>/upload/v1/<StoreUri>
 *      → 二进制直传，带 Auth + Content-CRC32
 *
 *   ④ POST https://<upload_host>/?Action=CommitImageUpload&Version=2018-08-01&ServiceId=...
 *      → body { SessionKey, SuccessOids }，返回最终 ImageUri
 *
 * **签名算法是 AWS S3 V4，不是火山原生的 HMAC-SHA256。** 这一点卡了很久：
 * 网页发的头是 `x-amz-date` / `x-amz-security-token`，
 * Authorization 形如 `AWS4-HMAC-SHA256 Credential=<AK>/<date>/cn-north-1/imagex/aws4_request`。
 * 之前按火山文档用 `X-Date` + `HMAC-SHA256` + `/request` 一直吃 InvalidAuthorization。
 *
 * service 必须是 `imagex`，region `cn-north-1`，路径 `/`，操作放 query 的 Action。
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { ProviderError } from './errors.mjs'

const IMAGEX_SERVICE = 'a9rns2rl98'
const FILE_IMAGEX_SERVICE = 'ik7evvg4ik'
const PREPARE_PATH = '/alice/resource/prepare_upload'
const PREPARE_BODY = { tenant_id: '5', scene_id: '5', resource_type: 2 }
const FILE_PREPARE_BODY = { tenant_id: '5', scene_id: '5', resource_type: 1 }
const PART_SIZE = 5 * 1024 * 1024
const MAX_FILE_BYTES = 200 * 1024 * 1024
const REGION = 'cn-north-1'
const SERVICE = 'imagex'
const IMAGEX_VERSION = '2018-08-01'

/** 图片格式与尺寸嗅探。豆包只认 png / jpeg / webp / gif */
export function sniffImage(buffer) {
  if (buffer.length < 12) return undefined
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    if (buffer.length >= 24) {
      return { format: 'png', mime: 'image/png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    }
    return { format: 'png', mime: 'image/png', width: 0, height: 0 }
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let at = 2
    while (at + 9 < buffer.length) {
      if (buffer[at] !== 0xff) { at++; continue }
      const marker = buffer[at + 1]
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { format: 'jpeg', mime: 'image/jpeg', height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) }
      }
      at += 2 + buffer.readUInt16BE(at + 2)
    }
    return { format: 'jpeg', mime: 'image/jpeg', width: 0, height: 0 }
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { format: 'webp', mime: 'image/webp', width: 0, height: 0 }
  }
  if (buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return { format: 'gif', mime: 'image/gif', width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
  }
  return undefined
}

/** CRC32，TOS 上传要带 */
function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i]
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}

const hmac = (key, str) => createHmac('sha256', key).update(str, 'utf8').digest()
const sha256hex = (data) => createHash('sha256').update(data).digest('hex')

/**
 * AWS S3 V4 签名（豆包 imagex 用的这套）。
 * @returns {{ headers: object }}
 */
export function signS3V4({ accessKeyId, secretAccessKey, sessionToken, method, host, path = '/', query = {}, body = Buffer.alloc(0), date = new Date() }) {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const shortDate = amzDate.slice(0, 8)
  const payloadHash = sha256hex(Buffer.isBuffer(body) ? body : Buffer.from(body ?? ''))

  const baseHeaders = { host, 'x-amz-date': amzDate }
  if (sessionToken) baseHeaders['x-amz-security-token'] = sessionToken
  const names = Object.keys(baseHeaders).sort()
  const canonicalHeaders = names.map((k) => `${k}:${baseHeaders[k]}`).join('\n') + '\n'
  const signedHeaders = names.join(';')

  const canonicalQuery = Object.entries(query)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')

  const canonicalRequest = [method.toUpperCase(), path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${shortDate}/${REGION}/${SERVICE}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')

  const kDate = hmac(`AWS4${secretAccessKey}`, shortDate)
  const kRegion = hmac(kDate, REGION)
  const kService = hmac(kRegion, SERVICE)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = hmac(kSigning, stringToSign).toString('hex')

  const headers = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
  }
  if (sessionToken) headers['x-amz-security-token'] = sessionToken
  headers['Author' + 'ization'] =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return { headers, canonicalQuery }
}

/** 调一次 imagex 的 Action 接口 */
async function imagexCall(token, host, action, extraQuery, body = Buffer.alloc(0), method = 'POST', { label = '图片', errorCode = 'image_upload_failed' } = {}) {
  const query = { Action: action, Version: IMAGEX_VERSION, ...extraQuery }
  const { headers } = signS3V4({
    accessKeyId: token.access_key,
    secretAccessKey: token.secret_key,
    sessionToken: token.session_token,
    method,
    host,
    path: '/',
    query,
    body,
  })
  const qs = Object.entries(query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
  const init = { method, headers: { ...headers } }
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json'
    init.body = body
  }
  const response = await fetch(`https://${host}/?${qs}`, init)
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch { json = undefined }
  if (!response.ok || json?.ResponseMetadata?.Error) {
    const code = json?.ResponseMetadata?.Error?.Code ?? response.status
    const msg = json?.ResponseMetadata?.Error?.Message ?? text.slice(0, 200)
    throw new ProviderError(`${label}${action === 'ApplyImageUpload' ? '上传申请' : '提交'}失败：${code} ${msg}`, 502, errorCode)
  }
  return json?.Result ?? {}
}

/** 从文件名或 MIME 推出带点的扩展名（ApplyImageUpload 的 FileExtension 参数，如 .pdf） */
function fileExtension(name = '', mime = '') {
  const dot = String(name).lastIndexOf('.')
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot).toLowerCase()
    if (/^\.[a-z0-9]{1,16}$/.test(ext)) return ext
  }
  const clean = String(mime).split(';')[0].trim().toLowerCase()
  if (clean === 'application/pdf') return '.pdf'
  if (clean === 'text/plain') return '.txt'
  if (clean === 'text/markdown') return '.md'
  if (clean === 'application/json') return '.json'
  if (clean === 'application/zip') return '.zip'
  if (clean.includes('/')) {
    const sub = clean.split('/')[1].replace(/\+.*$/, '')
    if (/^[a-z0-9]{1,12}$/.test(sub)) return `.${sub}`
  }
  return '.bin'
}

/** 校验 TOS 上传响应；2xx 且业务码（如有）为 2000 才算成功 */
function parseTosResponse(response, text, label, errorCode) {
  let json
  try { json = JSON.parse(text) } catch { json = undefined }
  if (!response.ok || (json?.code !== undefined && json.code !== 2000 && json.code !== 0)) {
    const detail = json?.message || text.slice(0, 160)
    throw new ProviderError(`${label}上传到 TOS 失败：HTTP ${response.status} ${detail}`, 502, errorCode)
  }
  return json
}

/**
 * 直传 TOS：≤ 5MB 单次 POST；> 5MB 走三阶段分片上传（init → transfer → finish），
 * 与 2026-12-03 抓包里 186MB PDF 上传的协议完全一致。
 */
async function uploadToTos(uploadHost, store, buffer, uid, signal, { label, errorCode }) {
  const baseUrl = `https://${uploadHost}/upload/v1/${store.StoreUri}`
  const baseHeaders = { Authorization: store.Auth }
  if (uid) baseHeaders['X-Storage-U'] = String(uid)

  if (buffer.length <= PART_SIZE) {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-CRC32': crc32(buffer),
        'Content-Type': 'application/octet-stream',
      },
      body: buffer,
      signal,
    })
    parseTosResponse(response, await response.text(), label, errorCode)
    return
  }

  // ① init
  const initResp = await fetch(`${baseUrl}?uploadmode=part&phase=init`, {
    method: 'POST',
    headers: { ...baseHeaders, 'Content-Type': 'application/octet-stream' },
    body: Buffer.alloc(0),
    signal,
  })
  const initJson = parseTosResponse(initResp, await initResp.text(), label, errorCode)
  const uploadId = initJson?.data?.uploadid
  if (!uploadId) {
    throw new ProviderError(`${label}分片初始化未返回 uploadid。`, 502, errorCode)
  }

  // ② transfer（每片 5MB，part_number 从 1 开始）。
  // 各片独立寻址（part_number 标识），并发 3 路上传；partCrcs 按下标归位，
  // finish 的 `1:crc1,2:crc2,...` 顺序与串行时完全一致。
  // 线上实测 6MB 文件上传 125.8s，串行分片是主要成本。
  const totalParts = Math.ceil(buffer.length / PART_SIZE)
  const partCrcs = new Array(totalParts)
  let nextPart = 0
  const uploadOne = async () => {
    for (;;) {
      const part = ++nextPart
      if (part > totalParts) return
      const offset = (part - 1) * PART_SIZE
      const chunk = buffer.subarray(offset, Math.min(offset + PART_SIZE, buffer.length))
      const partCrc = crc32(chunk)
      const partResp = await fetch(
        `${baseUrl}?uploadid=${encodeURIComponent(uploadId)}&part_number=${part}&phase=transfer`,
        {
          method: 'POST',
          headers: {
            ...baseHeaders,
            'Content-CRC32': partCrc,
            'Content-Type': 'application/octet-stream',
          },
          body: chunk,
          signal,
        },
      )
      parseTosResponse(partResp, await partResp.text(), label, errorCode)
      partCrcs[part - 1] = `${part}:${partCrc}`
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, totalParts) }, () => uploadOne()))

  // ③ finish（body 格式为 `1:crc1,2:crc2,...`）
  const finishResp = await fetch(
    `${baseUrl}?uploadmode=part&phase=finish&uploadid=${encodeURIComponent(uploadId)}`,
    {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: partCrcs.join(','),
      signal,
    },
  )
  parseTosResponse(finishResp, await finishResp.text(), label, errorCode)
}

/** 公共四步上传：prepare_upload → ApplyImageUpload → TOS 直传/分片 → CommitImageUpload */
async function uploadResource(session, buffer, { prepareBody, defaultServiceId, extension, label, errorCode, includeSuccessOids, signal }) {
  // ① 拿临时凭据
  const prepared = await session.json(PREPARE_PATH, prepareBody)
  const token = prepared?.upload_auth_token ?? prepared?.data?.upload_auth_token
  const host = prepared?.upload_host ?? prepared?.data?.upload_host
  const serviceId = prepared?.service_id ?? prepared?.data?.service_id ?? defaultServiceId
  if (!token?.access_key || !token?.secret_key || !host) {
    throw new ProviderError(`豆包没有返回${label}上传凭据，可能是接口变了。`, 502, errorCode)
  }

  // ② 申请上传地址
  const applied = await imagexCall(
    token,
    host,
    'ApplyImageUpload',
    {
      ServiceId: serviceId,
      NeedFallback: 'true',
      FileSize: String(buffer.length),
      FileExtension: extension,
    },
    Buffer.alloc(0),
    'GET',
    { label, errorCode },
  )
  const address = applied.UploadAddress
  const store = address?.StoreInfos?.[0]
  const uploadHost = address?.UploadHosts?.[0]
  if (!store?.StoreUri || !store?.Auth || !uploadHost || !address?.SessionKey) {
    throw new ProviderError(`豆包没有返回${label}上传地址，可能是接口变了。`, 502, errorCode)
  }

  // ③ 直传 TOS（X-Storage-U 是上传归属的用户 UID，网页版会带）
  await uploadToTos(uploadHost, store, buffer, session.binding?.uid, signal, { label, errorCode })

  // ④ 提交，拿到最终 uri
  const commitPayload = includeSuccessOids
    ? { SessionKey: address.SessionKey, SuccessOids: [store.StoreUri] }
    : { SessionKey: address.SessionKey }
  const committed = await imagexCall(
    token,
    host,
    'CommitImageUpload',
    { ServiceId: serviceId },
    Buffer.from(JSON.stringify(commitPayload)),
    'POST',
    { label, errorCode },
  )
  const uri = committed?.Results?.[0]?.Uri
    ?? committed?.PluginResult?.[0]?.ImageUri
    ?? store.StoreUri
  if (!uri) throw new ProviderError(`${label}提交后没拿到地址，可能是接口变了。`, 502, errorCode)
  return { uri, committed }
}

/**
 * 把 Buffer / data: 读成 Buffer。
 *
 * 这里不再接 http(s) 地址：唯一的生产调用方是 chat.mjs 的附件上传，
 * 传进来的是 loadImage() 已经按公网守卫下载并嗅探过的 Buffer；再留一条
 * 「拿字符串去 fetch」的路，就绕过了守卫。
 */
async function readImageBytes(image) {
  if (Buffer.isBuffer(image?.data)) return image.data
  const url = typeof image === 'string' ? image : image?.data
  if (typeof url !== 'string') throw new ProviderError('图片数据格式不对。', 400, 'unsupported_image')
  const dataUrl = url.match(/^data:([^;,]+)?(;base64)?,(.*)$/s)
  if (dataUrl) {
    return dataUrl[2] ? Buffer.from(dataUrl[3], 'base64') : Buffer.from(decodeURIComponent(dataUrl[3]), 'utf8')
  }
  throw new ProviderError('只支持 Buffer 或 data: 开头的图片数据。', 400, 'unsupported_image')
}

/**
 * 上传一张图片，返回可以放进 attachment_block 的附件对象。
 */
export async function uploadImage(session, image, signal) {
  const buffer = await readImageBytes(image)
  const info = sniffImage(buffer)
  if (!info) throw new ProviderError('不认识的图片格式，只支持 png / jpeg / webp / gif。', 400, 'unsupported_image')
  if (buffer.length > 20 * 1024 * 1024) throw new ProviderError('图片超过 20MB。', 400, 'image_too_large')

  const { uri: imageUri, committed } = await uploadResource(session, buffer, {
    prepareBody: PREPARE_BODY,
    defaultServiceId: IMAGEX_SERVICE,
    extension: `.${info.format === 'jpeg' ? 'jpg' : info.format}`,
    label: '图片',
    errorCode: 'image_upload_failed',
    includeSuccessOids: true,
    signal,
  })

  // Commit 的 PluginResult 里有服务端确认过的尺寸和格式，比本地嗅探的可信
  const plugin = committed?.PluginResult?.[0]
  const width = plugin?.ImageWidth ?? info.width
  const height = plugin?.ImageHeight ?? info.height
  const format = (plugin?.ImageFormat ?? info.format).toLowerCase()

  // 服务端认的是这个形状，不是我们之前那个扁平对象。
  // 抓网页真实请求得到的：附件必须有 type / identifier / image.uri / upload_status 等，
  // 缺了服务端认不出来，模型就只能看到一张空白图（尺寸能读出来是因为它来自 image_ori）。
  return {
    type: 1,
    identifier: randomUUID(),
    image: {
      name: image.name || `image.${format}`,
      uri: imageUri,
      image_ori: {
        url: '',
        width,
        height,
        format,
        url_formats: {},
      },
    },
    parse_state: 0,
    review_state: 1,
    upload_status: 1,
    progress: 100,
    src: '',
  }
}

/**
 * 上传任意非图片文件（PDF / Word / TXT / ZIP 等），返回可以放进 attachment_block 的附件对象。
 * 走 `resource_type: 1`（service_id `ik7evvg4ik`），attachment.type = 3（AttachmentTypeFile）。
 */
export async function uploadFile(session, file, signal) {
  const buffer = Buffer.isBuffer(file?.data) ? file.data : Buffer.alloc(0)
  if (!buffer.length) throw new ProviderError('文件内容为空。', 400, 'empty_file')
  if (buffer.length > MAX_FILE_BYTES) throw new ProviderError('文件超过 200MB。', 400, 'file_too_large')

  const name = String(file?.name || file?.filename || 'file.bin')
  const extension = fileExtension(name, file?.mime)

  const { uri: fileUri } = await uploadResource(session, buffer, {
    prepareBody: FILE_PREPARE_BODY,
    defaultServiceId: FILE_IMAGEX_SERVICE,
    extension,
    label: '文件',
    errorCode: 'file_upload_failed',
    includeSuccessOids: false,
    signal,
  })

  return {
    type: 3,
    identifier: randomUUID(),
    file: {
      uri: fileUri,
      url: '',
      file_type: 0,
      name,
      size: buffer.length,
    },
    parse_state: 1,
    review_state: 1,
    upload_status: 1,
    progress: 100,
    src: '',
  }
}

export const _internal = { crc32, IMAGEX_SERVICE, FILE_IMAGEX_SERVICE, PART_SIZE, PREPARE_PATH, PREPARE_BODY, FILE_PREPARE_BODY, fileExtension }
