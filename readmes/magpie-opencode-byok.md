# magpie-opencode-byok

An OpenCode provider plugin that puts your OpenCode BYOK models into
[magpie](https://usemagpie.ai): sign in once with an OpenCode key (`oc_sk_…`), and every
model it can reach shows up in Claude Code, Codex, Gemini CLI and every other agent — the
models OpenCode hosts, Go, and each BYOK connection your Console workspace holds.

magpie runs OpenCode's provider plugins, so this works in OpenCode too.

## Signing in

The plugin asks for one thing: an OpenCode key (`oc_sk_…`) — a personal API key, or a
service account key with **Models › Read**. Create one in Console under
[service accounts](https://opencode.ai/docs/console/api#service-accounts), then:

```bash
magpie plugin add magpie-opencode-byok
magpie plugin login magpie-opencode-byok
```

The key is kept in `plugin-auth.json` (mode 600), as OpenCode keeps `auth.json`. magpie
never reads it from the environment. Several keys are several accounts, each listing the
models its own workspace can use.

## Models

After signing in, the plugin asks Console for
[`GET /console/api/v1/models`](https://opencode.ai/docs/console/api/models) and lists every
chat model the key reaches:

- OpenCode Models and Go, paid from the workspace's credits;
- every BYOK connection the workspace added (`console-<connection>`), each model routed to
  the Console URL and API protocol Console names for it — Chat Completions, Responses,
  Anthropic Messages or Gemini.

Per model the plugin keeps what Console publishes: context, input and output limits, price
and cache prices, tool calls and reasoning, the reasoning efforts as variants, the service
tiers a model is served at (`flex`, `priority`, `ultrafast`), the modalities (and so whether
it takes images) and `free` for a model priced at zero. A model two connections both serve
keeps the first plain and names the rest `<connection>/<model>`.

Every model carries its vendor — `Gemma 4 26B A4B IT (Cloudflare Workers AI)` — so one
name never means two models; when one vendor lists two ids under one name, the model id
follows after a `·`.

Console adds the connection's own credential before forwarding, so the provider secret never
reaches the plugin or an agent: your BYOK keys stay in your Console workspace.

## Testing

```bash
pnpm install
pnpm vitest run   # unit tests: model mapping, a refused key, the fall-back
pnpm build        # tsdown → dist/index.mjs, the file magpie loads
```

The plugin talks to `https://opencode.ai` and nowhere else, so trying it out needs a real
Console key:

```bash
magpie plugin add ./
magpie plugin login magpie-opencode-byok
magpie provider show magpie-opencode-byok
magpie provider test magpie-opencode-byok <model>
```

## Publishing

`npm publish` as usual; the package's keywords (`opencode`, `opencode-plugin`) make it
findable from magpie's Plugins search. To have it listed in magpie's Discover, add an entry
to `registry.json` in [magpie-community/plugins](https://github.com/magpie-community/plugins).

A repository tagged `magpie-plugin` is installed from the repository as it stands when the
package is not on npm, so commit `dist/` if that is how you want it installed:

```json
{
  "package": "magpie-opencode-byok",
  "name": "OpenCode BYOK",
  "providers": ["magpie-opencode-byok"],
  "summary": {
    "en": "Your OpenCode BYOK models, in every agent.",
    "zh": "把你 OpenCode BYOK 的模型接入每个 agent。"
  }
}
```
