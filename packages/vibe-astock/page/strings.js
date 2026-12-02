// 页面的中英文文案。页面不允许内联脚本，所以单独成一个文件；挂到 globalThis 上，测试可以直接读。
globalThis.VibeAStockText = {
  zh: {
    sub: "把 Vibe AStock 接到这台机器上的 magpie 网关。四步，不用改 Vibe AStock 的代码。",

    "s1.title": "确认网关地址",
    "s1.body": "magpie 窗口的「设置 → Gateway URL」里是真实地址，默认是：",
    "s1.tip": "改过 MAGPIE_ADDR，或 magpie 不在本机，就用你设置里看到的那个地址。",

    "s2.title": "不用装任何东西：手填三项",
    "s2.body": "Vibe AStock 的「接入 AI → API 接入」里选「其它 OpenAI 兼容端点」，把下面三项填进去：",
    "s2.addr": "Base URL",
    "s2.model": "Model",
    "s2.modelHint": "magpie 的模型列表里任选一个，形如 provider/model",
    "s2.key": "API Key",
    "s2.keyHint": "magpie 的本地 key，默认就是 magpie",
    "s2.tip": "模型名以 magpie 的模型列表为准，这里不写死；key 改过就用你自己的。",

    "s3.title": "可选：让下拉里直接出现模型",
    "s3.body": "在 Vibe AStock 仓库目录里跑一次，它会把网关的每个模型放进「接入 AI」的下拉，选一个就自动带出上面三项。",
    "s3.warn":
      "这个命令会改 Vibe AStock 源码里的三个文件（ai-models.ts、aiConnection.ts、Settings.tsx），下次 git pull 可能冲突。vibe-astock-magpie uninstall 可以撤回；只想写配置、不改源码就加 --no-ui。",

    "s4.title": "点「测试并保存」",
    "s4.body": "Vibe AStock 会先真发一轮对话，成功后才保存。",
    "s4.tip": "能不能看图、能不能约束 JSON 输出，取决于你在 magpie 里接的那个模型。",

    copy: "复制",
    copied: "已复制",
    manual: "已选中，按 Ctrl+C",
    "footer.lead": "Vibe AStock · magpie · 插件",
  },
  en: {
    sub: "Point Vibe AStock at the magpie gateway on this machine. Four steps, and none of them touch Vibe AStock's code.",

    "s1.title": "Check the gateway address",
    "s1.body": "magpie's window shows the real one under Settings → Gateway URL. The default is:",
    "s1.tip": "If you changed MAGPIE_ADDR, or magpie runs elsewhere, use the address you see in its settings.",

    "s2.title": "Nothing to install: fill in three fields",
    "s2.body": "In Vibe AStock open Connect AI → API, pick “Other OpenAI-compatible endpoint”, and enter:",
    "s2.addr": "Base URL",
    "s2.model": "Model",
    "s2.modelHint": "any model from magpie's list, written provider/model",
    "s2.key": "API Key",
    "s2.keyHint": "magpie's local key — magpie by default",
    "s2.tip": "Model names come from magpie's own list; none is hard-coded here. Use your own key if you changed it.",

    "s3.title": "Optional: get the models in the picker",
    "s3.body": "Run this once inside the Vibe AStock checkout. It puts every gateway model into the Connect AI picker, and picking one fills in the three fields above.",
    "s3.warn":
      "That command edits three files in Vibe AStock's source (ai-models.ts, aiConnection.ts, Settings.tsx), so a later git pull may conflict. `vibe-astock-magpie uninstall` undoes it; add --no-ui to write the config only.",

    "s4.title": "Hit “Test and save”",
    "s4.body": "Vibe AStock sends one real turn first and only saves the config when it succeeds.",
    "s4.tip": "Images and structured output depend on the model you connected inside magpie, not on magpie itself.",

    copy: "Copy",
    copied: "Copied",
    manual: "Selected — press Ctrl+C",
    "footer.lead": "Vibe AStock · magpie · plugin",
  },
};
