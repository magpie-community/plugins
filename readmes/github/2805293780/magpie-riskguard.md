# RiskGuard for Magpie

A conservative Magpie gateway middleware that reduces repeated failures by temporarily
skipping subscription accounts after observed 401/403/429 responses.

## What it does

- Observes normalized response status codes exposed by Magpie middleware (`ctx.status`).
- Temporarily skips the same opaque subscription account on later routing attempts.
- Uses Magpie's `onAccount` hook; it does not need credentials or account identifiers.
- Keeps state in memory only. Restarting/reloading the middleware clears cooldowns.
- Does not retry a request, rotate identities, spoof clients, bypass CAPTCHA, or evade provider restrictions.

## Important limitations

1. The middleware only sees what Magpie exposes to middleware. It cannot inspect arbitrary
   upstream response headers or provider-private risk signals.
2. The current MVP relies on `onResponse`; verify on your Magpie build whether the relevant
   error statuses are surfaced there, especially for streaming requests.
3. `onAccount` applies to subscription accounts. API-key requests do not call that hook.
4. A 403 may mean policy denial rather than account lockout. This MVP pauses the account
   temporarily as a protective measure; check the provider's official account status.
5. It does not guarantee prevention of upstream risk controls or restore a restricted account.

## Install / publish

- Put these files at the root of a public GitHub repository.
- Add the GitHub repository topic: `magpie-plugin`.
- In Magpie: Plugins → Discover → GitHub unofficial plugins, search for `magpie-riskguard`.
- The package is a middleware-only package; it is not a provider adapter and does not log in to WordBuddy.
- After installation, configure its options in Magpie's plugin settings if supported by your build.

## Suggested first test

Use a test provider/account, not the account containing valuable credits. Confirm that:
- the middleware loads without errors;
- a normal successful response leaves the account usable;
- a simulated 429/403/401 is surfaced as `ctx.status`;
- a subsequent routing attempt skips only the affected subscription account.

## Compatibility

Written against the Magpie plugin documentation at https://usemagpie.ai/docs/zh/plugins.
Android ports may bundle a different Magpie kernel; successful marketplace discovery does not
by itself prove every hook behaves identically. Test on the target Android build before relying on it.
