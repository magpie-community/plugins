# One-click check-in / 一键签到

A page in Magpie's window that claims the daily free credits every signed-in
account offers, in one click, and says what happened to each account.

Magpie already ships `magpie accounts checkin`, but only on the command line.
This plugin runs that same official command and turns its JSON into a page:
what was claimed now, what was already claimed today, what needs a captcha or
the vendor's own client, and what cannot take part. It adds no new check-in
protocol, reads no sign-in credentials and bypasses no verification.

## Install

```sh
magpie plugin add @magpie-community/page-one-click-checkin
```

Then open **插件 → 一键签到** in Magpie's sidebar, or right-click a provider on
the **供应商** page and choose **一键签到全部账号**; the menu entry opens the page
and starts a run.

The same plugin is maintained at
[TheFold060629/magpie-one-click-checkin](https://github.com/TheFold060629/magpie-one-click-checkin),
where its tests live.

## What it does

- Runs `magpie accounts checkin --json` once, for every signed-in account of
  every provider that offers a check-in.
- Groups the result by provider and shows the amount credited today, plus
  **本次领取 / 今日已签 / 需要处理 / 暂时不可参与** per account.
- Treats an empty list, a truncated reply, or a malformed entry as a failure,
  never as success. The local service re-derives success instead of trusting
  the runner's flag.
- A click during a run is queued: when the current run finishes, the plugin runs
  again with the providers and accounts present at that moment. There is no
  cached result and no cooldown, so adding or removing a provider or account is
  picked up by the next click.
- Hides yesterday's result after midnight, Shanghai time.

## What it never does

- It does not read, store or upload tokens, cookies or `plugin-auth.json`.
- It does not call a vendor's API directly; all check-ins go through Magpie's
  own command.
- It does not retry in a loop or bypass a captcha.
- Its local service listens on `127.0.0.1` only, with a random token per start.

## Where the button lives

Magpie `0.1.5460` lets a plugin add a menu item to a provider row (`provider`)
and to an agent row (`agent`), and a panel to `agents`, `usage`, `settings` or
`provider`. The **供应商** page itself cannot be replaced, has no top toolbar
slot, and a plugin page runs in a `sandbox="allow-scripts"` iframe, so no plugin
can inject a native button into that page's header. This plugin therefore uses
the official provider row menu and also declares `checkin-all-toolbar`
(`menu: "provider-toolbar"`) for a future upstream slot; the current Magpie
ignores it.

## Requirements

- Magpie `>= 0.1.5452` (verified on `0.1.5460`).
- At least one signed-in account whose provider offers a check-in.

## License

MIT
