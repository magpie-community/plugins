# @magpie-community/opencode-kiro-auth

Signs in to a [Kiro](https://kiro.dev) subscription (Free, Pro, Pro+,
Power) and makes its requests, in OpenCode and in magpie. Provider id:
`kiro`.

## Signing in

Choose a sign-in method before opening the browser:

- **AWS Builder ID** opens AWS directly for a personal account.
- **IAM Identity Center (organization Start URL)** asks for the organization's
  HTTPS Start URL and AWS region (blank defaults to `us-east-1`), then opens
  that organization's AWS sign-in directly. Use the region of the directory.
- **Kiro sign-in page** retains the portal for Google, GitHub and other Kiro
  sign-in methods. Callers without prompt inputs retain this behavior.

The two direct AWS options skip the portal's first loopback callback. When
Magpie runs remotely or in Docker, sign in and authorize, then paste the
complete final `http://127.0.0.1:<port>/oauth/callback?...` address into Magpie's
Callback URL field. The page need not load on the browser's computer. Local
browsers that can reach the plugin's listener finish automatically. Direct
AWS sign-in still uses authorization code + PKCE, not device authorization.

In magpie, each way, question and choice shows in the window's language
(Chinese, Traditional Chinese, Japanese, German): `labels`, `messages` and
`hints` beside the English, which OpenCode shows. A Kiro subscription in
magpie opens the question above first; its other ways, the API key among
them, are under "Other ways to sign in…".


- **Kiro (Google, GitHub, AWS Builder ID, IAM Identity Center)**: the Kiro
  IDE's own sign-in.
  - Kiro's page (`app.kiro.dev/signin`) sends the browser back to one of
    the ports the IDE listens on (3128, 4649, 6588, 8008, 9091, 49153,
    50153–53153) on `127.0.0.1`. While the IDE is signing in, those ports
    may be busy.
  - Google and GitHub come back with a code. Kiro's auth service trades it
    for tokens.
  - Builder ID and Identity Center come back with an AWS sign-in URL and
    region. The plugin registers a client with AWS's OIDC service, sends
    the browser to AWS, and trades the code AWS returns.
  - The account is named by the email Kiro has for it (`Get-Usage-Limits`)
    and the way it was signed in to: `email (Google)`, `email (GitHub)`,
    `email (Builder ID)`, `email (IAM Identity Center)`, `email
    (Internal)`. Its plan is read from the same call, and its usage names
    it the same way.
  - Kiro keeps a Google, a GitHub, a Builder ID and an Identity Center
    sign-in of one email as different accounts. The sign-in carries a `uid`
    (`google`, `github`, `builderid`, `enterprise`), so magpie keeps each one
    beside the others, and a sign-in again the same way replaces only its
    own account. An account signed in before 0.1.13 is given its `uid`,
    and one named by its bare email before 0.1.14 its name, on its first
    request, model listing, usage read or renewal. Until then, a sign-in
    again the same way goes beside it rather than replacing it: magpie
    matches a sign-in by its name, and the plugin can't see the other
    accounts to match it by `uid`.
  - A company's own identity provider (`external_idp`) is not offered as a
    browser sign-in here. Sign in with `kiro-cli login` or the Kiro IDE and
    use the next method instead; its management calls carry
    `TokenType: EXTERNAL_IDP`.
  - magpie renews the sign-in ahead of its end. A renewal that fails (Kiro
    unreachable, a 5xx) isn't tried again on every pass: the next waits a
    minute, then twice as long each time, up to an hour, and the failure
    reaches magpie's log once. A refresh token Kiro refused (400, 401, 403)
    marks the account for a new sign-in and isn't tried again until it has
    one. A renewal that works, or a request's own refresh, starts the count
    again.
