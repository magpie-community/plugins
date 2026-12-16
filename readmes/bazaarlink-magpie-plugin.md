# BazaarLink plugin for magpie

Provider plugin that puts [BazaarLink](https://bazaarlink.ai) into
[magpie](https://usemagpie.ai) and [OpenCode](https://opencode.ai): sign in
with your API key, pick from the live model list, and see your balance and
each key's spend on the account card. Provider id: `bazaarlink`.

Maintained by BazaarLink.

## Screenshots

Taken in magpie against a made-up account: the keys, balances and usage are sample data, not anyone's real account.

| | Light | Dark |
|---|---|---|
| Providers | ![Providers, light](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/providers-light.png) | ![Providers, dark](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/providers-dark.png) |
| Keys and models | ![Keys and models, light](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/models-light.png) | ![Keys and models, dark](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/models-dark.png) |
| Usage | ![Usage, light](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/usage-light.png) | ![Usage, dark](https://raw.githubusercontent.com/Bazaarlinkorg/magpie-plugin-bazaarlink/main/docs/screenshots/usage-dark.png) |

## What it shows

- **Default models**: magpie turns on the first 24 models of a list until
  you pick. The list starts with the uncensored models, then the newest of
  each major maker in turn; every other model is one click away.
- **Models**, live from
  [`/api/v1/models`](https://api.bazaarlink.ai/api/v1/models): context
  window, output limit, price per million tokens (input, output, cache read
  and write), image input, and reasoning with the effort levels each model
  declares (`none` is the off switch where a model has one).
- **Balance**: your remaining USD balance from `/api/v1/credits`. magpie
  reads it as a wallet, so an empty balance counts as used up and magpie can
  move on to your next provider.
- **This key**: today's and this month's spend and request count for the key
  you signed in with, from `/api/v1/key`. An organization management key
  shows the organization's spend instead.
- **Key limit**: if the key has a spend limit, the share of it used and when
  it resets (UTC day, Monday-to-Monday week or calendar month).
- **Monthly billing**: for organizations billed monthly, the period's spend
  against the credit line, and when the period ends.

## Install

In magpie's Plugins tab, search for **BazaarLink**. Or:

```sh
magpie plugin add bazaarlink-magpie-plugin
magpie plugin login bazaarlink
```

OpenCode, in `opencode.json`:

```json
{ "plugin": ["bazaarlink-magpie-plugin"] }
```

then `opencode auth login`.

## Sign in

Create a key at [bazaarlink.ai/keys](https://bazaarlink.ai/keys) and paste it
(keys start with `sk-bl-`). The plugin checks it against `/api/v1/key`.
magpie keeps the key; the plugin stores nothing else, and never creates keys,
changes limits or spends credit on its own.

## Provider

- Base URL: `https://api.bazaarlink.ai/api/v1`
- SDK: `@ai-sdk/openai-compatible` (Chat Completions)
- Models: fetched live; if the list can't be read, the models magpie already
  has are kept.

## No balance on the card?

magpie reads a plugin's account card along with subscription sign-ins. With
account discovery off (Settings, or `MAGPIE_NO_ACCOUNTS=1` in magpie's
environment) it reads none of them, so the card stays empty and
`magpie quota` prints nothing, while models and requests keep working. Turn
discovery back on to see the balance.

## Development

```sh
npm test              # unit tests, no network: fetch is stubbed, no real key is used
npm run check:public  # release gate: no keys, internal hosts or private terms
npm run pack:check    # the gate, then what npm would publish
MAGPIE=/path/to/magpie-cli npm run test:magpie   # a real magpie, sandbox HOME, mock API, fake key
```

Try it in a sandbox HOME before publishing:

```sh
magpie plugin add ./
magpie plugin
```

## License

[MIT](./LICENSE)

---

## 中文說明

BazaarLink 官方維護的 magpie／OpenCode 外掛：貼上 `sk-bl-` 金鑰登入，即時讀取模型清單（上下文長度、價格、是否支援圖片與推理），帳號卡片顯示美元餘額與每把金鑰今日／本月的用量；金鑰有設花費上限時，另顯示上限用了多少與重置時間。
