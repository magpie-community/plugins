import type { Locale } from './locale';

/** The service, its log and the exports speak English. The page says the
 * sentences they use in its own language, and leaves what a provider wrote
 * itself (after "HTTP 429: ", say) and anything it doesn't know as it came. */
type Rule = [english: RegExp, hans: string, hant: string];

// $1 is the text as matched, $1~ the same said in the page's language.
const rules: Rule[] = [
  [/^Error: ([\s\S]+)$/, '$1~', '$1~'],
  // a target
  [
    /^Strict mode requires three complete, untruncated samples\.(?: (Sample [\s\S]+))$/,
    '严格模式要求 3 条样本均完整且未截断。$1~',
    '嚴格模式要求 3 條樣本均完整且未截斷。$1~',
  ],
  [
    /^Strict mode requires three complete, untruncated samples\.$/,
    '严格模式要求 3 条样本均完整且未截断。',
    '嚴格模式要求 3 條樣本均完整且未截斷。',
  ],
  [
    /^Strict mode requires 3\/3 successful samples; received (\d+)\/3\.$/,
    '严格模式要求 3 条样本均成功，实际成功 $1 条。',
    '嚴格模式要求 3 條樣本均成功，實際成功 $1 條。',
  ],
  [/^Sample (\d+): ([\s\S]+)$/, '样本 $1：$2~', '樣本 $1：$2~'],
  [
    /^Provider\/model response does not match the requested target; result was not scored\.$/,
    '实际响应的供应商或模型与所选目标不一致，未评分。',
    '實際回應的提供者或模型與所選目標不一致，未評分。',
  ],
  [
    /^No valid samples\. This round cannot be scored\.$/,
    '没有可用样本，本轮无法评分。',
    '沒有可用樣本，本輪無法評分。',
  ],
  [
    /^Scoring failed\. Check that the reference bank and detector files are valid\.$/,
    '评分失败，请检查参考库和检测器文件是否完好。',
    '評分失敗，請檢查參考庫和檢測器檔案是否完好。',
  ],
  // a sample the service ended
  [
    /^Deadline exceeded after (\d+) s for this target\.$/,
    '该模型在 $1 秒内未完成，已超时。',
    '該模型在 $1 秒內未完成，已逾時。',
  ],
  [
    /^Not started before the deadline of this target\.$/,
    '还没开始，该模型的时限就到了。',
    '還沒開始，該模型的時限就到了。',
  ],
  [/^Sample request too large\.$/, '样本请求过大。', '樣本請求過大。'],
  [
    /^Sample (?:model|protocol) does not match its job\.$/,
    '样本请求的模型或协议与这次检测不一致。',
    '樣本請求的模型或協定與這次檢測不一致。',
  ],
  [
    /^Sample exceeded the ([\d.]+) MiB response limit \(maxSampleBytes\), reasoning included\.$/,
    '响应（含推理内容）超过 $1 MiB 上限（maxSampleBytes）。',
    '回應（含推理內容）超過 $1 MiB 上限（maxSampleBytes）。',
  ],
  [
    /^Sample text exceeded the 100,000 character limit\.$/,
    '样本文字超过 100,000 字符上限。',
    '樣本文字超過 100,000 字元上限。',
  ],
  [
    /^One SSE (?:line|frame) exceeded the 4 MiB limit\.$/,
    '单个 SSE 事件超过 4 MiB 上限。',
    '單一 SSE 事件超過 4 MiB 上限。',
  ],
  [
    /^The reply ran past the numbers asked for\.$/,
    '回复的数字比要求的多，已截断。',
    '回覆的數字比要求的多，已截斷。',
  ],
  [/^Cancelled by user$/, '已由你取消。', '已由你取消。'],
  [/^Cancelled before dispatch\.$/, '发送前已取消。', '送出前已取消。'],
  [/^Cancelled\.?$|^cancelled$/, '已取消。', '已取消。'],
  [/^Cancelled\. This round was not scored\.$/, '已取消，本轮未评分。', '已取消，本輪未評分。'],
  [/^failed$/, '失败。', '失敗。'],
  // a sample the provider failed
  [/^HTTP 401(?:: ([\s\S]*))?$/, 'HTTP 401，登录或密钥无效：$1~', 'HTTP 401，登入或金鑰無效：$1~'],
  [/^HTTP 402(?:: ([\s\S]*))?$/, 'HTTP 402，余额或额度不足：$1~', 'HTTP 402，餘額或額度不足：$1~'],
  [/^HTTP 403(?:: ([\s\S]*))?$/, 'HTTP 403，上游拒绝访问：$1~', 'HTTP 403，上游拒絕存取：$1~'],
  [
    /^HTTP 429(?:: ([\s\S]*))?$/,
    'HTTP 429，请求过多或额度用完：$1~',
    'HTTP 429，請求過多或額度用完：$1~',
  ],
  [/^HTTP (5\d\d)(?:: ([\s\S]*))?$/, 'HTTP $1，上游出错：$2~', 'HTTP $1，上游出錯：$2~'],
  [/^Upstream error: ([\s\S]*)$/, '上游报错：$1~', '上游回報錯誤：$1~'],
  [/^The model refused the request\.$/, '模型拒绝了这次请求。', '模型拒絕了這次請求。'],
  [
    /^Responses request did not complete: ([\s\S]*)$/,
    'Responses 请求未完成：$1~',
    'Responses 請求未完成：$1~',
  ],
  [
    /^The response did not complete \(missing finish status\)\.$/,
    '响应不完整（没有结束状态）。',
    '回應不完整（沒有結束狀態）。',
  ],
  [
    /^The response did not complete \(([\s\S]*)\)\.$/,
    '响应不完整（结束状态 $1）。',
    '回應不完整（結束狀態 $1）。',
  ],
  [
    /^Too few valid numbers: (\d+); need at least (\d+)\.$/,
    '有效数字太少：只有 $1 个，至少需要 $2 个。',
    '有效數字太少：只有 $1 個，至少需要 $2 個。',
  ],
  [
    /^The SSE response contains invalid JSON\.$/,
    'SSE 响应里有无效的 JSON。',
    'SSE 回應裡有無效的 JSON。',
  ],
  [
    /^The server returned an empty SSE body\.$/,
    '服务器返回了空的 SSE 响应。',
    '伺服器傳回了空的 SSE 回應。',
  ],
  [
    /^The server did not return valid JSON or SSE\.$/,
    '服务器返回的不是有效的 JSON 或 SSE。',
    '伺服器傳回的不是有效的 JSON 或 SSE。',
  ],
  [
    /^Timed out after (\d+)s waiting for the (?:first SSE byte|JSON response)\.$/,
    '等待响应超过 $1 秒，已超时。',
    '等待回應超過 $1 秒，已逾時。',
  ],
  // a run
  [
    /^The plugin service restarted before this job finished\.$/,
    '检测完成前插件服务重启了。',
    '檢測完成前外掛服務重新啟動了。',
  ],
  [/^Plugin service stopped$/, '插件服务已停止。', '外掛服務已停止。'],
  [/^Could not save task history: ([\s\S]*)$/, '无法保存检测历史：$1', '無法儲存檢測歷史：$1'],
  [/^A detection batch is already running\.$/, '已有一批检测正在运行。', '已有一批檢測正在執行。'],
  [
    /^History changed or a batch is running\. Refresh and try again\.$/,
    '历史已变更，或有一批检测正在运行。请刷新后再试。',
    '歷史已變更，或有一批檢測正在執行。請重新整理後再試。',
  ],
  [/^Expected a list of batch IDs\.$/, '需要一份批次 ID 列表。', '需要一份批次 ID 清單。'],
  [
    /^Cancel the running batch before deleting it\.$/,
    '这批检测还在运行，先取消再删除。',
    '這批檢測還在執行，先取消再刪除。',
  ],
  [
    /^History limit reached \((\d+) batches\)\. Export and delete older batches first\.$/,
    '检测历史已满（$1 批），请先导出并删除较早的记录。',
    '檢測歷史已滿（$1 批），請先匯出並刪除較早的紀錄。',
  ],
  [/^Request too large$/, '请求过大。', '請求過大。'],
  [/^Job not found$/, '找不到这次检测。', '找不到這次檢測。'],
  [/^Reference data is not loaded\.$/, '参考库还没有加载。', '參考庫尚未載入。'],
  [
    /^Could not update reference data from ([\s\S]*)$/,
    '参考库更新失败，来源：$1',
    '參考庫更新失敗，來源：$1',
  ],
  [
    /^Magpie model catalog returned HTTP (\d+)\.$/,
    'Magpie 的模型列表返回了 HTTP $1。',
    'Magpie 的模型清單傳回了 HTTP $1。',
  ],
  // the request headers box
  [
    /^Request headers must be an object of header names and text values\.$/,
    '请求头必须是名称对应文字值的对象。',
    '請求標頭必須是名稱對應文字值的物件。',
  ],
  [
    /^Enter one request header per line: Name: value\.$/,
    '每行填一个请求头，格式为 名称: 值。',
    '每行填一個請求標頭，格式為 名稱: 值。',
  ],
  [/^Use at most 24 request headers\.$/, '最多填 24 个请求头。', '最多填 24 個請求標頭。'],
  [/^Invalid request header name\.$/, '请求头名称无效。', '請求標頭名稱無效。'],
  [
    /^Request header (\S+) is managed by Magpie and cannot be overridden\.$/,
    '请求头 $1 由 Magpie 管理，不能覆盖。',
    '請求標頭 $1 由 Magpie 管理，不能覆寫。',
  ],
  [
    /^Request header (\S+) must contain printable ASCII text on one line\.$/,
    '请求头 $1 的值只能是一行可打印的 ASCII 字符。',
    '請求標頭 $1 的值只能是一行可列印的 ASCII 字元。',
  ],
  [/^Duplicate request header: (\S+)\.$/, '请求头 $1 重复了。', '請求標頭 $1 重複了。'],
  [
    /^Use at most 2048 characters per header value\.$/,
    '每个请求头的值最多 2048 个字符。',
    '每個請求標頭的值最多 2048 個字元。',
  ],
  [/^Request headers exceed 8 KiB\.$/, '请求头总共超过了 8 KiB。', '請求標頭總共超過了 8 KiB。'],
];

