// Responses input with a plain-string `content` is rejected by some upstreams
// that implement OpenAI's Responses API strictly (e.g. MOSS's moss-vl-1.0,
// where `input:[{role:'user',content:'hi'}]` returns 400 invalid_field_value,
// but `content:[{type:'input_text',text:'hi'}]` is accepted). magpie stays
// wire-compatible with standard Responses providers, so this middleware is
// opt-in per provider (and optionally per model): it wraps the string content
// of Responses message items into input_text content parts right before a
// request goes out, and only for the providers you name.
//
// It runs in onProvider, the last hook before send, where the body is already
// in the outgoing Responses shape. That is the only point at which wrapping
// reaches the provider: earlier hooks see the agent's own protocol, and for
// chat/anthropic/gemini agents magpie builds the Responses body after those
// hooks run. So this fixes agents that already speak Responses; agents that
// speak Chat/Anthropic and are relayed by magpie are left untouched.

const ROLES = { user: 1, assistant: 1, system: 1, developer: 1 };

function list(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

// A rule matches a provider id (bare or `magpie:<id>`) and, when `models`
// is given, the model it is actually tried on. Group tries name the group in
// body.model but expose the real member as ctx.provider.model, so match on the
// latter. A model matches by full id or by its own name after any `provider/`.
function has(listValues, value) {
  if (typeof value !== "string") return false;
  for (const entry of listValues) {
    if (typeof entry !== "string") continue;
    const bare = entry.startsWith("magpie:") ? entry.slice(7) : entry;
    if (entry === value || bare === value) return true;
    const own = value.includes("/") ? value.slice(value.lastIndexOf("/") + 1) : value;
    if (entry === own || bare === own) return true;
  }
  return false;
}

function applies(provider, options) {
  const opts = options || {};
  if (!provider || typeof provider.id !== "string") return false;
  if (!has(list(opts.providers), provider.id)) return false;
  const models = list(opts.models);
  if (models.length && !has(models, provider.model)) return false;
  return true;
}

function wrap(body, partType, roles) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  if (!Array.isArray(body.input)) return;
  const roleList = list(roles);
  const restrictRoles = roleList.length > 0;
  let out;
  for (let i = 0; i < body.input.length; i++) {
    const item = body.input[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.content !== "string") continue;
    // Without an explicit roles option, wrap any message item carrying a
    // string content (tool calls carry arguments/output, not content). With
    // roles given, wrap only those roles, strictly.
    if (restrictRoles ? !has(roleList, item.role) : !ROLES[item.role]) continue;
    if (!out) out = Object.assign({}, body, { input: body.input.slice() });
    out.input[i] = Object.assign({}, item, {
      content: [{ type: partType, text: item.content }]
    });
  }
  return out;
}

export function onProvider(body, ctx) {
  if (!ctx || ctx.protocol !== "responses") return;
  const opts = ctx.options || {};
  if (!applies(ctx.provider, opts)) return;
  const partType = typeof opts.partType === "string" && opts.partType ? opts.partType : "input_text";
  return wrap(body, partType, opts.roles);
}
