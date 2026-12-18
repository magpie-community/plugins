// Only fixed commands are displayed. This page never accepts credentials.
(() => {
  const $ = id => document.getElementById(id)
  const bridge = window.magpie
  const grokPackage = '@magpie-community/opencode-grok-auth'
  const choices = [
    { id: 'zeus-api', title: 'Zeus-API 宙斯',
      detail: '在「供应商 → Zeus-API 宙斯」点「登录」，输入宙斯密钥，再点「获取模型」。每把密钥登录一次。' },
    { id: 'codex', title: 'ChatGPT',
      detail: '支持 Plus、Pro 和 Business。使用自己的 OpenAI 账号在浏览器中登录。' },
    { id: 'claude', title: 'Claude',
      detail: '支持 Pro、Max 和 Team。请先安装并保留 Claude Code，官方订阅通过它发起请求。' },
    { id: 'gemini', title: 'Gemini',
      detail: '需要 Code Assist Standard 或 Enterprise 账号及自己的 Google Cloud 项目。普通 Gemini 会员不包含此入口。' },
    { id: 'copilot', title: 'Copilot',
      detail: '使用 GitHub Copilot 订阅。请按 Magpie 提示，在 GitHub 授权页输入设备码。' },
    { id: 'grok', title: 'Grok',
      detail: 'SuperGrok 和 X Premium+ 需要 Grok Build CLI 和独立的 Grok 插件。查看详情后，请自行确认安装。' },
    { id: 'deepseek', title: 'DeepSeek',
      detail: '准备 DeepSeek 开放平台的 API Key。在「供应商 → ＋ 添加供应商」选择 DeepSeek 厂商预设。' },
  ]
  let selected = choices[0]
  let lastOfficial = choices[1]
  let viewId = 0

  function button(label, action) {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.addEventListener('click', action)
    return el
  }

  async function copy(code, isPackage) {
    const view = viewId
    try {
      await navigator.clipboard.writeText(code.textContent)
      if (view === viewId) $('notice').textContent = isPackage
        ? '包名已复制，可粘贴到「插件 → 发现」底部安装框。'
        : '命令已复制，请在本机终端粘贴并执行。'
    } catch {
      if (view !== viewId) return
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      $('notice').textContent = '请按 Ctrl+C 或 ⌘C 复制选中文字，也可长按复制。'
    }
  }

  function command(label, value, isPackage = false) {
    const hint = document.createElement('p')
    hint.textContent = label
    const row = document.createElement('div')
    row.className = 'command'
    const code = document.createElement('code')
    code.textContent = value
    const copyButton = button(isPackage ? '复制包名' : '复制命令', () => copy(code, isPackage))
    copyButton.setAttribute('aria-label', '复制 ' + value)
    row.append(code, copyButton)
    $('steps').append(hint, row)
  }

  function showGrok() {
    if (typeof bridge?.openPlugin === 'function') {
      const view = viewId
      const open = button('查看 Grok 插件详情', async () => {
        open.disabled = true
        try {
          await bridge.ready
          if (view === viewId) await bridge.openPlugin(grokPackage)
        } catch {
          if (view === viewId) $('notice').textContent = '详情暂时无法打开，请复制包名手动安装。'
        } finally { open.disabled = false }
      })
      open.className = 'primary'
      $('steps').append(open)
    }
    command('手动安装时，将包名粘贴到「插件 → 发现」页底部。', grokPackage, true)
  }

  function show(item) {
    viewId++
    selected = item
    const isZeus = item === choices[0]
    if (!isZeus) lastOfficial = item
    $('zeus').setAttribute('aria-pressed', String(isZeus))
    $('official').setAttribute('aria-pressed', String(!isZeus))
    $('providers').hidden = isZeus
    for (const el of $('providers').children) el.setAttribute('aria-pressed', String(el.dataset.id === item.id))
    $('heading').textContent = item.title
    $('detail').textContent = item.detail
    $('prefix').textContent = item.id + '/'
    $('steps').replaceChildren()
    $('next').textContent = '完成后，在「Agent」里选择 ' + item.id + '/ 开头的模型，开启新会话。'
    $('notice').textContent = ''
    $('state').textContent = ''
    $('check').disabled = false
    if (isZeus) {
      command('也可在本机终端登录，只在提示时输入宙斯密钥。', 'magpie plugin login zeus-api')
      command('登录后刷新模型。', 'magpie provider refresh zeus-api')
    } else if (item.id === 'grok') {
      showGrok()
      $('next').textContent = '安装后，在「供应商 → Grok」登录，再到「Agent」里选择 Grok 模型。'
    } else if (item.id === 'deepseek') {
      $('next').textContent = '只在 DeepSeek 预设中填写官方密钥。保存后，到「Agent」里选择 DeepSeek 提供的模型。'
    } else {
      command('在本机终端执行，按 Magpie 提示完成官方授权。', 'magpie accounts add ' + item.id)
    }
  }

  $('zeus').addEventListener('click', () => show(choices[0]))
  $('official').addEventListener('click', () => show(lastOfficial))
  for (const item of choices.slice(1)) {
    const el = button(item.title, () => show(item))
    el.dataset.id = item.id
    $('providers').append(el)
  }
  $('check').addEventListener('click', async () => {
    const view = viewId
    $('check').disabled = true
    $('state').textContent = '正在检查…'
    try {
      await bridge.ready
      const data = await bridge.read('providers:list', {})
      if (view !== viewId) return
      const providers = Array.isArray(data) ? data : data?.providers
      if (!Array.isArray(providers)) throw new Error()
      $('state').textContent = providers.some(p => p?.id === selected.id)
        ? '已列出该供应商。登录状态请在「供应商」页确认。'
        : '列表中暂未找到该供应商。可前往「供应商」页核对。'
    } catch {
      if (view === viewId) $('state').textContent = '无法读取列表，请在 Magpie「供应商」页查看。'
    } finally {
      if (view === viewId) $('check').disabled = false
    }
  })
  show(selected)
})()
