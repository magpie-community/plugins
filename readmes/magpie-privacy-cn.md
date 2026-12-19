# Silencer · magpie-privacy-cn

[中文配置指南](https://github.com/liuarui/magpie-privacy-cn/blob/main/README.zh-CN.md) · [npm](https://www.npmjs.com/package/magpie-privacy-cn)

An offline [Magpie](https://github.com/yetone/magpie) plugin that identifies Chinese IDs, vehicle plates, verification codes and API keys. It discards input after each scan.

## Install or update

1. In **Plugins → Discover**, search for `magpie-privacy-cn`, then install and enable **Silencer**. If already installed, go to **Plugins → Installed**, check for updates and click **Update**.
2. Open **Settings → Privacy**. Turn on **Mask personal data**. For credentials, also enable **Mask secrets**.
3. Look for a **Silencer** group under **Mask personal data**. **If absent, use A. If visible, use B.**

If the plugin is missing from Discover, install it with `magpie plugin add magpie-privacy-cn`.

### A · Before rule packs ship, select the local model

Magpie v0.1.4753 and later support local model plugins. Selecting this plugin replaces the current local model.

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

### B · After rule packs ship, use the switches

Once you upgrade **Magpie** to a build with [privacyRules](https://github.com/yetone/magpie/issues/10262), skip the path setup in A. Under **Settings → Privacy → Mask personal data**, choose one option.

- Turn on **Silencer** to enable all rules.
- Turn on individual switches such as **Vehicle plate** or **API keys and tokens** to enable just those rules.

**Upgrading from A?** Enable your categories manually. If the old model shows as unavailable, select another model or turn off **Find with a local model**.

## Verify

Under **Settings → Privacy → Try it**, enter `车辆 粤B12345`. The preview should replace the plate. In B, enable **Vehicle plate** first. To check that masking stops, try a fresh plate because Magpie may remember earlier values.

## What it detects

| Category | Formats |
| --- | --- |
| Identity and business | Mainland China, Hong Kong and Taiwan IDs, travel permits, Unified Social Credit Codes |
| Contact | Landlines, non-ASCII email addresses, WeChat IDs, QQ and group numbers |
| Vehicles and devices | Mainland plates, VINs, IMEIs, ICCIDs |
| Verification and payment | One-time codes, card security codes (CVV/CVC) |
| API keys and tokens | Common GitHub, Sub2API, GitLab, npm, OpenAI, Anthropic, OpenRouter, DeepSeek, Google, Hugging Face and Stripe formats |

Sub2API detection covers default and admin keys. For custom keys, include the field name, as in `SUB2API_API_KEY=…`. Magpie's built-in rules may also match the same key. In A, Magpie's model filters can discard some matches.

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
