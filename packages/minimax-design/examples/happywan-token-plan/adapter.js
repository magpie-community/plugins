export const apiVersion = 1

export function buildSubmit(request) {
  const { prompt, params, images = [], videos = [], audios = [] } = request
  if (request.type !== 'video' || request.model !== 'happywan') throw new Error('仅适用于百炼 HappyWan。')
  if (!prompt?.trim() || prompt.length > 25000) throw new Error('请填写不超过 25000 字的提示词。')
  if (images.length > 16 || videos.length > 10 || audios.length > 10) throw new Error('最多 16 张图片、10 段视频和 10 段音频。')
  const task = params.reference_task_type ?? 'reference'
  if (!['reference', 'edit', 'extend'].includes(task)) throw new Error('请选择参考、编辑或延长。')
  const ratio = params.aspect_ratio === '自动' ? undefined : params.aspect_ratio
  const duration = params.duration === '自动' ? undefined : params.duration
  if (task !== 'reference') {
    if (videos.length !== 1 || images.length || audios.length) throw new Error('临时入口的编辑或延长模式只接受一段视频。')
    if (ratio) throw new Error('编辑或延长时请将比例设为自动。')
    if (task === 'edit' && duration !== undefined) throw new Error('编辑时请将时长设为自动。')
  }
  if (duration !== undefined && !/^(?:[2-9]|[1-3][0-9]|4[0-5])$/.test(String(duration))) throw new Error('时长为 2 至 45 秒或自动。')
  if (ratio && !['21:9','16:9','4:3','1:1','3:4','9:16'].includes(ratio)) throw new Error('不支持此比例。')
  const media = []
  for (const image of images) {
    if (image.size > 30 * 1024 * 1024) throw new Error('参考图单张最大 30 MB。')
    media.push({ type: 'reference_image', url: image.size > 20 * 1024 * 1024 ? image.url : image.dataUrl })
  }
  for (const video of videos) {
    if (!['video/mp4','video/quicktime','video/mov'].includes(video.mime) || video.size > 100 * 1024 * 1024) throw new Error('参考视频请用 MP4 或 MOV，单段最大 100 MiB。')
    media.push({ type: 'reference_video', url: video.url })
  }
  for (const audio of audios) {
    if (!['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave'].includes(audio.mime) || audio.size > 15 * 1024 * 1024) throw new Error('参考音频请用 WAV 或 MP3，单段最大 15 MB。')
    media.push({ type: 'reference_audio', url: audio.dataUrl })
  }
  const parameters = { reference_task_type: media.length ? task : 'auto', ratio: ratio || 'adaptive',
    duration: duration === undefined ? -1 : Number(duration), audio: params.generate_audio ?? true, watermark: params.watermark ?? false }
  if (params.resolution && params.resolution !== '自动') parameters.resolution = params.resolution
  if (params.output_format && params.output_format !== '自动') parameters.output_format = params.output_format
  return { method: 'POST', path: '/api/v1/services/aigc/video-generation/video-synthesis', headers: { 'X-DashScope-Async': 'enable' },
    body: { model: 'happywan', input: { prompt, ...(media.length ? { media } : {}) }, parameters } }
}

function failure(body) {
  const code = body?.output?.code ?? body?.code ?? body?.output?.task_status
  return '百炼 HappyWan 请求失败' + (/^[a-zA-Z0-9_.-]{1,80}$/.test(code || '') ? ' (' + code + ')' : '') + '。请检查素材格式、时长和额度。'
}
export function parseSubmit({ body }) {
  const id = body?.output?.task_id
  if (body?.code || ['FAILED','CANCELED'].includes(body?.output?.task_status)) return { error: failure(body) }
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) return { error: '未取得百炼任务 ID，请先查原任务，勿重复提交。' }
  return { taskId: id }
}
export function buildPoll(task) {
  return { method: 'GET', path: '/api/v1/tasks/' + encodeURIComponent(task.id) }
}
export function parsePoll({ body }) {
  const output = body?.output
  if (['PENDING','RUNNING'].includes(output?.task_status)) return { status: 'running' }
  if (output?.task_status === 'SUCCEEDED' && typeof output.video_url === 'string' && output.video_url.startsWith('https://')) {
    return { status: 'done', outputs: [{ url: output.video_url }] }
  }
  return { status: 'failed', message: failure(body) }
}
export function parseError({ status, body }) {
  return { kind: status === 401 || status === 403 ? 'unauthorized' : 'rejected', message: failure(body) }
}
