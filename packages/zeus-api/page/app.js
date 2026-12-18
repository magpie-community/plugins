// Render local instructions. Native Magpie owns login, storage and routing.
(() => {
  const $ = id => document.getElementById(id)
  const panel = document.body.classList.contains('panel')
  const bridge = window.magpie
  const grokPackage = '@magpie-community/opencode-grok-auth'
  const safety = $('safety').textContent
  const choices = [
    { id: 'codex', title: 'ChatGPT',
      detail: 'Plus、Pro 或 Business 会员请选择「ChatGPT」。另一张「ChatGPT API」卡片单独计费。' },
    { id: 'claude', title: 'Claude',
      detail: 'Magpie 提示 Claude 订阅有封号风险。请先阅读风险提示，无法接受时请勿继续。Pro、Max 或 Team 需保留 Claude Code。' },
    { id: 'gemini', title: 'Gemini CLI',
      detail: '仅适用于 Code Assist Standard 或 Enterprise，并需自己的 Google Cloud 项目。普通 Gemini 会员不适用。' },
    { id: 'copilot', title: 'Copilot',
      detail: '使用 GitHub Copilot 订阅。仅在 GitHub 官网输入本次登录显示的设备码。' },
    { id: 'grok', title: 'Grok',
      detail: 'SuperGrok 或 X Premium+ 需要 Grok Build CLI 和独立的 Grok 插件。安装前请核对发布者和权限。',
      steps: ['在「插件 → 发现」查看 Grok。确认信任后再安装。', '按「供应商 → Grok」中的提示登录，再在「Agent」中选择 Grok 模型。'] },
    { id: 'deepseek', title: 'DeepSeek',
      detail: 'DeepSeek 开放平台使用 API Key，按平台规则单独计费。',
      steps: ['在「供应商 → ＋ 添加供应商」选择 DeepSeek 厂商预设。', '核对官方地址后，仅在该预设中填写 DeepSeek API Key。', '保存后，在「Agent」中选择 DeepSeek 提供的模型。'] },
  ]
  const zeus = { id: 'zeus-api', title: '宙斯中转',
    detail: '一把密钥可以使用多个模型。只有不同分组各用一把密钥时，才需要再次登录。',
    steps: ['打开「供应商 → Zeus-API 宙斯」。首次使用可在「＋ 添加供应商 → 来自插件」找到它。', '点「登录」或「添加另一个密钥」，只填 zeusnorun.com 签发的密钥。', '点「获取模型」或「重新获取模型」。在「Agent」中选 zeus-api/ 开头的模型，请求会发往宙斯并使用宙斯额度。'] }
  let last = choices[0]

  function element(tag, text) {
    const node = document.createElement(tag)
    node.textContent = text
    return node
  }

  function button(text, run) {
    const node = element('button', text)
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }

  // Copy a constant command only after a click. Never read clipboard contents.
  function alternative(value) {
    const more = document.createElement('details')
    const row = document.createElement('div')
    row.className = 'command'
    const code = element('code', value)
    const status = element('p', '')
    status.setAttribute('role', 'status')
    const copy = button('复制命令', async () => {
      try {
        await navigator.clipboard.writeText(value)
        status.textContent = '已复制。请在本机终端执行，并在厂商官网授权。'
      } catch {
        if (!code.isConnected) return
        const range = document.createRange()
        range.selectNodeContents(code)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        status.textContent = '请按 Ctrl+C 或 ⌘C 复制选中文字，在本机终端执行。'
      }
    })
    row.append(code, copy)
    more.append(element('summary', '也可以用本机终端添加'), row, status)
    $('extra').append(more)
  }

  function grok() {
    const hint = element('p', '插件包名 ')
    hint.append(element('code', grokPackage))
    if (typeof bridge?.openPlugin === 'function') {
      const open = button('查看 Grok 插件详情', async () => {
        open.disabled = true
        try {
          await bridge.ready
          if (open.isConnected) await bridge.openPlugin(grokPackage)
        } catch {
          open.textContent = '请到「插件 → 发现」查看 Grok'
        } finally { open.disabled = false }
      })
      $('extra').append(open)
    }
    $('extra').append(hint)
  }

  function show(item) {
    const relay = item === zeus
    if (!relay) last = item
    if (!panel) {
      $('official').setAttribute('aria-pressed', String(!relay))
      $('zeus').setAttribute('aria-pressed', String(relay))
    }
    $('providers').hidden = relay
    for (const node of $('providers').children) node.setAttribute('aria-pressed', String(node.dataset.id === item.id))
    $('heading').textContent = item.title + (relay ? '密钥' : item.id === 'deepseek' ? ' API' : ' 订阅')
    $('detail').textContent = item.detail
    $('detail').classList.toggle('warning', item.id === 'claude')
    $('prefix').hidden = !!item.steps && !relay
    $('prefix').textContent = $('prefix').hidden ? '' : item.id + '/'
    const steps = item.steps ?? [
      (panel ? '返回「供应商」，点「＋ 添加供应商」。' : '打开「供应商 → ＋ 添加供应商」。'),
      '在「订阅」中点「' + item.title + '」，按 Magpie 提示到厂商官网授权。',
      '在「Agent」中选择 ' + item.id + '/ 开头的模型，开启新会话。',
    ]
    $('steps').replaceChildren(...steps.map(step => element('li', step)))
    $('extra').replaceChildren()
    // Claude's native risk prompt must remain on the normal sign-in path.
    if (!item.steps && item.id !== 'claude') alternative('magpie accounts add ' + item.id)
    if (item.id === 'grok') grok()
    $('safety').textContent = relay ? '通用密钥前缀无法证明签发方。请核对密钥来源，勿粘贴官方凭据。' : safety
  }

  for (const item of choices) {
    const node = button(item.title, () => show(item))
    node.dataset.id = item.id
    node.setAttribute('aria-label', '查看 ' + item.title + ' 添加步骤')
    $('providers').append(node)
  }
  $('official')?.addEventListener('click', () => show(last))
  $('zeus')?.addEventListener('click', () => show(zeus))
  show(last)
})()
