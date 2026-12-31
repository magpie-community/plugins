# GPTFree Account Manager

GPTFree Account Manager is a Magpie plugin for organizing account records and reviewing usage statistics on your computer. It keeps a separate, encrypted registry. **Changes to the registry never affect the source account pool or the accounts themselves.**

## Install in Magpie

Open **Plugins > Discover** in Magpie, paste the repository URL below, and install the plugin:

```text
https://github.com/CYoJkoY/Yoko-Magpie-GPTAccountPool
```

Open the GPTFree account management page in Magpie to get started. The plugin interface is currently in Chinese.

### Updates and port conflicts

**Upgrading from 1.1 or earlier?** Fully quit Magpie, including the tray app, and reopen it once. Older releases cannot respond to a handoff request. Closing the dashboard alone does not stop the old listener.

From 1.2 onward, replacement hosts under the same Magpie process and data directory coordinate through empty files in `.manager-hosts/`. Only the old dashboard listener closes; the shared host can finish other work. Changing ports starts the new listener first. If the new port is busy, the current listener stays available as long as its host is running.

- **Port in use:** Startup retries the assigned port for up to five seconds, then reports the conflict. It does not keep trying in the background or stop other programs. Close any standalone copy you started, or choose a free `port` in the plugin options and reload. Records stay in the same directory.
- **Page left open during an update:** Refresh the list to reconnect on the same port. After a port change, reopen the page from Magpie. If a save was interrupted, copy your draft before refreshing and check the current record before submitting again. Writes are never replayed automatically.

## Run locally

With Node.js 20 or later installed, run this command from the repository root:

```text
npm start
```

Open `http://127.0.0.1:37991/ui` in your browser. The server listens only on the loopback address. Set `PORT` before starting the standalone server to use a different port.

## Manage account records

- **Add records.** Drop a file onto the dashboard to preview it, or open batch import to paste a list or choose a file. You can also sync addresses and groups from a local GPTFree v1 account pool you are authorized to manage.
- **Find records.** Search by masked email address, account number, tag, or note. Filter by group, tag, health, quota freshness, and image-availability state. Sort by health score, image quota, last check, last use, or failed image calls.
- **Organize records.** Edit tags and notes, add or remove tags in bulk without replacing other account details, move records between groups, or pause and resume them in bulk. To remove a record, pause it first and confirm removal.
- **Review usage.** See remaining image credits, how many records have recent checked quotas, records needing review, and separate text- and image-call success rates. Per-account views distinguish usable, exhausted, blocked, stale, failed, unchecked, and paused states.
- **Refresh safely.** The optional 30-second background check reads this computer's local files only. It pauses while the page is hidden, a dialog is open, records are selected, or an action is in progress. When nothing has changed, it checks a snapshot identifier rather than downloading the account list again.
- **Review changes.** The local audit log retains up to 200 recent actions. It records the action type and number of affected records without storing email addresses, tags, or notes. Duplicate email entries skipped during import are counted.

### Batch import

The dialog detects the format as you type. The preview counts unique valid addresses by group, duplicates within the batch, and errors. Expand the sample to check the first five unique valid entries with masked addresses. The first valid occurrence wins. Existing records are never overwritten. Dropping a new file over a draft requires confirmation before replacement.

- **TXT:** Use one email per line or mix spaces, tabs, commas, semicolons and vertical bars. Full-width separators, bullet lists, numbered lists, `Email:` labels, `mailto:` links and angle brackets are supported. Blank lines and lines starting with `#` or `//` are ignored. If part of a line is not an address, the whole line is flagged instead of guessing the meaning of the other fields.
- **CSV or TSV:** Include an `email` header. Optional columns are `group`, `tags`, and `note`, in any order. English and Chinese headers are supported, including aliases such as `E-mail Address`, `Group Name`, `Labels` and `Remarks`. Choose one delimiter per table: comma, semicolon, vertical bar or tab. A spreadsheet `sep=;` directive is also recognized. Quote fields containing the delimiter or a newline, and double any embedded quotes.
- **Markdown:** Use a pipe table with the same headers and a divider row, such as `| --- | --- |`.
- **JSON:** Use an array of addresses or records, one record, or an object with a single array named `accounts`, `records`, `emails`, `data` or `items`.
- **JSONL / NDJSON:** Put one JSON record on each line.

```csv
email,group,tags,note
alex@example.org,normal,"work,design","Review on Friday"
lee@example.org,burner,,
```

```json
[{"email":"alex@example.org","tags":["work","design"],"note":"Review on Friday"}]
```

Blank or omitted groups use the group selected in the dialog. Each record supports up to 12 tags of 24 characters each and a 240-character note. Do not include sign-in data. Only the four fields above are supported.

Use UTF-8 or UTF-16 with a byte order mark. Each batch can contain up to 500 records. The file, decoded UTF-8 text and encoded request must each fit within 256 KiB. The registry holds up to 1,000 records.

Click a line error to select its source text. JSON arrays report item numbers instead. Row errors block saving unless you explicitly choose to skip those rows. Structural errors, such as an unclosed CSV quote, must be fixed first. Only validated records are sent to the local service, which checks the batch again before writing it. Use an authorized address list, not a file containing credentials.

### Local sync and connection

Local sync runs only when requested. It reads `pool.enc.json` with the matching `master.key` and imports only email addresses and group assignments for new records. It never writes to the source files.

While the dashboard is visible, it checks the local service after 60 seconds without a successful refresh. This keeps the page session active without reading the registry. Checks pause in the background and resume when the page becomes visible. After a temporary disconnect, checks retry at increasing intervals from 1 to 30 seconds. Writes are never replayed. If a save was interrupted, keep a copy of your draft and check the registry before submitting again. This is separate from optional statistics refresh.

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

To include the optional browser test, make `playwright` and its Chromium browser available to Node and set `TEST_DASHBOARD=1` before running `npm test`. Set `BROWSER_CHANNEL=msedge` to use an installed Edge browser instead. The test opens the entry page in a scripts-only frame and exercises the editor against a temporary registry.

`npm run bench` creates temporary datasets of 100 and 1,000 synthetic accounts. It reports median (p50) and 95th-percentile (p95) latency for snapshots, API reads, and bulk updates.

Performance measurements depend on the machine, runtime, and storage. The unchanged-snapshot HTTP check avoids returning an unchanged account list; it is not a speedup for cold starts, changed data, or disk-writing actions. Re-run the benchmark on your own system before comparing performance.

To measure dashboard search and layout, make Playwright and Chromium available to Node, then run `npm run bench:dashboard`. Set `BROWSER_CHANNEL=msedge` to use an installed Edge browser instead. The benchmark uses 1,000 synthetic records and times 180 search inputs through layout, not screen presentation or network requests.

## License

GPTFree Account Manager is available under the [MIT License](LICENSE).
