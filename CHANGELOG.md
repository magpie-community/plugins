# Changelog

Changes by semantic version, newest first. `latency-aware/pace` is part of the contract: a group's
`routing=` names it, so a change that moves it takes a minor bump while the package is at 0.x, and a
note here.

## 0.6.0

- Add: the routing's decisions can be seen, not only grepped. The package gains a host part (a Bun
  module, `service.mjs`) that serves a read-only page on `http://127.0.0.1:3488/`: the sessions the
  routing touched, the seat each request went to, and how often a conversation changed seats. It
  reads magpie's own records over HTTP — `GET /v1/magpie/trace` (which groups route with the plugin,
  and the order it weighed; the last 60 requests) and `GET /v1/magpie/usage/requests` (the day's
  ledger: the answering seat, the time to the first token, the session). It parses no log and writes
  nothing. Bilingual, refreshes every 30 s, and links back to the settings page. The settings page
  links to it, since a page's frame has no network and can read no routing decision.
- Change: the order line still separates a seat's key from its weight with `=` and marks a slow seat
  with a trailing `*`, and is still written every `exportMs` (and on every request with `debug`), for
  `grep`; it is no longer what the page reads.
- Change: the package's entry file is `service.mjs` (was `index.mjs`).

## 0.5.0

- Add: `prefer` (`fast` by default, or `pace`). With `pace` the speed side is off: the pool is
  ordered by allowance alone and nothing is demoted. The panel has the same switch, and turns the
  two numbers and the presets off with it.
- Add: one readable line in the log every `exportMs` once a seat has been measured
  (`latency-aware order: officeace 0.9s > trae-cn 3.2s > loomy 21.9s slow`), so the order can be seen
  without `debug`. A page cannot read a routing's state.

## 0.4.0

- Add: a settings panel in magpie's sidebar (Plugins › Latency-Aware Pace). It edits the same options
  through the page bridge: three presets that fill the cutoff numbers, a debug switch, and a seeds
  box. It reads the cutoff numbers back as a sentence, follows the host language, keeps keys it
  does not show, carries the package icon, and comes with a test that runs it against a stand-in
  bridge.
- The routing itself is unchanged.

## 0.3.0

Renamed before the first release. The package is `@magpie-community/middleware-latency-aware`, the
directory `packages/latency-aware/`, the route id `latency-aware/pace`: the namespace now says what
the plugin adds, the routing name says what orders the pool, and neither repeats the other. Nothing
was published under the old `quota-speed/pace-speed`, so no user is affected; a group that still
names it runs in its listed order until it is set again with one `magpie group set`. The reasoning,
the other names weighed and the migration cost are in
[`docs/latency-aware-命名评估.md`](docs/latency-aware-命名评估.md).

The README now opens with what the plugin adds over `pace` and `fast`, and says when not to use it.
The log lines follow the name (`latency-aware seeds: {...}` and the `debug` prefix).

## 0.2.0

Laid out for the community, and fixed what kept a nine-seat group slow. The attribution, the
measurements and the commands to re-check them are in
[`docs/latency-aware-慢供应商未被降级归因.md`](docs/latency-aware-慢供应商未被降级归因.md).

- A seat with no sample keeps the pool's order instead of competing on pace. Pace is highest on the
  seat nothing can use, so the slowest seat sorted first after every reload, and magpie's affinity
  then kept each conversation that started on it there.
- A seat measured slow now also goes behind seats not measured yet, not only behind measured-fast
  ones.
- `factor` 3 to 2 and `slowMs` 30000 to 15000, so a 7.1 s seat against a 2.9 s best no longer counts
  as fast.
- `seeds` is an accelerator now rather than a requirement.
- `debug` logs the order with each seat's median and group.
- Tests moved from `node --test` to `strategies.json` run through `checkStrategies()`, and the
  package fields follow `packages/reserve/`.

## 0.1.1

- Seats are matched by their real key (`provider`, `provider#KeyID`, `provider@account`), rebuilt
  from the usage row's `provider`, `providerKeyId` and `providerAccount`. Matching on `provider` alone
  found nothing for an account or a multi-key provider, so a group of signed-in accounts was never
  reordered by measured speed.
- `seeds` added: a baseline for seats with no fresh sample, and the line the plugin logs every
  `exportMs` saying what to put in it.
- A bare provider seat collects its accounts' and keys' samples.

## 0.1.0

- First release: the `quota-speed/pace-speed` routing, quota pace ordering with demotion by measured
  time to first token.
- MIT, `node --test` suite, standard gateway middleware manifest.