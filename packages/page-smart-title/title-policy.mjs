const categories = [
  ["SQL", /\b(?:sql|ddl|dml)\b|写.{0,5}查询语句/i],
  ["BUG", /\b(?:bug|fix|crash|error|broken)\b|修复|报错|崩溃|异常|失效|故障/i],
  ["排查", /\b(?:debug|diagnose|troubleshoot)\b|排查|定位|诊断|为什么/i],
  ["调研", /\b(?:research|review|explain|compare|evaluate|what|how)\b|调研|分析|比较|解释|讲解|如何|怎么/i],
  ["优化", /\b(?:optimi[sz]e|refactor|performance)\b|优化|重构|提速|性能/i],
  ["运维", /\b(?:deploy|release|rollback)\b|部署|发布|回滚|迁移/i],
  ["需求", /\b(?:add|build|implement|create|feature)\b|新增|添加|实现|制作|开发/i],
];

const confirmation = /^(?:已验证(?:通过)?|验证通过|测试(?:已)?通过|已解决|解决了|搞定了|已经好了|可以了|没问题了|verified|confirmed|fixed|works now|tests pass)[\s。.!！]*$/i;
const continuation = /^(?:继续(?:吧|处理|做|修复|优化)?|接着做|还没好|还是有问题|不行|等我验证|continue|go ahead|proceed|still broken|try again)[\s。.!！]*$/i;
const pending = /(?:尚未|尚需|仍需|还需|需要|等待|请(?:你)?|待|未能|无法)[^\n。.!！]{0,12}(?:验证|测试|确认|复测)|未(?:运行|执行|验证|测试)|need(?:s)? (?:to (?:verify|test)|verification)|not (?:tested|verified|run)|please (?:verify|test|confirm)|pending (?:verification|tests?)/i;
const delivered = /(?:已(?:经)?(?:修复|实现|更新|提交|添加|修改|完成|部署)|(?:测试|构建|验证)(?:全部|均|已)?通过|\bfixed\b|\bimplemented\b|\b(?:tests?|checks?|build)\s+(?:all\s+)?passed\b)/i;
const tested = /(?:测试|验证|回归测试)(?:全部|均|已)?通过|\b(?:tests?|checks?)\s+(?:all\s+)?passed\b/i;
const planned = /(?:还(?:在|没|需要)|仍在|正在|待排查|尚未完成|下一步)|\bstill (?:working|investigating|in progress)\b/i;
const ongoing = /持续优化|长期迭代|长期维护|\bongoing (?:optimi[sz]ation|maintenance)\b/i;
const failed = /(?:测试|验证|构建|检查)(?:仍然|仍|未能|没有|未|不)?(?:失败|报错|未通过|没通过|不通过)|(?:未通过|没有通过)(?:测试|验证)|\b(?:[1-9]\d*\s+failed|(?:tests?|checks?|build)\s+(?:are\s+)?(?:still\s+)?fail(?:ed|ing)?)\b/i;

function concise(text, max) {
  return [...text].slice(0, max).join("").trim();
}

function heading(text) {
  return String(text ?? "")
    .slice(0, 1800)
    .replace(/^\s*\/goal(?:\s|$)/i, "")
    .split("\n")
    .map((line) => line.trim().replace(/^(?:#+\s*|[-*]\s+|>\s*)+/, ""))
    .find((line) => line && !/^\x60\x60\x60|^<(?:system|environment|context|user_instructions)[_\s>]/i.test(line)) ?? "";
}

function redact(text) {
  return text
    // Suppress the rest of a line containing a quoted credential field,
    // including escaped JSON and truncated, unclosed values.
    .replace(/["'](?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|token|password|secret|client_secret|authorization|密码|密钥)["']\s*[:=：].*$/gi, "[凭据]")
    .replace(/\b(?:https?|file):\/\/\S+/gi, "[链接]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[邮箱]")
    .replace(/\b(?:api[ _-]?key|access[ _-]?token|token|password|secret|authorization|密码|密钥)\s*[:=：]\s*(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s，。,;]+)/gi, "[凭据]")
    .replace(/(?:密码|密钥)\s*[:=：]\s*\S+/g, "[凭据]")
    .replace(/\b(?:bearer\s+\S+|(?:sk|ghp|github_pat|AKIA)[_-][a-z0-9_-]{8,}|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]+\.[a-z0-9_-]+)\b/gi, "[凭据]")
    .replace(/\b[A-Z]:[\\/][^\s，。]+|(?:^|\s)\/(?:Users|home|mnt|var|private)\/[^\s，。]+/gi, " [路径]")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function deriveTitle({ userText, assistantText, phase = "final", previous = null, maxTitleChars = 40 }) {
  const line = heading(userText);
  const statusOnly = confirmation.test(line) || continuation.test(line);
  const topic = (statusOnly || !line) && previous ? previous.topic : redact(line)
    .replace(/^(?:请(?:帮我)?|帮我|麻烦(?:帮我)?|can you\s+|please\s+)/i, "")
    .replace(/[`"“”《》]/g, "")
    .trim();
  if (!topic || (statusOnly && !previous)) return null;
  const category = previous && (statusOnly || !line)
    ? previous.category
    : categories.find(([, pattern]) => pattern.test(topic))?.[0] ?? "";
  const reply = typeof assistantText === "string" ? assistantText.slice(0, 12000) : "";
  let status = "进行中";
  if (phase === "final" && failed.test(reply)) status = "进行中";
  else if (confirmation.test(line) && phase === "final") status = "已完成";
  else if (phase === "final" && reply) {
    if (pending.test(reply)) status = "待验证";
    else if (planned.test(reply)) status = "进行中";
    else if (tested.test(reply)) status = "已完成";
    else if (ongoing.test(topic) || ongoing.test(reply)) status = "持续优化";
    else if (category === "调研" || category === "SQL") status = "已完成";
    else if (delivered.test(reply)) status = "待验证";
  }
  const prefix = `(${status}) ${category ? `${category}-` : ""}`;
  const limit = Number.isInteger(maxTitleChars) && maxTitleChars >= 12 && maxTitleChars <= 100 ? maxTitleChars : 40;
  const short = category && topic.startsWith(category) ? topic.slice(category.length).replace(/^[\s:：-]+/, "") : topic;
  return { topic: concise(topic, limit), category, status, title: prefix + concise(short || topic, limit - [...prefix].length) };
}
