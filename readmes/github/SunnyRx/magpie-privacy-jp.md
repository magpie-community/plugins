# magpie-privacy-jp

[日本語](README.ja.md) · [中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

An independent Japanese privacy rule pack for [Magpie](https://github.com/yetone/magpie). A small Go program reads candidate text locally and reports ranges to the gateway. No model download, API key, runtime dependency, network access, original-text log or telemetry in the detector.

## Install

Use a Magpie release with `magpie.privacyRules` support (`>=0.1.6690`).

- **Install in Magpie (recommended)**: Search for `magpie-privacy-jp` under **Plugins → Discover** and install it, or run `magpie plugin add github:SunnyRx/magpie-privacy-jp`. Prebuilt binaries for Windows, macOS and Linux are included in `bin/`.
- **Install from a ZIP or local checkout**: Extract the ZIP for your OS and CPU into a stable folder and add the folder containing `package.json` on the Plugins page, or run `magpie plugin add ./magpie-privacy-jp` from its parent directory. On Unix, run `chmod +x bin/detect` (and `bin/detect-*` if present) in the folder if your unzip tool dropped the executable bit.

Enable the plugin, masking and personal data masking under Settings → Privacy & Security. Choose the categories under **Japanese personal data**. All start off. Try `電話：０９０－１２３４－５６７８、注文番号：09012345678` with Japanese phone numbers on. This pack should flag only the telephone value. Other enabled detectors may also flag content.

In a terminal, run `printf '%s' '〒１２３－４５６７' | ./bin/detect --preview` or `'〒１２３－４５６７' | .\bin\detect.exe --preview` in PowerShell 7. Expect `〒[JP_POSTAL]`. This standalone preview tries all rules and prints everything it misses. Use synthetic data. The gateway controls the real switches, actions, placeholders and restoration.

Run `./bin/detect --version` or `.\bin\detect.exe --version` on Windows to check the detector version.

## What is detected

- `JP_MY_NUMBER` checks the final digit for an isolated 12-digit value or a 4-4-4 sequence. Explicit fields such as 個人番号 also cover 12 digits with a transcription error.
- `JP_PHONE` covers common domestic and +81 formats, mobile, fixed, IP and selected service numbers. Unformatted domestic landlines need a label. `JP_POSTAL` accepts labelled or 〒 codes, or hyphenated 3-4 digits when standalone or in Japanese address context.
- `JP_ADDRESS` uses address fields or structured Japanese addresses with block numbers. `JP_NAME` requires explicit name or reading fields. `JP_PLATE` requires region, three-character class, kana and serial. Unusual addresses, buildings, nonstandard names and old plates can be missed.
- `JP_BANK` covers labelled bank details and selected Japan Post account pairs. `JP_OTP` finds 4–8 digit verification codes with relevant context. `JP_HEALTH` handles selected labelled Japanese health insurance fields.
- `JP_RESIDENCE` recognizes the two-letter, eight-digit, two-letter shape. `JP_LICENSE` and `JP_PENSION` require labelled 12- and 10-digit fields respectively.
- `JP_CORPORATE` requires a labelled 13-digit number with a valid leading check digit. `JP_INVOICE` matches T and 13 digits without assuming a corporate check for a sole proprietor.

## Data boundaries

The detector sees raw text handed to it by Magpie, including text that may belong to categories subsequently filtered out by the host. It returns the original UTF-8 byte ranges, labels and scores, with no file or network I/O for detection. There is no guarantee of immediate memory erasure. No government service is queried. A match does not establish identity or issuance. Similar identifiers can be mistaken for one another. It does not inspect files or images on its own. Missed text, bypassed requests and providers exempted from masking can receive original values. Upstream logging, training and retention policies are independent. See [Magpie masking](https://usemagpie.ai/docs/masking).

## Development

Go 1.22 or later and its standard library suffice. From the source root run these commands.

```sh
go test -count=1 -cover ./...
go vet ./...
go test ./internal/detector -run '^$' -fuzz '^FuzzRanges$' -fuzztime=10s
go run ./scripts/build
```

`go run ./scripts/build` disables module fetching for each target. It writes native ZIPs for Windows, macOS and Linux on amd64 and arm64, a source archive (`*-source.zip`) and a universal npm-layout `.tgz` to `dist/`. `dist/SHA256SUMS` lists the checksums of all archives. Inside the tarball, `bin/SHA256SUMS` lists the checksums of the POSIX launcher and the bundled binaries, including the Windows x64 executable. For native Windows ARM64 use the dedicated ZIP. The source directory becomes locally loadable after the build. The CI workflow tests the code and builds artifacts without publishing. The tag-triggered release workflow publishes GitHub Releases and npm packages.

To reproduce the host smoke test with PowerShell 7 on Windows, supply a trusted Magpie CLI executable to `./scripts/smoke-magpie.ps1 -Magpie <path-to-magpie.exe> -CheckSwitches`. Use `-Plugin <extracted-folder>` for a release build. The script runs a fresh portable copy with temporary configuration and loopback ports. It calls Magpie's local preview with synthetic data for all 14 categories, then tests phone-only and all-off configurations. It never configures a model provider or calls a model. Magpie itself may attempt its own routine startup network requests. The script removes its own temporary directory on exit.

The launcher speaks the [Magpie privacy helper protocol](https://github.com/yetone/magpie/blob/main/internal/pii/serve.go). A JSON greeting precedes little-endian request and reply frames. All spans are half-open UTF-8 byte offsets. Up to 1,024 texts, 1 MiB per text, 4 MiB of text and 65,536 spans per frame. Standalone preview accepts 1 MiB. Malformed input yields a generic failure with no original text. The host decides what happens on failure. See the [plugin runtime contract](https://github.com/yetone/magpie/blob/main/docs/subsystems/plugin-runtime.md).

## Format references

- [My Number check digit, Article 5 (e-Gov)](https://laws.e-gov.go.jp/law/426M60000008085#Mp-Ch_2-Se_1-At_5) and [Digital Agency FAQ](https://www.digital.go.jp/policies/mynumber_faq_01)
- [MIC numbering plan](https://www.soumu.go.jp/main_sosiki/joho_tsusin/top/tel_number/index.html) and [international dialling](https://www.soumu.go.jp/main_sosiki/joho_tsusin/top/tel_number/q_and_a.html)
- [National Tax Agency corporate number](https://www.houjin-bangou.nta.go.jp/shitsumon/shosai.html?selQaId=00007) and [invoice registration](https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/qa/01-04.pdf)
- [Driving licence format](https://www.npa.go.jp/laws/notification/menkyo20250310_76.pdf), [Japan Pension Service](https://www.nenkin.go.jp/section/faq/seidozenpan/kisoban/kisonenkinbango/20140807-02.html) and [Japan Post Bank](https://www.jp-bank.japanpost.jp/kojin/sokin/koza/kj_sk_kz_furikomi_ksk.html)

MIT License. Independent implementation of the Magpie interface.
