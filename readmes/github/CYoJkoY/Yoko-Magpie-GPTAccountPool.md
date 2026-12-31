# GPTFree Account Manager

GPTFree Account Manager is a Magpie plugin for organizing account records and reviewing usage statistics on your computer. It keeps a separate, encrypted registry. **Changes to the registry never affect the source account pool or the accounts themselves.**

## Install in Magpie

Open **Plugins > Discover** in Magpie, paste the repository URL below, and install the plugin:

```text
https://github.com/CYoJkoY/Yoko-Magpie-GPTAccountPool
```

Open the GPTFree account management page in Magpie to get started. The plugin interface is currently in Chinese.

## Run locally

With Node.js 20 or later installed, run this command from the repository root:

```text
npm start
```

Open `http://127.0.0.1:37991/ui` in your browser. The server listens only on the loopback address. Set `PORT` before starting the standalone server to use a different port.

## Manage account records

- **Add records.** Enter one email address per line or import addresses and groups from a local GPTFree v1 account pool you are authorized to manage.
- **Find records.** Search by masked email address, account number, tag, or note. Filter by group, tag, or health status and sort by health score, image quota, or date.
- **Organize records.** Edit tags and notes, move records between groups, or pause and resume them in bulk. To remove a record, pause it first and confirm removal.
- **Review usage.** View image quotas, successful and failed calls, and health scores based on locally available statistics. These figures are not live checks of account availability.
- **Review changes.** The local audit log retains up to 200 recent actions. It records the action type and number of affected records without storing email addresses, tags, or notes.

The registry holds up to 1,000 records. You can enter up to 500 addresses at a time. Local sync runs only when you request it. It reads `pool.enc.json` with the matching `master.key` and imports only email addresses and group assignments for new records. It never writes to the source files. Both import methods check every address before saving. If any address is invalid, the entire batch is rejected.

The plugin does not sign in to accounts, refresh quotas remotely, send model requests, switch accounts automatically, or bypass verification.

## Local storage and security

By default, the plugin stores its data in `.magpie-gptfree` under your home directory. To change the location, set `MAGPIE_GPTFREE_HOME` before starting the plugin.

| File | Purpose |
| --- | --- |
| `manager.enc.json` | Email addresses, groups, tags, and notes encrypted with AES-256-GCM. |
| `manager.key` | The local key required to decrypt the registry. |
| `account-audit.jsonl` | A plaintext log of recent actions. |
| `pool-stats.json` | Optional statistics that the plugin reads but does not modify or encrypt. |

**Back up both the registry and its matching key.** Without the key, you cannot recover the registry. Restrict access to the data directory and backups. Never put passwords, verification codes, or tokens in tags, notes, the repository, or public backups.

The local API masks email addresses, checks request origins, and limits request body size. The server keeps page session keys in memory only.

### If a file cannot be read

- **Registry (8 MiB) or source pool (32 MiB):** Check the file size and matching key. If the registry cannot be read, the dashboard clears the previous list and disables edits until you refresh successfully. A failed sync leaves the registry unchanged.
- **Statistics (8 MiB):** The dashboard still shows your records. If only some entries are invalid, it shows the remaining statistics. Repair the file and refresh to update the figures.
- **Audit log (256 KiB):** If a save succeeds but logging fails, the dashboard warns you. Do not repeat the action. Check directory permissions and archive an oversized log before the next edit.

## Development and verification

```text
npm run check
npm test
npm run bench
npm pack --dry-run
```

`npm run bench` creates temporary datasets of 100 and 1,000 synthetic accounts. It reports median (p50) and 95th-percentile (p95) latency for snapshots, API reads, and bulk updates.

In one same-machine comparison, median snapshot latency for 1,000 unchanged records fell from 7.231 ms to about 0.018 ms (roughly 404x faster). HTTP reads were about 3.5x faster at that size. With 100 records, cached snapshots were about 57x faster. These results depend on the hardware, runtime, and storage. They do not imply similar gains for cold starts or disk writes.

## License

GPTFree Account Manager is available under the [MIT License](LICENSE).
