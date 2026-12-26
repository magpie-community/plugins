# @magpie-community/opencode-zcode-auth

Signs in to Z.ai's GLM Coding Plan, or BigModel's (智谱). It does this the
way [ZCode](https://zcode.z.ai) does, and serves the plan's GLM models
over Anthropic's Messages API. Provider id: `zcode`.

## Signing in

- **ZCode: Z.ai GLM Coding Plan** and **ZCode: BigModel (智谱) GLM Coding Plan**
  - zcode.z.ai opens a sign-in flow, and the browser signs in to Z.ai or to
    BigModel. The plugin polls the flow until it is done, so there is
    nothing to paste.
  - With that sign-in it takes the key named `zcode-api-key` from the
    account's default project, or makes it if it isn't there, as ZCode does.
    Requests go to `api.z.ai/api/anthropic` or
    `open.bigmodel.cn/api/anthropic`.
  - A key it makes is made for the coding plan (`usageScene: 1`), as
    ZCode 4.0 makes it.
  - Since 0.1.77, when the site refuses to copy the key's secret (BigModel
    answers 403 「请求地址不允许访问」, and since 0.1.83 also when the copy
    route is gone: 404 「接口不存在」), the plugin does what ZCode 4.0 does
    for every key: it keeps where the key is and asks a short-lived project
    access token for it (`POST …/api_keys/<id>/access_tokens`, with
    `clientType: "zcode"`), and asks a new one two minutes before it ends.
    The token is never saved; the ZCode app's sign-in and a team seat take
    it the same way.
  - If the account has no plan of its own, it looks for a seat on a team's
    plan and uses that team project's `zcode-team-api-key`.
  - Failing both, it uses ZCode's free **Start Plan**, served by zcode.z.ai
    with ZCode's session token.
  - zcode.z.ai serves the Start Plan only to requests that look like the
    ZCode client's own, and refuses others with HTTP 405 "request has been
    blocked due to unusual activity". So a Start Plan request goes as
    ZCode's does: ZCode's headers, ZCode's three system blocks with the
    agent's system prompt at the end of the third (a fourth block is
    refused, #343), the day in a `<system-reminder>` turn before the agent's
    turns, and the sign-in's device id in `metadata.user_id`. GLM Coding
    Plan and team requests go as the agent sent them, but for that same
    `metadata.user_id` when the agent sent none: ZCode puts it on every
    request, and the plan's endpoint keeps a prompt cache on the machine it
    picks by it, so without it the cache is mostly missed (#387). An
    account known only by its key gets a device id made from the key, the
    same on every start. Every request also carries the `x-session-id`
    header below. ZCode's headers are the desktop app's (3.17.2):
    `X-Title: Z Code@electron`, and an `x-query-id` per user turn, a UUID
    that stays the same through the turn's tool results and is new with
    the next user message, as ZCode makes one per query. zcode.z.ai also
    answers 405 code 3012 to every request of an account its risk control
    blocked, ZCode's own app's included (plugins#348). That answer comes
    back as ZCode's words, then "ZCode's risk control blocked this account
    for unusual activity (code 3012); …", which magpie reads as the account
    restricted: it rests, and the group's other providers are used. Only
    ZCode support lifts such a block. A block page from ZCode's edge
    firewall says this network's address was blocked instead. Since 0.1.43
    (plugins#649) such a page also holds zcode.z.ai off for three minutes,
    for every account of the plugin, since they share the address: the
    Start Plan and a picked `-Trial` entry are answered at once with the
    same 405 and words, so magpie still uses the group's other providers,
    and free first keeps a dual account on its coding plan. The first
    request after the three minutes asks again. A GLM Coding Plan key, on
    api.z.ai, is never held. Since 0.1.85 a 3012 that says the account's
    Start Plan was suspended for misuse ("Your account has been suspended
    for misusing the Start Plan…", "你的start plan 因违规使用…") holds that
    account off zcode.z.ai for 24 hours, kept in
    `$XDG_STATE_HOME/opencode-zcode-auth/suspended.json` (or
    `~/.local/state/…`) across restarts: its requests are answered with
    the same 405, what it means and the restricted words above, and its
    daily check-in asks nothing. The plugin's other ZCode accounts send no
    Start Plan or gift requests until then either, so they are not
    flagged the same way: they answer a 429 with Retry-After, and free
    first keeps dual accounts on their coding plan. Signing the suspended
    account in again lifts both holds.
  - The Start Plan's token can't be refreshed. When it runs out, sign in
    again.
  - Every request, on any plan, names its conversation in `x-session-id`,
    as ZCode does: a bare UUID, the same on each turn. BigModel's prompt
    cache follows it: without it a long conversation's turns hit the cache
    about one time in twenty, with it nearly every turn (#387). The
    agent's own session id (magpie tells it to the plugin) goes as it is
    when it is a UUID, else as a UUID made from it, so the vendor sees
    only ZCode's format; with none, a UUID made from the device. The same
    id is `metadata.user_id`'s `session_id`, as in ZCode's requests.
- **ZCode: Z.ai China (国内) GLM Coding Plan**
  - ZCode's China sign-in (国内, ZCode 3.18 and later): zcode.z.ai opens
    the same flow with `zai_cn`, and the browser signs in at
    `zchat.z.ai`. It is an account apart from chat.z.ai's, even with the
    same email or phone number.
  - Its plans are the BigModel account's that ZCode links to it by phone
    number: the plugin takes that account's `zcode-api-key` (or a team
    seat's) and sends requests to `open.bigmodel.cn/api/anthropic`, as the
    BigModel sign-in does.
  - With no BigModel account linked, it uses ZCode's Start Plan; with no
    Start Plan either, it says so and to subscribe at
    bigmodel.cn/glm-coding with the same phone number.
- **ZCode: a team's GLM Coding Plan**
  - For an account with a plan of its own and a seat on a team's plan
    (#285). The sign-ins above take the account's own plan, as ZCode does
    by default; this one asks which site, signs in the same way, and
    takes the team seat's `zcode-team-api-key`, as ZCode does when its
    plan picker is switched to the team's plan.
  - It is kept as an account of its own, named `<email> (team)`, beside
    the account's own plan, so both can be used.
  - With no seat on a team's plan, it says so and signs in to nothing.
  - The same ZCode session also reads the person's gift plans. Their
    `<model>-Trial` entries and gift buckets appear beside the team's
    models and allowance. Plain models spend the team plan; trial entries
    spend the personal gift, with no fallback to the team on refusal.
- **ZCode app's sign-in**
  - Uses the account the ZCode app on this computer is signed in to, its
    China sign-in too: then the plan's key is read with the BigModel
    account ZCode linked to it, only while that link is the signed-in
    account's (its user id read as ZCode reads it: ZCode 4.0 and later keep
    Z.ai's user as given, id under `user_id`; before 0.1.84 that link was
    missed and the sign-in fell back to Z.ai). For
    every request it reads ZCode's own credentials (`~/.zcode/v2`), so it
    follows ZCode as it signs in again, renews its session or switches to a
    team's plan, but only while ZCode is signed in to that same account.
    Once ZCode signs out, or signs in to another account, the sign-in uses
    what it saved when it was added; when that session has run out, it
    asks to be signed in again. It never sends one account's requests with
    another's credentials: to use both, add the app's sign-in once for each.
  - ZCode 3.18 locks its credentials with a key it keeps in the system's
    keychain ("ZCode Credential Encryption"). The plugin reads that key
    only while you add this sign-in, once, so your system may ask you to
    allow it then. The key is kept with the sign-in, and nothing else (a
    request, the model list, the usage card, the daily check-in) reads
    the keychain again. If you deny the prompt, the sign-in says so and
    nothing asks again until you add it again. A sign-in added before
    this, or moved from magpie's built-in, uses what it saved; its card
    says to add the sign-in again to follow ZCode.
- **GLM Coding Plan API key**
  - Paste a key (`<id>.<secret>`) and say which site it is from.
  - A key reaches the GLM Coding Plan alone. ZCode's gift plans (the
    Start Plan, ZCode 1024 Dev Day) are served to ZCode's own session,
    which a key doesn't carry: for an account with only a gift plan, the
    card and each refused request (1113) say to sign in with ZCode
    instead. For an account with a GLM Coding Plan, the card says the
    gift plans' `-Trial` models need ZCode's sign-in, since a key lists
    none of them.
  - Since 0.1.80 a key the coding plan refused 1113 is not asked again for
    ten minutes: the refusal is the account's, not one request's (one
    machine: five models asked of one such account, 1113 each, twice in
    ten minutes). The requests behind it are answered with the same 429
    and words, `Retry-After` saying when ZCode is asked again, and none is
    sent. A card that reads a plan lets it go at once, as a plan bought is
    served when the card shows it; one that reads none keeps it. The hold
    lives in this process's memory, keyed by the key.

## Where the sign-in is kept

In OpenCode's `auth.json` (magpie: `plugin-auth.json`), under `zcode`:

- **The browser sign-ins** are kept as an `oauth` entry:
  - `access` is the key.
  - `refresh` is JSON holding the site, the endpoint, the key, ZCode's
    token, the team project, the plan and a device id of this plugin's own.
    A key whose secret the site won't copy is kept as its location (`loc`)
    and the sign-in's token instead, with `key` empty.
  - `refresh` may also hold `computer`: `{platform, arch, osVersion,
    language, timezone}`, the computer the sign-in's requests are sent as
    (platform `darwin`, `win32` or `linux`; arch `arm64` or `x64`). When it
    is there and whole, a Start Plan request's platform, OS, language and
    timezone headers, the prompt's platform and OS lines, the day in its
    first turn and the marketing touch go as that computer's; without it,
    or with a field missing or not valid, they are the plugin's own
    computer's. The ZCode app's sign-in keeps a `computer` it was signed in
    with (nothing here writes one; an import or the registrar may add it to
    `refresh` by hand).
    The trade-off: the prompt's Platform and OS Version lines then name a
    computer the agent's tools don't run on, so a model told `win32` while
    the tools run on macOS may answer in PowerShell. The headers and the
    marketing touch are the parts that must match the sign-in's computer;
    leave `computer` out when the prompt should describe this machine.
    ZCode's environment also has a Shell line, which is left out here: the
    agent's shell isn't known to the plugin.
- **A pasted key** is kept as an `api` entry, with the site in `metadata`.

The plugin never writes ZCode's own credential store. It reads it only for
the ZCode app's sign-in (`refresh` then holds `"source": "zcode"`, and
`osKey`, ZCode 3.18's key as the keychain gave it when the sign-in was
added).

## How requests are routed

Before each request, the plugin checks which plan the account is on, and
asks again every 10 minutes, and with every read of the usage card, so a
plan bought, a gift claimed or a plan lapsed reaches the requests when the
card shows it. A key whose plan list once reads no plan after reading one
is asked again after a minute, and a Start Plan refusal on such a key reads
the plans again on the next request:

- If the key's account has a GLM Coding Plan
  (`/api/biz/subscription/list`), its requests go to that plan. A model
  the account's gift plans also serve is listed again as
  `<model>-Trial`; asking that entry spends the gift (see below).
- Otherwise they go to the gift plans. A model the gift plans' balance
  doesn't name (an agent left on GLM-5.2 while the gift serves only
  GLM-5.3-Flash) would spend none of the free quota, so it is answered
  with the models the balance names and not sent. The balance is the one
  the model list read; a model it doesn't name has it read again first.
  When the plan list can't be read, an account whose last read found no
  plan stays on the gift plans rather than sending its key to the coding
  plan's host, which bills a key with no plan pay-as-you-go.

Every request carries the key as both `x-api-key` and
`Authorization: Bearer`.

**The gift's trial entries.** An account with a GLM Coding Plan can
also hold gift plans from ZCode activities, ones that expire on a fixed
date. Their allowance would lapse unused if every request went to the
coding plan, so the plugin reads the gift's balance (per the sign-in's
session, kept for 10 minutes) and lists every model a live bucket
serves again as `<model>-Trial`, named in the catalog's spelling
(GLM-5.3-Flash-Trial). Asking a trial entry sends the model to the
gift, dressed as ZCode's own; asking the plain model spends the coding
plan — the choice is the user's. A bucket is judged spent only by its
`remaining_units` — a missing one is unknown, not spent. A trial entry
whose bucket is spent or blocked answers 429 without touching the
coding plan; when the gift answers a trial entry with a quota error
(code 1113 "Insufficient balance or no resource package", code 1005
"exceed quota limit", which it can answer inside an HTTP 200) that too
becomes a 429 and keeps the entry off for a minute. Any other gift
answer (its 405, its 401, its 5xx) goes on as it came: the user picked
the gift, so the coding plan is not spent behind their back. Every other
429 counts as spent — Z.ai's 1302/1303 rate limits among them — while the
plan's own in-flight cap (3008/3009/3010) does not: such a request is asked
again instead (see [A few at once](#a-few-at-once)). A stream's body is
never read or buffered on the way.

Since 0.1.58 the trial entries are marked free in the model list: they
spend the gift, which costs nothing. magpie then reads a coding plan
model's weekly or monthly limit (code 1310) as that model's, not the
account's, so the account's `-Trial` entries are still asked while the
plan's model rests (plugins#438). In magpie's pickers the trial entries
carry the Free mark, and a routing group that prefers free models picks
them first.

**Free first.** Picking `-Trial` by hand keeps the choice the user's,
but an agent that always asks the plain model never sees the gift.
`freeFirst`, on by default since 0.1.42, turns the preference around:
the plain model spends the account's own live gift first, and falls
back to the coding plan when the gift cannot serve it — a bucket that
is spent, a model the gift does not serve, no ZCode session, or the
minute's rest a refusal just earned. In magpie, the switch is in the
provider's editor: Providers › ZCode, **Free quota first** under Plugin
options, just above Advanced (since 0.1.49). It is on by default; off
keeps the plain models on the plan. The JSON below still works, and a
`freeFirst: false` there keeps it off whatever the switch says. Turn it
off for the whole plugin in magpie's Plugins › Options

Since 0.1.59 a reply the gift answered says its model as the picker lists it (`GLM-5.3-Flash-Trial`), whether free first or a `-Trial` pick sent the request, so the Usage page, the sessions and the request log show which route spent the turn; a reply the coding plan answered, a free-first replay among them, keeps the plan's name.

```json
{ "freeFirst": false }
```

or on the provider alone, under `provider.zcode.options` in the config
magpie hands its plugins — a key only `plugins.json`'s `config` carries,
so the plugin's own options are the ones magpie's Plugins › Options
edits. Where both say something, the provider's word stands. An account
with a coding plan and a gift spends the gift until it is spent, then
the plan; a gift-only account already goes to the gift by its plain
names, so the option changes nothing there. Across the accounts magpie
rotates, each spends its own gift before its own plan — which is the
point: free allowance is spent before subscribed quota, on every
account, with no per-account naming to keep up.

Two boundaries worth knowing. The gift is judged before the request is
sent, from the balance read the plugin keeps for ten minutes: a gift
that runs out between that read and the send has its refusal answered
from the plan in the same request — any gift failure is, its own
waited-out busy cap included, and the replay waits out the plan's busy
cap as any plan request does — and a spent answer or a block page rests
the model a minute and drops the route's balance read, so the requests
behind it go straight to the plan. Only a spent answer holds the
model's `-Trial` entry too; a refusal for another reason (a 405/3012)
keeps free first off the gift for the minute but leaves the `-Trial`
entry asking ZCode, which answers it as it came. Before 0.1.49 the two
rests were one, and a refused free-first request made the next `-Trial`
request answer a local "quota exhausted" 429 without asking. A gift that cannot be asked at all —
the network, the host — is answered from the plan the same way, the
route read dropped for the next request, while a caller's own abort
stays an abort. The agent sees the plan's answer
either way. And the `-Trial` entries keep their own strict semantics —
asking one is still an explicit pick of the gift alone, never the plan;
a spent one answers 429 with freeFirst on, as it does without it.

**Hide Agent Client's Identity.** Since 0.1.90, a Start Plan request
whose client system prompt opens with pi's, omp's or codex CLI's
identity sentence sends `You are a coding assistant.` in that sentence's
place, leaving the rest of the client's system text as sent, because
zcode.z.ai's risk control suspends an account whose request names
another client there. Currently only pi, omp and codex CLI are covered,
and only the opening sentence is changed. In magpie, the switch is in
the provider's editor: Providers › ZCode, **Hide Agent Client's
Identity** under Plugin options. It is on by default; off sends the
opening sentence unchanged. The JSON option below turns it off too, with
the same plugin/provider precedence as `freeFirst` above.

```json
{ "neutralOpener": false }
```

## A few at once

A plan serves one account a few requests at a time; past that, ZCode
answers 429 with code 3008 "user concurrency limit exceeded", 3009
"model concurrency limit exceeded" or 3010. magpie funnels every agent's
and every session's requests of one computer through this one plugin
process, so magpie's own queue spaces an account's requests by the number
this plugin declares — `maxConcurrency` on the auth hook, and
`magpie.maxConcurrency` in its `package.json`, both three. A request the
vendor refuses anyway is asked again after 1s and once more after 2s, the
same request byte for byte, as ZCode's own client (3.17.2) does. A cap
that outlasts both goes on as a 429, ZCode's words followed by what they
mean, so the agent reads why. magpie still reads it as a rate limit: the
account rests a minute and the request goes to the next member of its
routing group.

For a coding plan three is a default, not a cap the plugin enforces. A
plan's real cap follows its tier — Z.ai serves a Max plan more at once
than a Pro, and a Lite fewer — and is higher off-peak
([Z.ai's usage policy](https://docs.z.ai/devpack/usage-policy)), so a
number written into the plugin would hold a Max account to a Lite one's
with no way to raise it. A user who knows their plan's cap sets it on the
account or the provider in magpie, and magpie's queue follows that.

The free Start Plan is one tier, measured at about three in flight
(plugins#395), so there the plugin keeps its own gate too: an account's
fourth Start Plan request waits in the plugin, in arrival order, until
one of the three has been read to its end (or its agent went away), and
is not sent to be refused. That covers what magpie's queue cannot see —
a `maxConcurrency` raised past three, two magpie providers on one ZCode
account, an older host. A request that has waited two minutes is answered
here with a 429 that says it was not sent and why. Since 0.1.71 it also
says what it waited behind, as the gate saw it then: how many of the
account's requests held its slots and how long the oldest had been in
flight, how many more were waiting, and, when the account is narrowed
(below), for how much longer and why; a request that had been sent and
refused before its wait says so (plugins#1572). Free first skips the
gift while its account's gate is full, so the plain model goes to the
coding plan rather than queueing.

A run of caps is also the edge firewall's countdown: two days of logs
(11-05 and 11-06) show ~18 requests/min on the Start Plan, up to ten in
flight on one account, bringing 3008 caps in a run, then 3–7 minutes
later a 405 block page that refuses the whole IP for 1–2 hours. Up to
0.1.55 the plugin itself added to that run: it sent every request magpie
passed it, asked a capped one again up to six times over about ten
seconds, and counted every capped request toward the hold, so busy agents
tripped the hold on refusals it had caused. With the gate the plugin's
own requests stay under the cap, and a request counts only when ZCode
refuses it again at the 1s re-ask, the sign that someone else (the ZCode
app, another computer on the account) holds the slots. Five such
requests in one minute hold Start Plan requests off `zcode.z.ai` for
three minutes, process-wide and for every account, and answer them here
with a 429 and `Retry-After` that say what happened and what to do, so
magpie still rests the account and asks the group's next provider. A
coding plan, served by another host, is never held. The window clears
when the hold is armed, so the hold's own 429s cannot keep it armed, and
a request already in flight or queued stops asking too. This is distinct
from the network's 405 block page hold (plugins#649), which is what an IP
already refused needs; when both are on, the 405 hold's answer wins.
`inflight.test.mjs` replays the two days at 20× speed against a fake that
refuses past three in flight: 0.1.55 drew 24 refusals in it, this version
none.

Some accounts are served fewer than three at a time (plugins#438: one
account, one agent, refused at two in flight). Since 0.1.58 a request
refused again at its 1s re-ask while others of the same account were in
flight beside it narrows that account's gate to one fewer than were in
flight, at least one, for five minutes, after which it is back to three.
Such a refusal is this computer asking too much at once, which the
narrowed gate now stops, so it counts toward no hold; up to 0.1.57 those
refusals armed the hold at about five requests a minute, and armed it
again within a minute of its end. A request refused again alone, nothing
else of its account in flight, still counts as before: someone else holds
the slots. An account whose slots are taken elsewhere is narrowed to one
within a few refusals and then refused alone, so the firewall hold still
comes before the 405.

Since 0.1.64 the request that brought about such a narrowing is not
failed either. Up to 0.1.63 it went back to magpie as a 429 after its
re-asks, so two sessions on an account served one at a time showed a 429
every time the narrowing ran out (JJLIN070414 on X), and with one account
the agent was told it. Now it gives its slot back at once, without the 2s
re-ask, and waits at the head of the queue until one of the account's
other requests has ended, then is sent again, as ZCode's own client
(its dynamic-workflow governor) cuts its cap and queues a capped request
rather than failing it. The waits share the gate's two minutes, after
which it is answered here with the queue's 429. A request refused alone,
or free first's gift (which goes to the coding plan), is answered as
before.

## Every account, one address

The plugin declares no `maxAccounts`, so magpie sends requests to every
ZCode account of the user's: the routing chosen spreads them, and one
that runs out or fails rests while the others go on. A user who wants
fewer sets the number on the provider in magpie (Advanced → Accounts at
once, or `magpie provider at-once zcode <n>`).

What zcode.z.ai's firewall refuses an address for (405, for an hour or
two) is too many Start Plan requests in flight from it at once, whichever
accounts they are for. So besides each account's three, the Start Plan
is sent at most six requests at a time from this computer over all its
accounts; the rest wait their turn in the plugin, as an account's own do.
Six is what two accounts sent when 0.1.40 to 0.1.67 declared
`maxAccounts` two after a 405 with three (01huadalang on Discord), which
held a user's other accounts in reserve. The coding plan, on another
host, is held to none of it.

## The usage card

An account with both plans shows both allowances: the coding plan's
windows first, then the gift's buckets, each with its own name, models
and end. The card's plan and term stay the coding plan's. A gift read
that fails leaves just the coding card — magpie hides a card's windows
behind an error, so a gift hiccup must not black out a working Coding
Plan. A gift that goes out of date while requests use it simply stops
showing. Beside the coding plan's windows each gift bucket is named by
its model first, as ZCode's own "Today's balance" lists it, then by its
plan ("GLM-5.1-Trial · Start Plan"), one plan or several, so the two
allowances can't be read as one. The model comes first because magpie's
ring and account row cut a long name short: "ZCODE GLOBAL BUI…" (the
Start Plan claimed on 10-29) said neither (#504).

**A read the vendor refuses for want of a coding plan.** Z.ai answers the
usage read of a key whose account has none with `当前用户不存在coding plan`,
in a 200 that carries a code of its own or by HTTP's own refusal. Such a
card's error says NO_PLAN_KEY, as a card that reads no plan does. For a
sign-in with no ZCode session it says too how the gift plans are to be had
again: for the app's own sign-in, added before ZCode 3.18 locked its
credentials and left with the key it saved, to add ZCode app's sign-in
again to follow ZCode. The set-aside line a card that read carries
(GIFT_SIGN_IN) could not say it here: magpie hides a card's windows behind
an error, and the card showed the vendor's words alone (since 0.1.80).

**Gift plans that start later.** A plan on the balance whose `starts_at`
is still to come (a Start Plan taking effect at 23:00 today) serves
nothing yet: no request goes to it and its buckets don't count. The card
names it in a line set aside, "ZCode gift plan not started yet", with
the plan's name and its start in this computer's time as the display
("Start Plan · 2026-10-29 23:00"), soonest first. An account whose only
gift plan starts later gets a card with that line, not "ended or never
started", and signs in with it too, as ZCode counts such a plan as the
account's (its "pending" Start Plan). The status ZCode gives such a plan has not been seen, so any
status but `expired` is taken; `starts_at` decides it.

**Resets.** A GLM Coding Plan of the account's own, and a team seat,
show the resets the vendor's usage page lists
(`/api/biz/customer-package-reset/list`, `targetType=PERSONAL` with the
plan's key, `TEAM` with the team's sign-in): how many of the five hours
and of the week are still available, and when each runs out, soonest
first. A team's are marked a team's. They are only read; a reset is
spent on the vendor's own page. A list that can't be read, or has none
left, shows no count.

**Gift plans ZCode holds but has not granted.** ZCode hands out one-off
trust-build / gift plans (a day's ZCode Trust Build, say) that are not
on the account until the ZCode app claims them. The plugin reads the
app's own lists of them with the card and names them there: its claim
banners' feed (`GET /api/v1/marketing/touch`, each delivery's
`claim_zcode_plan` button) and `GET /api/v1/zcode-plan/billing/preview`.
A banner plan (a weekend's ZCODE WEEKEND BUILD, 10-30) is in the feed
alone, never in the preview (#503) — the window is named "Gift plans to
claim in the ZCode app" and the display shows "1 · ZCode Trust Build"
— set aside, so the line stops nothing and routing, usage caps and the
menu bar pass it over. The name is a fixed sentence magpie can
translate; the count and the plan's own name are the display. Reading
the card never claims one. A preview that fails, or lists nothing, adds
no line at all, and a card that is an error keeps its error. Claim the
plan in the ZCode app (open it once); while ZCode asks its security check
for a claim, as it does now, the daily claim below posts none. The next
read shows it as an ordinary gift bucket: its `-Trial` entry is listed and
free first spends it. Until then a `-Trial` pick that finds no gift is
refused with the held plan's name and "claim it in the ZCode app", not
only "no active limited quota" (heduian and bg5eau on X, 11-14).

## The daily claim

With ZCode turned on in magpie's Settings → Daily check-in (it is off
until you turn it on), magpie has the plugin claim each account's gift
plans once a day (`auth.checkin`; `magpie accounts checkin` asks now). It
reads the banner feed above — the v3.17 client replaced the old preview
polling with the feed alone, and the feed is gated on the client's
version, so the plugin asks as the current client (3.17.2) sends — and
posts each plan the feed offers to
`POST /api/v1/zcode-plan/billing/claim` (`{"plan_id": …}`) with the
account's ZCode session, as the app does. ZCode drops plans into the
feed on its own schedule through the day (a weekend banner starting at
19:00 Beijing, and another at 19:30, say), and one that arrives after the
day's ask used to sit unclaimed past its short life. So an answer of
nothing to claim, a claim, a done and an ineligible each carry an
`until` half an hour out, and magpie's loop asks again then, all day —
one GET of the feed each time. A recheck posts only plans the account
has no answer for yet that day: a plan claimed, answered 1003 or held
for the captcha is never posted again, so its captcha is not asked for
again and no claim ZCode already answered is repeated. With nothing new
after the day's claim, the answer is *done*: the card keeps "Checked in
today" rather than "No check-in event now" (a claimed plan leaves the
feed). An ineligible (code 1004, below) is posted again on the next
recheck, as it may be offered later. The day's answers live in memory
and end with the Beijing day: after a magpie restart, a plan still in
the feed is posted once more and answers 1003, *done*. The answer is judged by
the body's code, not the HTTP status:

- nothing listed: *inactive* (ZCode answers an account with nothing to
  claim `{"code":0,"msg":""}`, with no list at all). A feed that doesn't
  read is *failed*, never nothing to claim;
- code 0: *claimed* (the next request uses the plan);
- code 1003 "target already exists" (HTTP 200): *done*, claimed before;
- ZCode's own client config (`GET /api/v1/client/configs`, read at most
  every ten minutes) says whether a claim needs its security check
  (`captcha.enabled`). While it does, which is so since 11-07, nothing is
  posted: every plan answers *captcha*, "claim it in the ZCode app", since
  a claim without the app's proof only spends one of ZCode's refusals. A
  config that doesn't read answers *failed*, and nothing is posted then
  either;
- code 3007 "captcha verify failed": *captcha*, the plan is claimed in
  the ZCode app — the claim is gated on the Aliyun captcha the app's
  renderer answers, and a claim from outside the app is refused it
  (11-03: seven accounts' ZCODE GLOBAL BUILD all answered 3007). Once
  claimed there, the gift lands on the account and freeFirst spends it
  like any other;
- code 1004 "…not eligible for this plan yet" (HTTP 400): *ineligible*,
  ZCode is not offering this account the plan at that moment. It is read
  again half an hour out, since a plan can be offered later in the day
  (11-04: an account's GLOBAL BUILD banner appeared 28 minutes after it
  signed in). When *every* account answers 1004, check `APP_VERSION`
  first: six accounts all answered 1004 under 3.16.3's header, and four
  of them claimed with code 0 under 3.17.2's, one night, with nothing
  else changed;
- HTTP 429 "Too Many Requests", or a body code 3002 "请求过于频繁": *failed*,
  and the account is then **held in the plugin**: until the wait is over, a
  check-in answers that same failed (`until` and all) and asks ZCode nothing.
  magpie asks a failed again after 30 minutes of its own whatever `until`
  says, so the hold has to live here (magpie from v0.1.3165 honors a failed's
  `until` itself; older versions lean on this hold). A `Retry-After` ZCode
  sent is honored up to six hours; without one the account's own wait doubles
  from half an hour, and a read that comes through forgets it. The hold
  belongs to one account and lives in memory — a magpie restart forgets it.
  (11-04, #503: one owner read 180 of them over four days at magpie's
  30-minute retry, across several accounts.);
- anything else, an HTTP error without a code, or a reply that isn't
  JSON: *failed*, which magpie asks again later that day. It is never
  taken as claimed, and a failed claim leaves the account's sign-in
  alone.

The rewards center in the client (奖励中心, the embedded
`zcode.z.ai/{cn|en}/rewards` page) is the referral program's website,
separate from these gift plans; its rewards are claimed on that page.

An account added with a GLM Coding Plan key has no ZCode session to claim
with (*ineligible*).

**No ZCode session.** A card read with a key, or with a sign-in whose
ZCode session has run out (it can't be renewed), sets aside a line named
"ZCode gift plans (-Trial models) need ZCode's sign-in", with why in its
display: such an account reads no gift and lists no `-Trial` entries.
Sign in again with ZCode to get them back. A gift read that fails
otherwise is asked again a minute later, not ten.

## Models

The models are the ones ZCode offers for the account's plan. They come
from ZCode's provider config: the release zcode.z.ai names, or an
installed ZCode's copy if that one is newer (since **0.1.86**, each
model's `inputFormat` flags — `supportsImage`, `supportsVideo`,
`supportsAudio`, `supportsPdf` — are carried into `capabilities.input` and
`modalities.input`, so multimodal models such as `GLM-5.4` and
`GLM-5.3-Flash` accept video and PDF input in magpie). The list is kept for
10 minutes. When the config can't be read, the plugin falls back to this list
(and magpie keeps the list it was told last, unless the account's gift
plans add `-Trial` entries, which are told as read):

| Model | Context | Output | Efforts |
|---|---|---|---|
| GLM-5.3 | 1M | 128K | low, high, max |
| GLM-5.3-Flash | 1M | 128K | low, high, max |
| GLM-5.2 | 1M | 128K | none, high, max |
| GLM-5-Turbo | 200K | 64K | none, high |

The Start Plan's config has all of these except GLM-5.3. An account
with no GLM Coding Plan lists the models its gift plans' balance names,
under each model's own name, as ZCode does (the Start Plan's GLM-5.3
bucket makes GLM-5.3 a model), since all of its requests go to the gift
anyway. A config model the balance doesn't name is left out: an account
whose Start Plan holds only GLM-5.3-Flash lists GLM-5.3-Flash (and its
-Trial entry), not GLM-5.2 or GLM-5-Turbo. Only a balance that names no
model leaves the config's list standing.

A gift plan's models appear again as `<model>-Trial` entries, so a
request can spend the gift's quota on purpose. A trial entry is listed
while any live bucket serves its model, spent buckets included (a spent
entry answers 429 rather than vanishing mid-session). Since 0.1.80 a trial
entry is spelled as ZCode's config spells the model, not only as this
plugin's own table does: a model ZCode added since the table was written
(GLM-5.4) goes by the catalog's spelling (GLM-5.4-Trial), where a bucket's
lowercased name went as it came (glm-5.4-Trial). With ZCode's config out of
reach the bucket's spelling is still all there is.

Two plans can give one model (ZCode Trust Build and the Start Plan both
give GLM-5.3-Flash). The server picks the bucket, so the usage card
counts the model on its live bucket, the least used, and sets a spent
sibling aside. A spent sibling never makes the model, or the account,
look used up while another bucket still has quota.
