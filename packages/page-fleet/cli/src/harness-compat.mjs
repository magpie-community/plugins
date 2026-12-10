// Allowed compat surface for @deepseek-ai/dsh-llm-pi-ai.
const ALLOWED = {
  'openai-completions': new Set([
    'supportsStore',
    'supportsDeveloperRole',
    'supportsReasoningEffort',
    'supportsUsageInStreaming',
    'maxTokensField',
    'requiresToolResultName',
    'requiresAssistantAfterToolResult',
    'requiresThinkingAsText',
    'requiresReasoningContentOnAssistantMessages',
    'thinkingFormat',
    'chatTemplateKwargs',
    'supportsStrictMode',
    'cacheControlFormat',
    'supportsLongCacheRetention',
  ]),
  'openai-responses': new Set([
    'supportsDeveloperRole',
    'supportsStrictMode',
    'supportsLongCacheRetention',
  ]),
};

export function filterHarnessCompat(compat, api = 'openai-completions') {
  const fields = ALLOWED[api] || ALLOWED['openai-completions'];
  const out = {};
  for (const [key, value] of Object.entries(compat || {})) {
    if (fields.has(key) && value != null) {
      out[key] = value;
    }
  }
  return out;
}
