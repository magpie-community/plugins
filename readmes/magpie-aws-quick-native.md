# magpie-aws-quick-native

An independent magpie plugin that lets Amazon Quick call the client's tools
natively on a browser-login session. It is layered on the published
[magpie-aws-quick](https://github.com/httpdone/magpie-aws-quick) package as a
dependency: sign-in, accounts, usage and the text-convention fallback all stay
upstream's. This project owns only the native bridge, so upstream updates can
never overwrite it.

## Why

Quick's protocol has no channel for tools the caller executes. The upstream
plugin renders tool specs into the message text and parses a JSON convention
out of the reply. Two problems follow on real agent clients (Codex, Claude
Code): Quick reads the client's instruction files as a prompt injection and
refuses, and the text convention is fragile under large tool catalogs.

The bridge instead registers a virtual QuickWay device whose tools are the
client's OpenAI tools, connects a socket as that device, and lets Quick call
them natively. The client's instruction files and environment block are lifted
into the application instruction channel; each new thread loads the device
skill in a short priming turn before the user's words are sent; the working
directory is repeated in every turn's text; the tool-name mapping is kept
inside the frame budget.

The priming turn is a real model turn: it costs quota on every new thread
regardless of the language you write in (its short instruction is in Chinese;
the reply is discarded). Set env `NATIVE_PRIME=0` to skip it — the request
then carries the first-step note in its own text instead, which also works
but leaves the load decision to the request turn.

## Vendor-facing identity

- Nothing sent to Amazon names the gateway. The device is registered under a
  neutral name (`QuickWay Client 1` … `QuickWay Client 4`), and the routing
  text refers to it by that name and id only.
- The client identity (surfaceType / appVersion) is read from the installed
  upstream plugin's source at load time, so this bridge presents the same
  desktop client as the pinned upstream dependency on the same OAuth session.
  The dependency is pinned to an exact version, so the identity moves when
  this package bumps that dependency — both paths then use the same copy.
  The upstream `surfaceType` / `appVersion` options are honoured here too.
- Device ids are deterministic per host and slot (at most four), built from
  the session store's per-host random `device_id`: two hosts on one account
  never compute the same ids. putOutpost upserts by id, so a gateway restart
  re-registers the same devices instead of accumulating new registrations on
  the account, and a slot is only reused once its unregister has settled.

## How it hooks in

- Provider id stays `aws-quick`. Accounts signed in through upstream are used
  as they are; there is no second sign-in.
- The plugin runs upstream's own loader and wraps the fetch it returns.
  Requests with client tools on a browser-login session go to the bridge;
  everything else (images, no tools, non-direct sessions, bridge setup
  failures) goes to upstream's fetch unchanged.
- When two plugins name one provider id, the magpie host runs one: the later
  loaded wins, or the user's pick (`prefer` in plugins.json). Removing this
  plugin hands serving back to upstream untouched.

## Reliability

Regression-tested (`npm test`, 46 checks; also green under `bun test`):

- The package loaded the way the host loads it (plugin export, auth.loader,
  the returned fetch) registers a device and answers with a native response
  id — a text-convention fallback cannot pass this test.

- No vendor-bound request (device registration, socket URL, any frame) names
  the gateway; surface and app version on the wire equal the pinned
  upstream's values, and the identity reader follows a bumped constant.
- Two hosts on one account register different device ids; a restarted host
  with the same per-host device_id reuses its ids; a slot is only reused
  after its unregister settles (vendor-side registry replayed in order).
- The surfaceType / appVersion options reach every vendor-bound frame.
- qbs calls go through the injected fetch (`fetchImpl`), like upstream's.
- A thread abandoned because the tool set changed releases its device at once.
- A new thread never fails for capacity while older threads only wait for
  tool results.
- Post-turn bookkeeping (session entries, logging) can never fail a completed
  turn or leak its device.
- Device registration retries transport-level failures (connection reset).
- Device registration plus priming is serialized per bridge, so concurrent
  clients on one account cannot corrupt each other's loaded skill.

Verified end to end with real Codex and real Claude Code runs (file reads and
edits through client tools), including concurrent runs of both clients.

## Install (magpie)

Add the package to the magpie plugins directory (path or tarball), restart the
gateway. Options: `nativeTools: false` or env `AWS_QUICK_NATIVE=0` disables the
bridge and passes everything upstream.

## Isolated testing

`serve-isolated.mjs` runs a standalone proxy on port 8742 with a private copy
of the browser-login session (`QUICK_SESSION_DIR`), exposing Chat Completions,
Anthropic Messages (Claude Code) and Responses (Codex) endpoints. It never
touches the installed plugin or the production session file.

```
QUICK_SESSION_DIR=/path/to/copied-session-dir PORT=8742 node serve-isolated.mjs
```

## License

MIT. The upstream dependency is MIT as well.