- **Kiro CLI's or Kiro IDE's sign-in**: uses the account kiro-cli is signed
  in to, or else the Kiro IDE's. Nothing is copied. It is read each time
  from where they keep it:
  - kiro-cli: its SQLite database's `auth_kv` table.
    - macOS: `~/Library/Application Support/kiro-cli/data.sqlite3`
    - Linux: `~/.local/share/kiro-cli/data.sqlite3`
    - Windows: `%APPDATA%\kiro-cli\data.sqlite3`
  - The IDE: `~/.aws/sso/cache/kiro-auth-token.json`.

  kiro-cli refreshes its own token first (`kiro-cli debug refresh-auth-token`).
  A token the plugin refreshes itself is written back, so kiro-cli and the
  IDE go on with it. An external-IdP sign-in read from either source sends
  the control-plane `TokenType` that Kiro's own clients send, and is
  renewed by the company's identity provider itself (its token endpoint,
  client ID and the scopes it granted), not by Kiro.
- **Kiro API key (`ksk_…`)**: sent with `tokentype: API_KEY`, as kiro-cli
  sends it. `GetProfile` is asked in us-east-1, then eu-central-1, for the
  region the key's profile is in; a key it finds none for is used in
  us-east-1, as kiro-cli uses it. Its models are listed with the control
  plane's `ListAvailableModels` and its credits with `GetUsageLimits`, and
  no profile is named in its calls, as kiro-cli names none.
- **Import accounts from a file** (magpie only, `auth.import`): a JSON file,
  or JSON pasted in, of sign-ins made elsewhere, one account or a list:

  ```json
  [
    { "email": "user@gmail.com", "refreshToken": "…", "provider": "Google" },
    { "refreshToken": "…", "provider": "Github" },
    { "refreshToken": "…", "clientId": "…", "clientSecret": "…", "provider": "BuilderId" },
    { "refreshToken": "…", "clientId": "…", "clientSecret": "…", "provider": "Enterprise", "region": "eu-central-1" }
  ]
  ```

  - `provider` is the way it was signed in to: `Google` and `Github` are
    renewed through Kiro's auth service in us-east-1; `BuilderId` and
    `Enterprise` (IAM Identity Center) through AWS's OIDC in `region`
    (blank: us-east-1), with the `clientId` and `clientSecret` registered
    for it. With no `provider`, `authMethod` (`social`, `IdC`) or `auth`
    (`Social`, `IdC`) says it, and else a sign-in with a client is AWS's.
  - Also read: Kiro Account Manager's export (`{ accounts: [{ email,
    provider, credentials: { refreshToken, … } }] }`), kiro2api's
    `KIRO_AUTH_TOKEN` list, the Kiro IDE's `kiro-auth-token.json` (choose its
    `<clientIdHash>.json` with it for a Builder ID or Identity Center
    sign-in), kiro-cli's tokens (`access_token`, `refresh_token`, …; one with
    a `start_url` or `scopes` is AWS's, renewed with the
    `kirocli:odic:device-registration` client chosen with it) and this
    plugin's own entries in `plugin-auth.json` or OpenCode's `auth.json`.
    Other providers' entries there (keys not `kiro` or `kiro#…`) are passed
    over, so none of their tokens is sent to Kiro.
  - Each sign-in is renewed first unless its access token has more than 2
    minutes left (`accessToken` with `expiresAt`), as the Kiro IDE renews
    it. Kiro may give a new refresh token and stop taking the old one, so
    the tool the file came from may have to sign in again.
  - It is named by the email Kiro has for it (the file's `email` when Kiro
    names none) and kept exactly as a browser sign-in of that way: `email
    (Google)`, with its `uid`, region, profile ARN and plan. One with no
    email either is `Kiro account <8 hex>`, from its file's token, so two
    such stay two accounts. Importing an account signed in already replaces
    it.
  - A file's `profileArn` is kept only in the shape Kiro gives one
    (`arn:aws:codewhisperer:<region>:<12 digits>:profile/<id>`); any other
    is dropped and Kiro is asked for the profile. As for every sign-in
    (the IDE's file, kiro-cli's, a saved one), the API's region is taken
    from the profile only when it is one of Kiro's (us-east-1,
    eu-central-1), and a region that isn't an AWS region's shape is refused
    before anything is sent, so no file decides where a token goes.
  - A sign-in Kiro refuses, one of an unknown `provider`, an AWS one without
    its client, and a company's own identity provider (`ExternalIdp`) are
    listed as not imported, with why; the others are imported. One sign-in
    twice is renewed once. At most 100 are taken at a time.

