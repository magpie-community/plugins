# Account Intake for Magpie

A local TXT import tool for Magpie. Its page is focused on one workflow: load a list, check its format, import the accounts, and see each result.

## Install

Run this on the Mac where Magpie is installed:

```sh
magpie plugin add github:flashclub/magpie-gpt-account-helper
```

For local development, replace the GitHub address with the repository path. Enable the plugin and open **Account Intake** from Magpie's plugin sidebar.

## Import a list

Use one account per line. The common format is:

```text
name@example.com----password----BASE32_TOTP_SECRET
```

Three or four hyphens are accepted as separators. Accounts without TOTP and rows with an access token are also accepted. TXT files are limited to 1 MiB and batches to 100 rows. Invalid lines can be edited in place or skipped.

1. Drop a TXT file onto the page or paste account rows.
2. Select **Check list** and fix any format errors.
3. Confirm that you may manage the accounts, then start the import. Set an HTTP(S) address under Connection options if a proxy is needed.

## Magpie's ChatGPT provider

After a complete login succeeds, the importer calls Magpie's account import command and adds the account to the native **ChatGPT** provider. It uses access-only mode, so the source refresh token is not handed to Magpie or rotated during import.

The helper encrypts passwords, TOTP secrets, access tokens and identity tokens on this computer. While enabled, it periodically reauthenticates accounts and syncs fresh access tokens to the ChatGPT provider. **Keep the plugin enabled for ChatGPT provider accounts to stay current.** Rows with only an access token and no identity token can still be imported into the helper's provider, but cannot be added to the native ChatGPT provider.

The helper uses Magpie's CLI to register ChatGPT accounts. If `magpie` is unavailable in the plugin process's `PATH`, expose the executable in Magpie's launch environment or set `MAGPIE_BIN` to its path. Temporary import files are owner-readable only and deleted after the command exits.

## Local data and upgrades

The encrypted vault defaults to `~/.magpie-gpt-account-helper/pool`. Set `MAGPIE_GPT_ACCOUNT_HELPER_HOME` to choose another directory. Back up the whole directory; without `master.key` the vault cannot be decrypted.

The earlier helper's `~/.config/magpie-gpt-account-helper/accounts.json` is not migrated automatically. Re-import your own TXT backup.

## License and attribution

MIT License. The import backend includes code adapted from [magpie-gptfree](https://github.com/yang0/magpie-gptfree). Upstream and third-party notices are in `gptfree/python/THIRD_PARTY.md`.
