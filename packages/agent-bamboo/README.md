# Bamboo Agent for Magpie · private setup preview.2

Select a Magpie model, inspect its route, then apply or disconnect it **once and only on your explicit command**. The Magpie Agent row writes a secret-free handoff to `~/.config/magpie-bamboo/selection.json`. It never writes into Bamboo, and switching off the row only clears the handoff. Disconnect in Bamboo separately before removing the plugin. This package does not install Skills.

## Requirements

- Bamboo Host with [#3823](https://github.com/bigduu/Bamboo-agent/pull/3823)'s paired-device capability v1 (`GET /api/v1/bamboo/settings/magpie/bound`). Tested against a source build; **no minimum released Bamboo version has been verified**. A Host without the capability cannot apply this preview, and the CLI will not fall back to a broad settings API.
- Magpie with the community `magpie.agent` loader and native endpoint metadata. Tested against source `ea340e997` on Apple Silicon macOS. The Windows runtime and the Magpie desktop GUI were not tested.
- Node 22+; the acceptance fixture used Bun 1.3.14. Magpie and Bamboo must be on a trusted machine. Both the selected Host and gateway must be direct, literal loopback origins.

## Install and preview

Unpack this private tarball, then install the extracted **folder**, not a package name from npm:

```sh
mkdir -p bamboo-magpie-preview
tar -xzf magpie-community-agent-bamboo-0.1.0-preview.2.tgz -C bamboo-magpie-preview
PKG="$(cd bamboo-magpie-preview/package && pwd)"
magpie plugin add "$PKG"
# Select in Agents → Bamboo (setup preview), or:
magpie bamboo your-provider/your-model
node "$PKG/preview.mjs" --protocol responses
```

The preview shows the selected model and exact protocol. Use `chat`, `responses`, `anthropic`, or `gemini`. Choose explicitly if more than one native route is advertised. If Magpie does not advertise the chosen route as native, the command requires `--allow-translation`; this is explicit permission, not proof that translation occurred. Anthropic requires a positive output ceiling. If the catalog does not provide one, supply a verified limit with `--max-output-tokens N`. No default is invented.

## Apply once, then disconnect separately

Use a dedicated paired Bamboo device. Supply its ID and bearer through the child process environment as `BAMBOO_MAGPIE_DEVICE_ID` and `BAMBOO_MAGPIE_DEVICE_BEARER`. Supply the **separate** `MAGPIE_BAMBOO_GATEWAY_KEY` when your Magpie gateway requires a credential on creation. Use a secure secret manager/process environment; do not put secrets in the handoff, shell history, arguments, or logs. Use your actual disposable Host port in the following example:

```sh
HOST=http://127.0.0.1:32100
node "$PKG/bound-cli.mjs" discover --host "$HOST"
# Inspect the response and copy its host_incarnation and provider_revision.
node "$PKG/bound-cli.mjs" connect --host "$HOST" --apply-once \
  --incarnation '<reviewed-incarnation>' --revision '<reviewed-revision>' \
  --selection "$HOME/.config/magpie-bamboo/selection.json" --protocol responses
```

Add `--use-for-chat` if you also explicitly want to change the default chat model. Preserve the returned `provider_instance_id`. To disconnect, review a fresh discovery from the **same trusted Host** for this separately intended operation, then:

```sh
node "$PKG/bound-cli.mjs" disconnect --host "$HOST" --apply-once \
  --incarnation '<reviewed-incarnation>' --revision '<reviewed-revision>' \
  --provider-id '<provider-instance-id from connect receipt>'
```

Disconnect restores a chat default only if the integration still owns it. The provider and its gateway credential may remain to support saved reference(s). Read the receipt; it is not equivalent to revoking the key or guaranteeing no historical session can route. On a conflict or unclear write outcome, stop and inspect the original Host. Do not automatically rediscover and retry. An incarnation catches an honest Host restart/replacement; it is not protection from a malicious local process. The CLI does not follow redirects, use ambient proxies, or fall back on another endpoint.

## Development

`npm test` and `npm pack --dry-run --json`. See [Magpie #9502](https://github.com/yetone/magpie/issues/9502). Skill path/install is tracked separately. Native tool-continuation, reasoning, image and attribution parity across all four protocols were not certified by this preview.
