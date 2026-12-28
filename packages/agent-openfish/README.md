# @magpie-community/agent-openfish

[OpenFish](https://github.com/Eas00000n/OpenFish) as a magpie agent. With this plugin installed, **OpenFish** appears on magpie's **Agents** page and in `magpie ls` like the built-in agents.

```sh
magpie plugin add @magpie-community/agent-openfish
```

## Use

Pick one of magpie's models or routing groups in **OpenFish**'s row on the **Agents** page (or run `magpie openfish <provider>/<model>`). Magpie writes into `~/.openfish/config.json`:

```json
{
  "provider": {
    "id": "custom",
    "baseUrl": "http://127.0.0.1:3425/v1",
    "apiKey": "magpie-openfish",
    "model": "<provider>/<model>",
    "utilityModel": "<provider>/<model>",
    "vision": true,
    "keys": { "custom@127.0.0.1:3425": "magpie-openfish" },
    "activeProfile": null,
    "utilityProfile": null,
    "headers": null
  }
}
```

OpenFish's `custom` preset is its generic OpenAI-compatible provider. Magpie sets `provider.id` to `custom`, its `baseUrl` to the gateway's `/v1`, `apiKey` to the agent's own gateway key (`magpie-openfish`), and both `provider.model` and `provider.utilityModel` to the picked model so background and utility calls also go through magpie. The key slot OpenFish's own `keySlot("custom", baseUrl)` computes is kept in `provider.keys` beside any other host's keys, without replacing them.

`provider.vision` follows the picked model's image modality when magpie knows it. Any saved `activeProfile`/`utilityProfile` and the previous provider's custom `headers` are cleared to `null` while connected, so a stale profile or header cannot override the custom provider; magpie stashes what each field held before and restores it on disconnect. All other OpenFish settings stay as they are.

Restart running OpenFish after choosing a model or disconnecting: OpenFish reads `config.json` when it starts. Changing the model in magpie updates both `model` and `utilityModel` in place.

## Notes and limits

- Detection is the default data folder `~/.openfish` and its `config.json`; OpenFish has no global CLI command in `package.json`. Magpie's agent plugin path is resolved statically, so an `OPENFISH_HOME` outside `~/.openfish` is not followed by this plugin yet.
- Per-pet providers saved in OpenFish's `pet.json` take precedence over the shared `config.json` provider and are left untouched.
- `provider.keys`, `provider.model` and `provider.utilityModel` are the only provider fields magpie owns while connected; switching OpenFish off, or picking OpenFish's own model again, restores the prior provider values.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