A browser sign-in is kept where OpenCode keeps sign-ins (`auth.json`; in
magpie, `plugin-auth.json`) as an `oauth` entry. The entry holds the
tokens, the profile ARN, the region and, for AWS, the registered client.
Refreshing such a sign-in:

- magpie renews the token 10 minutes before it expires, through the
  plugin's `auth.refresh`, once for the account and before its requests,
  models and usage need it. magpie saves the new token. A failed renewal,
  even one Kiro refused, doesn't mark the account: it is tried again.
  The usage read does: a sign-in Kiro refused there marks the account
  signed out (`signIn: "expired"`), so magpie passes over it and offers
  Sign in again on its row, and a clean read takes the mark off.
- OpenCode doesn't call that hook: there the token is refreshed 2 minutes
  before it expires, before a request, and saved.
- Either way, a token Kiro turns down (a 403) is refreshed and the request
  tried once more.
- Only one refresh runs at a time, magpie's renewal included, and a token
  refreshed but not yet saved is used rather than spending the old refresh
  token again.
- kiro-cli's and the IDE's sign-ins aren't renewed by magpie: they are
  refreshed before a request, as above, and written back.

Tokens are refreshed through:

- Google/GitHub: through `prod.<region>.auth.desktop.kiro.dev/refreshToken`.
- Builder ID/Identity Center: through AWS's `oidc.<region>.amazonaws.com/token`.

## Requests

Kiro has no API OpenCode speaks. The models are declared on Anthropic's
Messages (`@ai-sdk/anthropic`), and the plugin's `fetch` handles each
request:

- It sends the request to `runtime.<region>.kiro.dev/generateAssistantResponse`,
  the API kiro-cli uses, with kiro-cli's headers. The region is the one the
  profile ARN names.
