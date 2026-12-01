// Kira AI 模型目录快照（由 /api/v1/models 生成，2026-12-01）。
// 列表接口失败时用这份兜底；能连上接口时以接口为准，并自动收录新模型。
// 价格单位：VND / 1M tokens（视频、音频按厂商自己的计费单位，见 ctxUnit / outUnit）。
export const CATALOG = [
 {
  id: 'gemini-2.5-flash-tts',
  name: 'Gemini 2.5 Flash TTS',
  type: 'audio',
  group: 'Gemini',
  free: false,
  input: [
   'text'
  ],
  ctx: 100000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 17500,
  pout: 163000,
  pcr: 0,
  pcw: 0,
  disc: 10,
  tags: [
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3.1-flash-tts-preview',
  name: 'Gemini 3.1 Flash TTS',
  type: 'audio',
  group: 'Gemini',
  free: false,
  input: [
   'text'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 125000,
  pout: 1525000,
  pcr: 0,
  pcw: 0,
  disc: 10,
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-2.0-flash-tts',
  name: 'Kira 2.0 TTS',
  type: 'audio',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 200000,
  pcr: 2000,
  pcw: 12500,
  disc: 10,
  tags: [
   'Low Latency',
   'Female/Male voices'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.0-flash-tts',
  name: 'Kira 3.0 TTS',
  type: 'audio',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 20000,
  pout: 400000,
  pcr: 4000,
  pcw: 25000,
  disc: 10,
  tags: [
   'Studio Quality',
   'Natural flow'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'agnes-2.5-flash',
  name: 'Agnes 2.5 Flash',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 512000,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 1300,
  pout: 3900,
  pcr: 130,
  pcw: 0,
  disc: 40,
  tags: [
   'Fast',
   'Vision'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'agnes-3.0-flash',
  name: 'Agnes 3.0 Flash',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 512000,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 1300,
  pout: 3900,
  pcr: 130,
  pcw: 0,
  disc: 40,
  tags: [
   'Fast',
   'Vision'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'claude-haiku-5-5',
  name: 'Claude Haiku 5.5',
  type: 'chat',
  group: 'Claude',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 100000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2600,
  pout: 13000,
  pcr: 520,
  pcw: 3250,
  disc: 20,
  tags: [
   'Claude',
   'AI'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  type: 'chat',
  group: 'Claude',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 104000,
  pout: 520000,
  pcr: 20800,
  pcw: 130000,
  disc: 10,
  tags: [
   'Anthropic',
   'Claude',
   'AI',
   'PDF'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'claude-sonnet-5-5',
  name: 'Claude Sonnet 5.5',
  type: 'chat',
  group: 'Claude',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 10400,
  pcw: 65000,
  disc: 10,
  tags: [
   'Claude'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'coding-mimo-v2.6-flash',
  name: 'Coding Mimo V2.6 Flash',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3640,
  pout: 7280,
  pcr: 3640,
  pcw: 3640,
  disc: 20,
  tags: [
   'Fast',
   'Code'
  ],
  promo: '2026-10-30T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4-flash',
  name: 'Deepseek V4 Flash',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 7800,
  pout: 31200,
  pcr: 780,
  pcw: 4875,
  disc: 20,
  tags: [
   '1.0M Tokens Window',
   'Lập trình'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4-flash-0731',
  name: 'Deepseek V4 Flash 0731',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 384000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 7800,
  pout: 31200,
  pcr: 780,
  pcw: 4875,
  disc: 60,
  tags: [
   '1.0M Tokens Window'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4-flash-sale',
  name: 'Deepseek V4 Flash Sale',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 7800,
  pout: 31200,
  pcr: 780,
  pcw: 4875,
  disc: 80,
  tags: [
   '1.0M Tokens Window'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4-pro',
  name: 'DeepSeek V4 Pro',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text'
  ],
  ctx: 100000,
  out: 384000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 34320,
  pout: 102960,
  pcr: 2145,
  pcw: 13403,
  disc: 20,
  tags: [
   'Coding',
   'Mạnh'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 384000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8055,
  pout: 32219,
  pcr: 200,
  pcw: 4875,
  disc: 30,
  tags: [
   'Beta',
   'Vision'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4.1-flash-1017',
  name: 'DeepSeek V4.1 Flash 1017',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 384000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8055,
  pout: 32219,
  pcr: 200,
  pcw: 0,
  disc: 10,
  tags: [
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4.1-flash-1017-free',
  name: 'DeepSeek V4.1 Flash 1017 Free',
  type: 'chat',
  group: 'DeepSeek',
  free: true,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 384000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8055,
  pout: 32219,
  pcr: 200,
  pcw: 0,
  disc: 99,
  tags: [
   'Fast'
  ],
  promo: '2026-11-27T16:59:00.000Z'
 },
 {
  id: 'deepseek-v4.1-flash-sale',
  name: 'Deepseek v4.1 Flash Sale',
  type: 'chat',
  group: 'DeepSeek',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8000,
  pout: 32000,
  pcr: 250,
  pcw: 0,
  disc: 80,
  tags: [
   'Sale'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-2.5-flash-lite',
  name: 'Gemini 2.5 Flash Lite',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1048576,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2100,
  pout: 10000,
  pcr: 1210,
  pcw: 0,
  disc: 10,
  tags: [
   'Chip',
   'gemini'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3.5-flash-lite',
  name: 'Gemini 3.5 Flash Lite',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 68000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8000,
  pout: 50000,
  pcr: 1000,
  pcw: 3000,
  disc: 10,
  tags: [
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3.8-flash',
  name: 'gemini-3.8-flash',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 65,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 19000,
  pout: 98000,
  pcr: 1900,
  pcw: 1090,
  disc: 50,
  tags: [
   '1.0M Tokens Window'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-4-argon',
  name: 'Gemini 4 Argon',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 260000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 2600,
  pcw: 0,
  disc: 30,
  tags: [
   'Enterprise'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-4-carbon',
  name: 'Gemini 4 Carbon',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 260000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 2600,
  pcw: 0,
  disc: 40,
  tags: [
   'Enterprise'
  ]
 },
 {
  id: 'gemini-4-hydrogen',
  name: 'Gemini 4 Hydrogen',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 260000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 39000,
  pout: 195000,
  pcr: 3900,
  pcw: 0,
  disc: 10,
  tags: [
   'Enterprise'
  ]
 },
 {
  id: 'gemini-4-neon',
  name: 'Gemini 4 Neon',
  type: 'chat',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1048576,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 78000,
  pout: 390000,
  pcr: 15600,
  pcw: 97500,
  disc: 10,
  tags: [
   'Gemini',
   'Google',
   'Multimodal',
   'AI'
  ]
 },
 {
  id: 'glm-4.5-air',
  name: 'GLM 4.5 Air',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 32768,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3380,
  pout: 22100,
  pcr: 676,
  pcw: 4225,
  disc: 70,
  tags: [
   'Zhipu AI',
   'GLM'
  ],
  promo: '2026-11-03T00:00:00.000Z'
 },
 {
  id: 'glm-4.7-flash',
  name: 'GLM 4.7 flash',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text'
  ],
  ctx: 198000,
  out: 4000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2300,
  pout: 12000,
  pcr: 5,
  pcw: 29,
  disc: 80,
  tags: [
   'Free'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'glm-5.1',
  name: 'GLM 5.1',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 36400,
  pout: 114400,
  pcr: 7280,
  pcw: 45500,
  disc: 10,
  tags: [
   'Z.ai',
   'AI Text'
  ],
  promo: '2026-11-03T02:06:00.000Z'
 },
 {
  id: 'glm-5.2',
  name: 'GLM 5.2',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 36400,
  pout: 114400,
  pcr: 7280,
  pcw: 45500,
  disc: 65,
  tags: [
   'Ưu việt',
   'vượt trội'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'glm-5.3',
  name: 'GLM 5.3',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 36400,
  pout: 114400,
  pcr: 7280,
  pcw: 45500,
  disc: 10,
  tags: [
   'Ưu việt',
   'vượt trội'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'glm-5.3-flash',
  name: 'GLM 5.3 Flash',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 131000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3900,
  pout: 13000,
  pcr: 780,
  pcw: 4875,
  disc: 20,
  tags: [
   'Chip',
   'vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'glm-5.3-flash-sale',
  name: 'GLM 5.3 Flash Sale',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 131000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3900,
  pout: 13000,
  pcr: 980,
  pcw: 4875,
  disc: 70,
  tags: [
   'sale'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'glm-5.3-flashx',
  name: 'GLM 5.3 FlashX',
  type: 'chat',
  group: 'GLM',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 100000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 9620,
  pout: 32500,
  pcr: 1924,
  pcw: 12025,
  disc: 10,
  tags: [
   'GLM',
   'Z.ai',
   'Đa phương thức',
   'AI tốc độ cao'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-5.4-nano',
  name: 'GPT  5.4  Nano',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 400000,
  out: 65000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2600,
  pout: 16250,
  pcr: 520,
  pcw: 3250,
  disc: 10,
  tags: [
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-5.6-luna',
  name: 'GPT 5.6 Luna',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1050000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5200,
  pout: 31200,
  pcr: 1040,
  pcw: 6500,
  disc: 10,
  tags: [
   'Fast',
   'Chip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-5.6-sol',
  name: 'GPT 5.6 Sol',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1050000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 104000,
  pout: 520000,
  pcr: 20800,
  pcw: 130000,
  disc: 10,
  tags: [
   'Vip',
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-5.6-terra',
  name: 'GPT 5.6 Terra',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1050000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 312000,
  pcr: 10400,
  pcw: 65000,
  disc: 10,
  tags: [
   'Fast',
   'Vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-6-astra',
  name: 'GPT-6 Astra',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 260000,
  pout: 1300000,
  pcr: 52000,
  pcw: 325000,
  disc: 10,
  tags: [
   'Free',
   'VIP'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-6-luna',
  name: 'GPT-6 Luna',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 922000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5200,
  pout: 31200,
  pcr: 1040,
  pcw: 6500,
  disc: 10,
  tags: [
   'Reasoning',
   'Vision'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-6-sol',
  name: 'GPT-6 Sol',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 922000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 5200,
  pcw: 65000,
  disc: 10,
  tags: [
   'Flagship',
   'Reasoning'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-6.1-terra',
  name: 'GPT 6.1 Terra',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 5200,
  pcw: 65000,
  disc: 20,
  tags: [
   'Flagship',
   'Reasoning'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-oss-120b',
  name: 'GPT OSS 120B',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 16384,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4900,
  pout: 10000,
  pcr: 200,
  pcw: 0,
  disc: 10,
  tags: [
   'Chip',
   'Open'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-oss-120b-sale',
  name: 'GPT OSS 120B Sale',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 16384,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4900,
  pout: 10000,
  pcr: 200,
  pcw: 0,
  disc: 80,
  tags: [
   'Chip',
   'Open'
  ],
  promo: '2026-11-02T16:59:00.000Z'
 },
 {
  id: 'gpt-oss-20b',
  name: 'GPT OSS 20B',
  type: 'chat',
  group: 'OpenAI',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 16384,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3900,
  pout: 9000,
  pcr: 200,
  pcw: 0,
  disc: 80,
  tags: [
   'Chip',
   'Open'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'grok-4.5',
  name: 'Grok 4.5',
  type: 'chat',
  group: 'Grok',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 500000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 156000,
  pcr: 10400,
  pcw: 65000,
  disc: 20,
  tags: [
   'Fast',
   'VIp'
  ],
  promo: '2026-11-02T17:00:00.000Z'
 },
 {
  id: 'grok-4.6',
  name: 'Grok 4.6',
  type: 'chat',
  group: 'Grok',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 500000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 156000,
  pcr: 10400,
  pcw: 65000,
  disc: 20,
  tags: [
   'Grok'
  ],
  promo: '2026-11-02T17:00:00.000Z'
 },
 {
  id: 'grok-4.7',
  name: 'Grok 4.7',
  type: 'chat',
  group: 'Grok',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 500000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 156000,
  pcr: 10400,
  pcw: 65000,
  disc: 10,
  tags: [
   'XAI'
  ],
  promo: '2026-11-02T17:00:00.000Z'
 },
 {
  id: 'hy3',
  name: 'Tencent: Hy3',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text'
  ],
  ctx: 131070,
  out: 131070,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3432,
  pout: 13728,
  pcr: 858,
  pcw: 3432,
  disc: 10,
  tags: [
   'Free',
   'Chip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'hy4-flash',
  name: 'Tencent: Hy4 flash',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1048576,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 1900,
  pout: 3800,
  pcr: 190,
  pcw: 0,
  disc: 10,
  tags: [
   'Tencent',
   'Xử lý ảnh',
   'Ngữ cảnh lớn',
   'Text & Image'
  ],
  promo: '2026-11-19T16:59:00.000Z'
 },
 {
  id: 'hy4-flash-sale',
  name: 'Tencent: Hy4 flash sale',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1048576,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 1900,
  pout: 3800,
  pcr: 190,
  pcw: 0,
  disc: 80,
  tags: [
   'Tencent',
   'Xử lý ảnh',
   'Ngữ cảnh lớn',
   'Text & Image'
  ],
  promo: '2026-11-19T16:59:00.000Z'
 },
 {
  id: 'hy4-preview',
  name: 'Tencent: Hy4 Preview',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 64000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 21684,
  pout: 65026,
  pcr: 1084,
  pcw: 21684,
  disc: 10,
  tags: [
   'New',
   'vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'jev-1.14',
  name: 'Jev 1.14',
  type: 'chat',
  group: 'TypeSafe',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 15000,
  pout: 0,
  pcr: 0,
  pcw: 0,
  disc: 50,
  tags: [
   'jev'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kimi-k2.8-preview',
  name: 'Kimi K2.8 Preview',
  type: 'chat',
  group: 'Kimi',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 26000,
  pout: 104000,
  pcr: 5200,
  pcw: 32500,
  disc: 10,
  tags: [
   'Code'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kimi-k3',
  name: 'Kimi K3',
  type: 'chat',
  group: 'Kimi',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 78000,
  pout: 390000,
  pcr: 7800,
  pcw: 78000,
  disc: 10,
  tags: [
   'Code',
   'Vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kimi-k3.1-pro',
  name: 'Kimi K3.1 Pro',
  type: 'chat',
  group: 'Kimi',
  free: false,
  input: [
   'text',
   'image',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 260000,
  pcr: 5200,
  pcw: 52000,
  disc: 10,
  tags: [
   'Code',
   'Vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-2.5-flash',
  name: 'Kira 2.5 Flash',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 56000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5800,
  pout: 15000,
  pcr: 2520,
  pcw: 3250,
  disc: 80,
  tags: [
   '512K Tokens Window',
   'Ultra-low latency'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-2.5-pro',
  name: 'Kira 2.5 Pro',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 8800,
  pout: 25000,
  pcr: 1200,
  pcw: 0,
  disc: 10,
  tags: [
   'Pro Model',
   '512K Tokens Window'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.5-flash',
  name: 'Kira 3.5 Flash',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 9000,
  pout: 55000,
  pcr: 2000,
  pcw: 8250,
  disc: 10,
  tags: [
   '1.0M Tokens Window',
   'MMLU-Pro 82.4%'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.5-flash-pdf',
  name: 'Kira 3.5 Flash PDF',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 1000000,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 9000,
  pout: 55000,
  pcr: 2000,
  pcw: 8250,
  disc: 10,
  tags: [
   '1.0M Tokens Window',
   'MMLU-Pro 82.4%'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.5-pro',
  name: 'Kira 3.5 Pro',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 25000,
  pout: 170000,
  pcr: 4000,
  pcw: 25000,
  disc: 10,
  tags: [
   'Pro',
   'vip',
   'sịn'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-auto',
  name: 'Kira Auto',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 20000,
  pcr: 1000,
  pcw: 0,
  disc: 30,
  tags: [
   'Kira'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-chatbox',
  name: 'Kira Chatbox',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 131000,
  out: 32000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2500,
  pout: 6000,
  pcr: 250,
  pcw: 0,
  disc: 40,
  tags: [
   'chatbox'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-coding',
  name: 'Kira Coding',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 20000,
  pcr: 1000,
  pcw: 0,
  disc: 30,
  tags: [
   'Kira'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-content-safety',
  name: 'Kira Content Safety',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 131072,
  out: 32000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2300,
  pout: 6000,
  pcr: 230,
  pcw: 0,
  disc: 30,
  tags: [
   'Safety'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-flash',
  name: 'Kira Flash',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 153600,
  out: 50000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 6500,
  pout: 19500,
  pcr: 650,
  pcw: 0,
  disc: 50,
  tags: [
   'Flash'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-mini-1.0',
  name: 'Kira Mini 1.0',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 33000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4500,
  pout: 120000,
  pcr: 459,
  pcw: 0,
  disc: 80,
  tags: [
   '1.0M Tokens Window',
   'Hoàn toàn miễn phí'
  ],
  promo: '2026-11-02T16:59:00.000Z'
 },
 {
  id: 'kira-mini-2.0',
  name: 'Kira Mini 2.0',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 33000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2500,
  pout: 12000,
  pcr: 250,
  pcw: 0,
  disc: 60,
  tags: [
   'Fash'
  ],
  promo: '2026-11-02T16:59:00.000Z'
 },
 {
  id: 'kira-translate',
  name: 'Kira Translate',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 32768,
  out: 8000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 2000,
  pout: 6000,
  pcr: 250,
  pcw: 0,
  disc: 30,
  tags: [
   'translate'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'longcat-2.5-sale',
  name: 'Meituan: LongCat 2.5 Sale',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1048576,
  out: 131072,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 6000,
  pout: 29000,
  pcr: 600,
  pcw: 0,
  disc: 50,
  tags: [
   'Meituan',
   'LongCat'
  ]
 },
 {
  id: 'mercury-2',
  name: 'Mercury 2',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 50000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4200,
  pout: 16000,
  pcr: 420,
  pcw: 0,
  disc: 60,
  tags: [
   'Chip',
   '128K'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mercury-2.5',
  name: 'Mercury 2.5',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 50000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5200,
  pout: 19500,
  pcr: 1040,
  pcw: 0,
  disc: 60,
  tags: [
   'Fast',
   '262K'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mercury-3',
  name: 'Mercury 3',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5200,
  pout: 19500,
  pcr: 520,
  pcw: 0,
  disc: 60,
  tags: [
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mimo-v2.5',
  name: 'Mimo V2.5',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 262000,
  out: 131072,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3640,
  pout: 7280,
  pcr: 728,
  pcw: 4550,
  disc: 10,
  tags: [
   'Suy luận logic'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mimo-v2.5-pro',
  name: 'Mimo V2.5 Pro',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text'
  ],
  ctx: 256000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 7917,
  pout: 15834,
  pcr: 1584,
  pcw: 9897,
  disc: 10,
  tags: [
   'Suy luận logic'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mimo-v2.6-flash',
  name: 'Mimo V2.6 Flash',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3640,
  pout: 7280,
  pcr: 3640,
  pcw: 4550,
  disc: 10,
  tags: [
   'Fast',
   'vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mimo-v2.6-flash-sale',
  name: 'Mimo v2.6 Flash Sale',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text',
   'image',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3640,
  pout: 7200,
  pcr: 3640,
  pcw: 0,
  disc: 80,
  tags: [
   'Free'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'mimo-v2.6-pro',
  name: 'Mimo V2.6 Pro',
  type: 'chat',
  group: 'MiMo',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 11310,
  pout: 22620,
  pcr: 11310,
  pcw: 14138,
  disc: 10,
  tags: [
   'Vip',
   'code'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'minimax-m2.7',
  name: 'Minimax M2.7',
  type: 'chat',
  group: 'MiniMax',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 512000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5460,
  pout: 21840,
  pcr: 1092,
  pcw: 6825,
  disc: 50,
  tags: [
   'Đa tác nhân'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'minimax-m3',
  name: 'MiniMax M3',
  type: 'chat',
  group: 'MiniMax',
  free: false,
  input: [
   'text'
  ],
  ctx: 1000000,
  out: 512000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 7800,
  pout: 31200,
  pcr: 1560,
  pcw: 9750,
  disc: 20,
  tags: [
   'Đa tác nhân'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'minimax-m3.1-flash',
  name: 'MiniMax M3.1 Flash',
  type: 'chat',
  group: 'MiniMax',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4290,
  pout: 17160,
  pcr: 429,
  pcw: 0,
  disc: 10,
  tags: [
   'Vision',
   'Flash'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'minimax-m3.1-flash-coding',
  name: 'MiniMax M3.1 Flash Coding',
  type: 'chat',
  group: 'MiniMax',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 262000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4290,
  pout: 17160,
  pcr: 429,
  pcw: 0,
  disc: 10,
  tags: [
   'Vision',
   'Flash'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'minimax-m3.1-flash-sale',
  name: 'MiniMax M3.1 Flash Sale',
  type: 'chat',
  group: 'MiniMax',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 262000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4290,
  pout: 17160,
  pcr: 429,
  pcw: 0,
  disc: 80,
  tags: [
   'Vision',
   'Flash'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'muse-glimmer',
  name: 'Muse Glimmer',
  type: 'chat',
  group: 'Meta',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 131072,
  out: 32000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 50000,
  pcr: 2000,
  pcw: 10000,
  disc: 60,
  tags: [
   'Multimodal',
   'Meta'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'nemotron-3-ultra-sale',
  name: 'Nemotron 3 Ultra Sale',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5000,
  pout: 100000,
  pcr: 500,
  pcw: 0,
  disc: 80,
  tags: [
   'Sale'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'nemotron-3.5-bolt-sale',
  name: 'Nemotron 3.5 Bolt Sale',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 16000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4000,
  pout: 100000,
  pcr: 400,
  pcw: 0,
  disc: 80,
  tags: [
   'Sale'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'nemotron-3.5-lightning-sale',
  name: 'Nemotron 3.5 Lightning Sale',
  type: 'chat',
  group: 'Kira',
  free: false,
  input: [
   'text'
  ],
  ctx: 262144,
  out: 262144,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5000,
  pout: 100000,
  pcr: 500,
  pcw: 0,
  disc: 80,
  tags: [
   'Free'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'nemotron-3.5-super-vl-sale',
  name: 'Nemotron 3.5 Super VL Sale',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1048576,
  out: 131072,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5000,
  pout: 100000,
  pcr: 500,
  pcw: 0,
  disc: 80,
  tags: [
   'Sale',
   'Vision'
  ],
  promo: '2026-11-02T17:00:00.000Z'
 },
 {
  id: 'qwen3.5-flash-sale',
  name: 'Qwen 3.5 Flash Sale',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text'
  ],
  ctx: 128000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5600,
  pout: 10000,
  pcr: 520,
  pcw: 3250,
  disc: 50,
  tags: [
   'Tốc độ',
   'Alibaba'
  ],
  promo: '2026-11-02T16:59:00.000Z'
 },
 {
  id: 'qwen3.6-27b',
  name: 'Qwen3.6 27B',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 262144,
  out: 65536,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 11700,
  pout: 70200,
  pcr: 2340,
  pcw: 14625,
  disc: 10,
  tags: [
   'Qwen',
   'Multimodal'
  ],
  promo: '2026-11-02T23:59:00.000Z'
 },
 {
  id: 'qwen3.6-flash',
  name: 'Qwen 3.6 Flash',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text'
  ],
  ctx: 100000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 5600,
  pout: 22000,
  pcr: 780,
  pcw: 4875,
  disc: 10,
  tags: [
   'Hiệu suất',
   'Đa tác vụ'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.7-max',
  name: 'Qwen 3.7 Max',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text'
  ],
  ctx: 100000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 70200,
  pout: 209300,
  pcr: 14040,
  pcw: 87750,
  disc: 10,
  tags: [
   'Lập trình'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.7-plus',
  name: 'Qwen 3.7 Plus',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text'
  ],
  ctx: 100000,
  out: 8192,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 9000,
  pout: 40000,
  pcr: 1800,
  pcw: 11250,
  disc: 15,
  tags: [
   'Cao cấp'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-27b',
  name: 'Qwen3.8 27B',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 256000,
  out: 256000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 11050,
  pout: 66300,
  pcr: 2210,
  pcw: 13813,
  disc: 10,
  tags: [
   'Fast',
   'Core'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-27b-sale',
  name: 'Qwen3.8 27B Sale',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 11050,
  pout: 66300,
  pcr: 2210,
  pcw: 13813,
  disc: 80,
  tags: [
   'Fast',
   'Core'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-flash',
  name: 'Qwen3.8 Flash',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'video'
  ],
  ctx: 1000000,
  out: 131072,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 4160,
  pout: 12220,
  pcr: 832,
  pcw: 5200,
  disc: 20,
  tags: [
   'Free',
   'vip'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-flash-next-sale',
  name: 'Qwen3.8-Flash-Next Sale',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 262144,
  out: 262144,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3640,
  pout: 7280,
  pcr: 728,
  pcw: 4550,
  disc: 80,
  tags: [
   'Alibaba',
   'AMD'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-max',
  name: 'Qwen 3.8 Max',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'pdf'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 52000,
  pout: 156000,
  pcr: 10400,
  pcw: 65000,
  disc: 10,
  tags: [
   'Lập trình'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen3.8-omni-flash',
  name: 'Qwen3.8 Omni Flash',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'audio',
   'video'
  ],
  ctx: 1000000,
  out: 131072,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 3900,
  pout: 12220,
  pcr: 780,
  pcw: 4875,
  disc: 60,
  tags: [
   'Multimodal',
   'Alibaba'
  ]
 },
 {
  id: 'qwen4-max',
  name: 'Qwen4-Max',
  type: 'chat',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image',
   'pdf',
   'audio',
   'video'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 39000,
  pout: 117000,
  pcr: 7800,
  pcw: 48750,
  disc: 10,
  tags: [
   'Qwen4',
   'Alibaba',
   'Text',
   'AI'
  ]
 },
 {
  id: 'step-5-preview-sale',
  name: 'Step 5 Preview Sale',
  type: 'chat',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 26000,
  pout: 70200,
  pcr: 2600,
  pcw: 0,
  disc: 80,
  tags: [
   'StepFun'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'agnes-image-2.1-flash',
  name: 'Agnes Image 2.1 Flash',
  type: 'image',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 250,
  pout: 12000,
  pcr: 0,
  pcw: 0,
  tags: [
   'Image',
   'Fast'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'agnes-image-2.5-flash',
  name: 'Agnes Image 2.5 Flash',
  type: 'image',
  group: 'Khác',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 280,
  pout: 15000,
  pcr: 0,
  pcw: 0,
  tags: [
   'Fast',
   'New'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-2.5-flash-image',
  name: 'Nano Banana',
  type: 'image',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 246,
  pout: 80000,
  pcr: 700,
  pcw: 2000,
  tags: [
   'Text',
   'Image'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3-pro-image-preview',
  name: 'Nano Banana Pro',
  type: 'image',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 6000,
  pout: 1300000,
  pcr: 2200,
  pcw: 90000,
  tags: [
   'Text',
   'Image'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3.1-flash-image-preview',
  name: 'Nano Banana 2',
  type: 'image',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 1200,
  pout: 140000,
  pcr: 1200,
  pcw: 12000,
  tags: [
   'Text',
   'Image'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-3.1-flash-lite-image',
  name: 'Nano Banana 2 Lite',
  type: 'image',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 1000,
  pout: 140000,
  pcr: 1200,
  pcw: 12000,
  tags: [
   'Text',
   'Image'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gemini-nano-banana-2.1',
  name: 'Nano Banana 2.1',
  type: 'image',
  group: 'Gemini',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 1000000,
  out: 128000,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 2600,
  pout: 750000,
  pcr: 0,
  pcw: 0,
  tags: [
   'Images'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'gpt-image-2',
  name: 'GPT Image 2',
  type: 'image',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 131000,
  out: 32000,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 300,
  pout: 300,
  pcr: 0,
  pcw: 0,
  tags: [
   'img'
  ]
 },
 {
  id: 'gpt-image-2.5',
  name: 'GPT Image 2.5',
  type: 'image',
  group: 'OpenAI',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 131000,
  out: 32000,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 400,
  pout: 300,
  pcr: 0,
  pcw: 0,
  tags: [
   'img'
  ]
 },
 {
  id: 'kira-2.0-image',
  name: 'Kira 2.0 image',
  type: 'image',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 45000,
  pcr: 2000,
  pcw: 12500,
  tags: [
   'Stable Image',
   '1:1'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-2.5-image',
  name: 'Kira 2.5 image',
  type: 'image',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 10000,
  pout: 45000,
  pcr: 2000,
  pcw: 12500,
  tags: [
   'Stable Image',
   '1:1'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.0-image',
  name: 'Kira 3.0 Image',
  type: 'image',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 128000,
  out: 32000,
  ctxUnit: 'tokens',
  outUnit: 'tokens',
  pin: 11000,
  pout: 60000,
  pcr: 2200,
  pcw: 13750,
  tags: [
   '16:9',
   '9:16',
   '1:1',
   'Generates in ~2s'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'qwen-image-edit',
  name: 'Qwen Image Edit',
  type: 'image',
  group: 'Qwen',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 262000,
  out: 128000,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 2500,
  pout: 200000,
  pcr: 250,
  pcw: 0,
  tags: [
   'Images'
  ]
 },
 {
  id: 'z-image-turbo',
  name: 'Z-Image Turbo',
  type: 'image',
  group: 'Qwen',
  free: false,
  input: [
   'text'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'images',
  outUnit: 'images',
  pin: 300,
  pout: 300,
  pcr: 0,
  pcw: 0,
  tags: [
   'Vip'
  ]
 },
 {
  id: 'kira-3.0-video',
  name: 'Kira 3.0 Video',
  type: 'video',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 3000,
  pout: 0,
  pcr: 600,
  pcw: 3750,
  disc: 10,
  tags: [
   '4s',
   '6s',
   '8s',
   '60 FPS output'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'kira-3.0-video-flash',
  name: 'Kira 3.0 Video Flash',
  type: 'video',
  group: 'Kira',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 0,
  out: 0,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 4500,
  pout: 0,
  pcr: 0,
  pcw: 0,
  disc: 10,
  tags: [
   'Edit video',
   '10s'
  ],
  promo: '2026-11-03T16:59:00.000Z'
 },
 {
  id: 'seedance-2.0-fast',
  name: 'Seedance 2.0 Fast',
  type: 'video',
  group: 'Seedance',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 15,
  out: 15,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 1872,
  pout: 0,
  pcr: 0,
  pcw: 0,
  tags: [
   'Tốc độ',
   '4–15s',
   '480p / 720p',
   'Audio'
  ]
 },
 {
  id: 'seedance-2.0-mini',
  name: 'Seedance 2.0 Mini',
  type: 'video',
  group: 'Seedance',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 15,
  out: 15,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 1206,
  pout: 0,
  pcr: 0,
  pcw: 0,
  tags: [
   'Tiết kiệm',
   '4–15s',
   '480p / 720p',
   'Audio'
  ]
 },
 {
  id: 'seedance-2.0-pro',
  name: 'Seedance 2.0 Pro',
  type: 'video',
  group: 'Seedance',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 15,
  out: 15,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 3853,
  pout: 0,
  pcr: 0,
  pcw: 0,
  tags: [
   'Chuyên nghiệp',
   '4–15s',
   '1080p / 4K',
   'Audio'
  ]
 },
 {
  id: 'seedance-2.5',
  name: 'Seedance 2.5',
  type: 'video',
  group: 'Seedance',
  free: false,
  input: [
   'text',
   'image',
   'video'
  ],
  ctx: 15,
  out: 30,
  ctxUnit: 'seconds',
  outUnit: 'seconds',
  pin: 5923,
  pout: 0,
  pcr: 0,
  pcw: 0,
  tags: [
   'Mới nhất',
   '4–30s',
   '1080p / 4K',
   'Audio'
  ]
 }
]