export function errorText(locale: Locale, message: string): string {
  if (locale === 'en') return message;
  const text = message.trim();
  for (const [english, hans, hant] of rules) {
    const found = english.exec(text);
    if (!found) continue;
    return (locale === 'zh-Hant' ? hant : hans)
      .replace(/\$(\d)(~?)/g, (_, group: string, said: string) => {
        const part = found[Number(group)] ?? '';
        return said ? errorText(locale, part) : part;
      })
      .replace(/：$/, '。');
  }
  return message;
}

/** How a finished target's samples ended when they didn't all complete:
 * "2/3 complete, 1 out of time". Empty when there is nothing to tell. */
export function shortfallText(
  locale: Locale,
  samples: ReadonlyArray<{ state: string; failure?: string }>,
): string {
  const count = new Map<string, number>();
  for (const sample of samples) {
    const how = sample.failure || sample.state;
    count.set(how, (count.get(how) ?? 0) + 1);
  }
  const complete = count.get('complete') ?? 0;
  if (!samples.length || complete === samples.length) return '';
  const words: Array<[string, string, string, string]> = [
    ['deadline', 'out of time', '条已超时', '條已逾時'],
    ['over_limit', 'over the limit', '条超出上限', '條超出上限'],
    ['truncated', 'truncated', '条已截断', '條已截斷'],
    ['failed', 'failed', '条失败', '條失敗'],
    ['cancelled', 'cancelled', '条已取消', '條已取消'],
  ];
  const rest = words
    .filter(([how]) => count.has(how))
    .map(([how, en, hans, hant]) =>
      [count.get(how), locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans].join(' '),
    );
  const done = `${complete}/${samples.length} ${locale === 'en' ? 'complete' : '完成'}`;
  return [done, ...rest].join(locale === 'en' ? ', ' : '，');
}