- It turns the request into a Kiro conversation:
  - The system prompt goes as a turn of its own before the conversation,
    answered "I will follow these instructions." as kiro2cc-proxy answers
    it, so Kiro's prompt cache keeps it apart from the first message and a
    new conversation or a one-off call reads it (#1774). Claude Code's
    billing line (`x-anthropic-billing-header: …`) is left out: its fields
    change every turn and would make the cache miss on every call. On the
    IDE's CreateResponse API it stays at the head of the first message, as
    the IDE sends it.
  - System messages that end the conversation (Claude Code's environment
    context) are sent as a turn before the question, answered by Kiro IDE's
    "Understood.", so the question is the message answered (#538). After
    tool results they stay with them.
  - Tool calls and results are paired: an unanswered call gets an error
    result, and a result longer than 250,000 characters is cut.
  - Tool ids Kiro wouldn't take are rewritten. A tool name over 64
    characters (an MCP plugin's, in Claude Code) is sent shortened with a
    hash and its calls come back under the full name.
  - A tool's images (a screenshot, Codex's view_image, Claude Code's Read
    of an image) go with the message that answers the call, as Kiro's tool
    results hold text alone. The result says how many it returned and that
    they are attached, where a result of images alone said `(no output)`
    and read as a failed call (0.1.52, #1976).
  - Only the latest images are sent. A result whose images are no longer
    sent says so, and that the tool can be called again to see them; one
    whose image was left out for its size says that.
  - An image Kiro would turn away for size (over 5 MiB as Base64, which is
    3.75 MiB of file) is made smaller on the request being sent: its long
    edge brought to 2000 pixels, then WebP or JPEG, smaller each try. One
    that can't be read or brought under is replaced by a short note, so the
    conversation goes on (#428). Smaller images are sent as they are.
  - Tools the history used but the request doesn't offer are declared.
  - Signed reasoning is replayed as `reasoningContent.reasoningText` with its original text and signature, or as a reasoning input item's `encrypted_content` on CreateResponse. The client's signature carries the native envelope and its account, region and model scope. Raw signatures and envelopes from another scope are omitted. Kiro's signature errors are returned to the client.
  - A tool's input schema says `type: "object"` at its root, as Kiro
    wants: one that says no type (or object-or-null) is sent saying so, and
    an empty one as an object with no properties. Kiro answers 400
    `REQUEST_BODY_INVALID` to either. Everything under the root (a union
    there, properties, `$ref`s, `nullable`) is sent as given, and a root
    that names another type is left alone.
- It turns the AWS event stream Kiro answers with back into Messages'
  events (streamed) or one message. The reply includes text, thinking,
  tool calls and usage. When Kiro reports no token counts, the input is
  estimated from the prompt the plugin sent.
- Claude models and Auto use prompt thinking budgets of low 10k, medium 20k, high 30k, and xhigh/max 50k when their catalog has no native adaptive settings. Models whose catalog advertises adaptive thinking receive `additionalModelRequestFields.thinking.type: "adaptive"` and the selected effort under `output_config.effort` or `reasoning.effort`. Claude thinking requires `thinking.type` to be `enabled` or `adaptive`. GPT and Grok models that advertise `reasoning.effort` receive that field directly, with the levels from their catalog. GPT thinking disabled maps to `none` when the model offers it. Cold request-time catalog lookups are optional and shared by account and region for ten minutes, including failures and missing models. A failed lookup does not block chat. Request-time native settings are cached separately for each account and region, and a failed refresh retains that account's last successful settings.
- Anthropic's hosted web search is answered with Kiro's own web search
  (see [Web search](#web-search)).
- Kiro's failures keep their meaning:
  - input too long → 400 "input is too long for the model's context", whether
    Kiro says it as an HTTP answer, as an exception in the stream, or by
    stopping with `MODEL_CONTEXT_WINDOW_EXCEEDED` before a word (after some
    of the reply, it ends with stop reason `model_context_window_exceeded`)
  - no capacity → 503
  - usage limit → 429
  - throttling → "rate limited"

## Web search

A request offering Anthropic's hosted web search,
`{"type": "web_search_20250305", "name": "web_search", "max_uses": n}`, is
searched with Kiro's own web search, sent as kiro-cli (2.35) sends it:

- The model is offered kiro-cli's `web_search` tool as kiro-cli's agent
  offers it: its description, a `query` (200 characters at most) and the
  `__tool_use_purpose` kiro-cli adds to each tool. A call the model makes to
  it is searched here, never passed to the caller as a `tool_use`. Its
  `__tool_use_purpose` is kiro-cli's alone: it isn't searched for, and the
  caller's `server_tool_use` has the `query` only.
- The search is Kiro's runtime's `InvokeMCP` operation:
  `POST runtime.<region>.kiro.dev/`, `Content-Type:
  application/x-amz-json-1.0`, `x-amz-target:
  AmazonCodeWhispererStreamingService.InvokeMCP`, in the account's region
  with its token. Its body is a JSON-RPC `tools/call` of `web_search` with
  `{query}` and nothing else, and the profile as `profileArn` beside it:
  over AWS JSON 1.0 that member is sent in the body, and without it there
  Kiro answers 400 `profileArn is required for this request`. It goes in
  `x-amzn-kiro-profile-arn` too, as kiro-cli 2.35 sends it. An API key,
  sent as `tokentype: API_KEY`, names no profile in either, as kiro-cli
  names none for one. The answer is
  `{jsonrpc, id, result, error}`, the result being the `tools/call`'s.
- The pages found go back to the model as the call's result (title, URL,
  date, snippet), and it is asked again. The caller is answered as
  Anthropic answers: `server_tool_use` and `web_search_tool_result` blocks
  (streamed or not), then the answer, and `usage.server_tool_use.web_search_requests`.
- Each result has the page's `title`, `url` and `page_age`. `encrypted_content`
  is `""`: Kiro has no sealed copy of the page, and none is made up (as
  magpie's own search answers). The answer cites its pages by URL in its
  text; it has no `citations`, which need Anthropic's encrypted index.
- `max_uses` is kept, and no request searches more than 10 times. A search
  past it is a `max_uses_exceeded` error; a model still searching after
  `max_uses` + 2 turns is stopped with `pause_turn`. A `max_uses` that isn't
  a whole number of at least 1 is a 400.
- `allowed_domains` or `blocked_domains` filter the pages Kiro's search
  returns; the search itself isn't told them, so fewer pages may come back.
  A domain takes in its subdomains; with a path (`example.com/Docs`), only
  pages under it, the host matched in any case and the path as written.
  Both at once, or `user_location`, which Kiro's search has no place for,
  is a 400.
- A search that fails (Kiro unreachable, an error, an answer it can't
  read, a query over 200 characters) is a `web_search_tool_result_error`,
  and the model is told why. A token Kiro's search turns down (403) is
  refreshed once, as a request's is. A cancelled request stops searching.
- Kiro failing on a turn after a search is an error: streamed, an `error`
  event after the blocks said; not streamed, the failure's status, not a
  200 holding only the searches.
- A turn that also calls the caller's own tools ends there (`tool_use`),
  with its searches. The conversation sent back, with its
  `server_tool_use` and `web_search_tool_result` blocks, gives the model
  each search's call and result again. A tool of the caller's named
  `web_search` (no hosted `type`) stays the caller's.
- Other hosted tools are not sent, as before.

### Supported scope

Only `web_search_20250305` named `web_search` is searched (Claude Code sends
it). Any other tool whose type begins `web_search` (a newer version such as
`web_search_20260209`, another name, the same tool twice) is a 400 before
Kiro is asked: with `searches: true` magpie hands every such tool to the
plugin rather than searching for it, so dropping it would leave the search
asked for undone. A client that sends a newer version needs
`provider.kiro.searches: false`, so magpie's own search serves it as it did
before; the 400 says so.

The `config` hook says `searches: true` on the provider, so magpie passes a
client's web search (Claude Code's WebSearch) on to Kiro as sent rather than
searching for it. Set `provider.kiro.searches` to `false` to have magpie's
own search used instead.

## Models

The `config` hook declares `auto` (Kiro picks the model). Once signed in,
the `provider.models` hook replaces it with the account's own list from
`List-Available-Models`, with the default first. Each model carries its
context window, output limit and whether it takes images, and its credit
multiplier as `rate` (Kiro's `rateMultiplier` when `rateUnit` is `Credit`:
1.3 for claude-sonnet-4.5, 0.4 for claude-haiku-4.5), which magpie shows
beside the model. Claude models and Auto have thinking budget variants. Models with native `reasoning.effort` have the effort levels from their catalog.

When the list can't be read (the network is down, a renewal or the list is
refused, or a 200 holds no models, such as a proxy's page or an empty
object), the hook hands back the list it was given marked
`Symbol.for("magpie.fellBack")`, with the reason as
`Symbol.for("magpie.fellBackWhy")`. magpie then keeps the list it had and
the picks on it, so Claude Code's dashed ids (`kiro/claude-opus-5-5`) are
still mapped to the models Kiro serves, instead of reaching Kiro as they
are and getting 404 `INVALID_MODEL_ID`.
A read that didn't finish is such a read too: a page that isn't a page of
models (the list pages in a circle, or a page answers with something else
than models), and a list longer than 20 pages. The models of the pages
left out are the ones the account still has, so handing back what came
before them as the account's list would leave them out of magpie's list,
and the picks on them with it, for a read that never read them.

The list magpie shows is the account's own: what Kiro's
`List-Available-Models` answers. A model it doesn't answer is not in
magpie's list either, and magpie says so in its log (`kiro:
[claude-opus-5.5] left its plugin's list, and its picks until it lists them
again`): the picks are set aside, not forgotten, and come back when the
list has the model again. Kiro can take a model from an account, and it
answers a request for such a model with "Your access to this model is
restricted" up to an hour before the list leaves the model out (#2881).

## Usage in magpie

`auth.usage` reads `Get-Usage-Limits`: the month's credits, the Free trial
while it is active, and each bonus (`bonuses`: a first upgrade's trial
credits, a promotion's such as re:Invent's) that is not expired, as a window
of its own with its count and when it lapses. A bonus is read by where it
sits in the answer, not by its `bonusType` or name, so a new promotion shows
without a new version. One `EXPIRED` or revoked is left out; one in a status
the plugin doesn't know is shown with its status beside its count, and
doesn't count as credits left. Only an `ACTIVE` bonus with credits left
tells when they lapse (`runsOutAt`, `runsOut`): one `EXHAUSTED` or in a
status not known has nothing Kiro would spend.
Bonus windows are shown only. Kiro spends the plan's credits first, then
the bonus, so a month used up while a bonus has credits left goes on on
credits (`credits: true`): magpie asks that account after the provider's
accounts that still have plan credits, since the plan's credits are lost at
the month's reset and a trial's last a year. The window is also set aside
(`aside: true`), so a magpie that doesn't read `credits` doesn't take the
account for spent. Only an `ACTIVE` bonus counts as credits left (an
`EXHAUSTED` one is shown only), and when a bonus left lapses before the
month's reset the month is only set aside, so that bonus isn't asked last
and lost.

With overage on (`overageConfiguration.overageStatus` `ENABLED`), the month
is two windows, as the Kiro IDE shows it: the plan's credits, shown only
(using them up doesn't stop the account), then the overage
(`currentOveragesWithPrecision`) against the overage cap (`overageCap`),
which counts the overage alone, not the plan's credits with it. A Power
account that used 12589.24 shows `10000 / 10000` and `2589.24 / 37500`.
With overage off, the plan's credits are the month.

An Identity Center account's summed window (its regions' months added up)
goes on on credits the same way: once every counted region is used up while
a bonus has credits left, it says `credits: true` and `aside: true`, and
`aside` alone when a region's bonus lapses before the month's reset.

Each request's cost is what Kiro's `meteringEvent`s say, in credits, summed
over the request (a web search's turns included). Kiro has already applied
the model's multiplier to it, so it isn't multiplied again. It goes on as
`usage.credit` in the last `message_delta`, or in the message's `usage`, for
magpie's ledger (yetone/magpie#4328). Kiro gives no token counts, so the
input is an estimate of the prompt the plugin sent: four ASCII characters a
token, a token for each other character, 1,600 for each image, over the
instructions, messages, tool calls and results, and the tools offered. The
cache is unknown (`magpie_cache_unknown`). It isn't reckoned from Kiro's
context percentage, which measures how full Kiro's own context is and came
out at 1.2 to 2.5 times the prompt (#1774). The credits are what Kiro
charges, so judge cost by them.

### Identity Center credit regions

An IAM Identity Center account has a profile, and its own month of credits
with its own overage cap, in each of Kiro's regions its organization enabled
(`us-east-1`, `eu-central-1`). The plugin lists the profiles in both and
keeps them with the account (`profiles`, by region; `profileArn` is the
first). A region with no profile is not enabled, and is asked for again at
most every 10 minutes, and at once when the account's usage is refreshed by
hand in magpie, so one an admin enables is used without signing in again.

- A request goes to the first enabled region with plan credits left, then to
  the first with overage left: every region's plan credits are spent before
  any region's overage, which costs twice as much. The last credits read
  says which region is in its overage. When Kiro
  answers that its credits are used up (`MONTHLY_REQUEST_COUNT`,
  `USAGE_LIMIT`), the region rests till its reset (an hour when none is
  known) and the request is sent again in the other. A rate limit is passed
  on as it is.
- With every enabled region used up, the answer is a 429 naming them, and a
  region not enabled, so magpie goes on to another account.
- A region that answers 403 to a renewed token (a chat, a model list, or a
  credits read the other region answers) refuses the sign-in: an
  organization that changes its subscription can take a region away while
  its profile stays saved. That region is passed over for an hour, the
  request goes on in the other, and the profiles are listed again at once.
  The region is dropped from the saved sign-in only when its own listing
  answers and names no profile there; a listing that fails keeps it, passed
  over while refused. With every region refusing, the token is at fault and
  the 403 is passed on; no region is shut out for it.
- `auth.usage` reads both regions: a window for each, shown only, and their
  sum, which magpie weighs the account by. With overage on, the plans' sum
  comes first, shown only, and the overages' sum is the one magpie weighs.
  With overage on in one region and off in the other, the window magpie
  weighs is "Credits + overage": every plan and every overage, what the account
  spends before it stops.
  With one region enabled the sum is that region's, so its own windows
  aren't shown again beside it (#1845).
  From 80% of the sum, a region not enabled is pointed out in its text.

Builder ID, Google, GitHub and API key sign-ins keep one region.

Two switches in the provider's editor, "Use us-east-1 only" and "Use
eu-central-1 only" (`us-east-1-only`, `eu-central-1-only`), pin an Identity
Center account to one region. They are read at each request, so a change
needs no restart:

- With one on, every request goes to that region and none to the other,
  whatever credits the other has. The region not enabled for the account, or
  used up, is a 429 naming the switch, and magpie goes on to another
  account. The other region is never tried.
- `auth.usage` counts the pinned region alone in the window magpie weighs
  the account by; the other region's windows are shown only. So the account
  is used up for magpie when the pinned region is, not when both are.
- Both off, or both on, is the default: the regions in turn.

Credits past a region's plan are overage, billed at $0.04 each: twice what
a plan's credits cost (a Power plan is $200 for 10000, $0.02 each), and a
plan's credits do not roll over to the next month. That is why, with both
switches off, the regions' plan credits are spent before any overage. With
a switch on, every request stays in its region, into that region's overage
too, while the other region's plan credits go unused.

## Pacing and rests

Kiro suspends accounts it takes for automated use: a 403
`TEMPORARILY_SUSPENDED`, "We detected unusual user activity". Every call
made while an account is suspended is another refusal on it, so where
magpie's sessions share one account the plugin paces its calls and rests a
suspended account. OpenCode's own session is left as it was.

Each account (magpie's `accountId`, else the profile ARN) has at most
`maxConcurrent` calls in flight, including the time Kiro is still
streaming its answer, and starts a call at least `minGapMs` to
`minGapMs + jitterMs` after the last. Earlier starts are counted over the
last minute, hour and day, up to `maxPerMinute`, `maxPerHour` and
`maxPerDay`. A wait past a minute (an hour's or a day's cap, or 65
seconds) is answered with a 429 and `Retry-After` rather than held, for
magpie to rest the account itself.

A 403 whose body says the account is suspended (`TEMPORARILY_SUSPENDED`,
"temporarily suspended", "unusual user activity") rests it for `suspendMs`
(72 hours by default) without refreshing the token or retrying. While it
rests, requests for that account are answered 403 without asking Kiro, and
`auth.usage` and `provider.models` read nothing from Kiro either. The rest
is kept in `$XDG_CONFIG_HOME/magpie/kiro-guard.json` (usually
`~/.config/magpie/kiro-guard.json`) under `accounts.<account>.until`, so it
survives restarts. Editing that entry to a past time, or deleting it,
clears the rest at once without restarting magpie.

The limits are magpie package options under `guard`; omitted keys keep
their defaults:

```json
{"guard": {"maxConcurrent": 2, "minGapMs": 800, "jitterMs": 400, "maxPerMinute": 20, "maxPerHour": 180, "maxPerDay": 600, "suspendMs": 259200000}}
```

`magpie plugin options @magpie-community/opencode-kiro-auth '<json>'` sets
them (magpie's Plugins page shows the same example).

## Not included

- Switching between several accounts. OpenCode keeps one sign-in per
  provider.
- Signing in with a company's own identity provider in the browser (use
  kiro-cli's sign-in).
