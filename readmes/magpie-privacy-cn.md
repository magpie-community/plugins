# Silencer · magpie-privacy-cn

[中文配置指南](https://github.com/liuarui/magpie-privacy-cn/blob/main/README.zh-CN.md) · [Changelog](CHANGELOG.md) · [npm](https://www.npmjs.com/package/magpie-privacy-cn)

Install this [Magpie](https://github.com/yetone/magpie) privacy plugin to hide sensitive text before it reaches AI. It masks IDs, phone numbers, verification codes, API keys, crypto wallets, private keys and mnemonic phrases. Enable the categories you need in **Settings → Privacy**. The detector runs offline and discards input after each scan.

## Install or update

1. In **Plugins → Discover**, search for `magpie-privacy-cn`, then install and enable it. If already installed, go to **Plugins → Installed**, check for updates and click **Update**.
2. Open **Settings → Privacy**. Turn on **Mask personal data**. For credentials, also enable **Mask secrets**.
3. Under **Silencer**, turn on individual categories such as **Resident ID number**, **Crypto wallet address** or **Crypto private key**, or use the group switch to enable all of them. Categories start off.

The detector scans prompt text and request fields for verified sensitive spans. It does not mask a prompt merely because it contains words such as “wallet”, “private key” or “system prompt”; an address, key or recovery phrase must match a strict format and the required context.

With [Magpie v0.1.6690 or later](https://github.com/yetone/magpie/issues/10262#issuecomment-7853236495) and plugin v0.2.0 or later, you can keep your local model and skip path setup. Turn on your categories even if you used the older model. If Discover shows no results, run `magpie plugin add magpie-privacy-cn`.

## Verify and read masking records

- **Preview** — Enable **Vehicle plate** and enter `车辆 粤B12345` in **Settings → Privacy → Try it**. The preview replaces the plate without creating a masking record.
- **Inspect a request** — Open **Insights → Masking → By request**. A row shows up to three kinds. `+N` means N more. Open the row to see each match and its source.
- **Check the source** — In Magpie v0.1.6723, **Resident ID number** appears as **ID numbers**. This count can include both built-in and plugin hits. [Track category names in masking records](https://github.com/yetone/magpie/issues/10700).
- **Find a switch** — With plugin v0.2.2 or later, search **Settings** for a code from the record. For example, `PLATE` finds **Vehicle plate** and `OTP` finds **Verification code**.

## Older Magpie releases (v0.1.4753 through v0.1.6689)

These releases load the plugin in place of the selected local model. Model filters may discard some matches.

1. Open **Settings → About → Config folder**. Navigate to `plugins/node_modules/magpie-privacy-cn/weights` and copy the folder's full path. This directory comes with the plugin.
2. Open **Plugins → Installed → Silencer → Options**. Replace the example `path` with the path you copied. Keep the double quotes, use forward slashes on Windows and click **Save**.
3. Return to **Settings → Privacy → Find with a local model**. Click the current model name, select **Silencer** and click **On**.

**Example options** (replace `path` with the full path from step 1)

```json
{
  "models": [{
    "id": "cn-v1",
    "name": "Silencer",
    "path": "/Users/alex/.config/magpie/plugins/node_modules/magpie-privacy-cn/weights",
    "minScore": 0.5
  }]
}
```

On Windows, a typical path is `C:/Users/alex/.config/magpie/plugins/node_modules/magpie-privacy-cn/weights`. If the plugin is missing from the model list, check that `path` points to an existing `weights` directory using an absolute path.

After upgrading, if the old model shows as unavailable, select another model or turn off **Find with a local model**.

## What it detects

| Category | Formats |
| --- | --- |
| Identity and business | Mainland China, Hong Kong and Taiwan IDs, travel permits, Unified Social Credit Codes |
| Contact | Landlines, non-ASCII email addresses, WeChat IDs, QQ and group numbers |
| Vehicles and devices | Mainland plates, VINs, IMEIs, ICCIDs |
| Verification and payment | One-time codes, card security codes (CVV/CVC) |
| API keys and tokens | Common GitHub, Sub2API, GitLab, npm, OpenAI, Anthropic, OpenRouter, DeepSeek, Google, Hugging Face and Stripe formats |
| Crypto wallets and keys | Checksummed Bitcoin, Litecoin, Dogecoin, Tron, XRP, Tezos, Algorand, Stellar and Bech32 addresses; contextual Ethereum/EVM, Solana, TON, Aptos, Sui, NEAR and Monero addresses; WIF, extended private keys, explicitly labelled hex keys, Stellar secret keys, Solana keypair arrays and mnemonic phrases |

Sub2API detection covers default and admin keys. For custom keys, include the field name, as in `SUB2API_API_KEY=…`. Magpie's built-in rules may also match the same key.

Crypto addresses with their own checksum can be detected without a label. Formats without a checksum, such as lowercase EVM addresses or Solana public keys, require nearby chain or wallet context to avoid false positives. Hex private keys and mnemonic phrases always require an explicit key or mnemonic label.

## Why does Magpie list seven program files?

The package contains six builds for macOS, Linux and Windows (amd64 and arm64) plus `bin/detect.exe`, a copy of the Windows x64 build. Magpie identifies each format by its file header and lists all platforms. Check the files against `bin/SHA256SUMS` and see npm provenance for the source and build.

## Development

```sh
npm test
npm run build
npm run check
npm run check:install
```

The [release workflow](.github/workflows/release.yml) builds from version tags and publishes to npm. [MIT license](LICENSE).
