# Magpie Team Manager (`magpie-key-portal`)

English | [简体中文](README.zh-CN.md)

An all-in-one [Magpie](https://usemagpie.ai) page plugin for teams sharing a Magpie gateway: **self-service gateway keys (Email OTP & Feishu/Lark OAuth v3 PKCE)**, **built-in model/quota/health overview**, **model degradation email alert subscriptions**, and **scheduled fingerprint checks** — with **zero external npm dependencies** (runs natively on Bun and Node.js ≥ 22.5).

## Features

- **Dual-Port Security Isolation**
  - **Admin Backend (`127.0.0.1:3496`, Magpie Web sidebar: Team Manager)**: Mounted via `magpie.page.service`, protected by Magpie Web authentication and a per-session `X-Portal-Admin-Token` injected into the sandboxed iframe. Loopback-only.
  - **Public Member Portal (`127.0.0.1:3497`, prefix `/_register`)**: Exposed behind Caddy / Nginx for team members. Admin routes are never mounted on this port.
- **Unified Identity, External Approval & 1:N Multi-Key Management**
  - **Email OTP (Zero-Dependency SMTP)**: Built-in SMTPS (465) and STARTTLS (587) client supporting `AUTH PLAIN` / `AUTH LOGIN`, built-in test email sender, strict domain allowlist, `+` alias blocking, and per-email / per-IP rate limits.
  - **Feishu / Lark OAuth v3 + PKCE (`S256`)**: Supports `state` cookie binding, enterprise email & tenant ID (`allowedTenantKeys`) verification, and one-click offboarding sync that disables **all** keys owned by resigned or frozen members.
  - **External Email Approval Mode**: Internal domains and Feishu tenant members auto-pass, while external emails verify OTP and queue for manual admin approval with explicit Key Group and quota assignment.
  - **1:N Multi-Key Quotas**: Configure a global default key quota plus per-member overrides; members can self-issue labeled keys (e.g. `alice-work`, `alice-ci`) and rotate each key independently; admins can bind existing legacy gateway keys under a member.
- **Native Magpie Key Groups Integration**
  - Talks strictly to Magpie's loopback Management API (`/v1/magpie/admin/gateway-keys/*`) without editing `caller-keys.json`.
  - Clone permissions from any existing gateway key in one click, manage model allowlists, account-group exclusions (e.g. `!@group-id`), `quotas` access, cost/token budgets, and concurrency/session limits via disabled template anchor keys (`[portal-template] <group>`).
  - **Fail-Closed Default Guard**: Self-service key claiming refuses requests if no default template group is configured.
  - **Zero Plaintext Secret Storage**: Only `key_id` and masked previews are stored in SQLite; full `sk-magpie-key-...` values are returned once on creation or rotation.
- **Built-in Model, Quota & Health Overview**
  - Logged-in members inspect their own permitted models & client restrictions, live subscription quota windows, **Model Fingerprint** history timelines (per-account breakdown, top candidate confidences, per-sample TTFT table), and **Pelican Lab** artwork archives — without manually pasting gateway keys.
- **Model Degradation Email Alerts & Scheduled Fingerprint Checks**
  - **Edge-Triggered Alerting with Cooldown**: Silent baseline seeding on first run, edge-triggered notifications for active-account fingerprint degradation (`suspect`), recovery (`match`), and Pelican inspection failures, with configurable cooldown.
  - **Role-Scoped Delivery**: Admins receive full alerts with active upstream account details; members self-subscribe per model in the portal and only receive alerts for models their active keys are allowed to access (strictly enforcing `!@accountGroup` exclusions, never exposing upstream account names).
  - **Scheduled Fingerprint Runs**: Configure target models, cadence (hours), and per-active-account expansion to automatically invoke a local `@magpie-community/page-fingerprint` service over loopback (`127.0.0.1:3488`).

## Optional Companion Plugins

All portal, SMTP, OAuth, SQLite, alerting, and scheduling capabilities are built directly into this plugin with zero npm dependencies. Model test results are read from optional local plugins when installed:

| Companion Plugin | Role | Behavior if Not Installed |
|---|---|---|
| `@magpie-community/page-fingerprint` | Runs model fingerprint sampling (`127.0.0.1:3488`, writes `fingerprint/jobs/*.json`) | Fingerprint charts and scheduled fingerprint runs stay unavailable; all other features work normally |
| Pelican Lab (`pelican-bench`) | Writes scheduled benchmark archives to `pelican-bench/monitor.json` | Pelican history and alerts are omitted; all other features work normally |

## Installation & Setup

### 1. Install on your Magpie gateway host

```bash
magpie plugin add github:Boomboomdunce/magpie-key-portal
```

### 2. Create a minimal-privilege local admin key

Create a dedicated gateway key with no model permissions and `admin=local` only:

```bash
magpie gateway-key add key-portal-admin
# Save the printed key ID and sk-magpie-key-... secret
magpie gateway-key models <key-id> none
magpie gateway-key admin <key-id> local
```

### 3. Reverse-proxy only the Public Portal port (`:3497`)

Example Caddy configuration (never expose `:3496`):

```caddyfile
redir /_register /_register/ 302
handle /_register/* {
	reverse_proxy 127.0.0.1:3497
}
```

### 4. Configure in Magpie Web

Open Magpie Web → sidebar **Team Manager**:
1. **Overview & Connection**: Paste the `admin=local` key, test the connection, and set the public portal / gateway URLs.
2. **Template Groups & Permissions**: Clone permissions from an existing key or define a new group, then mark it as the default group.
3. **Email SMTP & Feishu**: Set allowed company domains, configure SMTP (465/587) and/or Feishu OAuth, and verify with the built-in test tools.
4. **Health Monitor & Alerts** *(optional)*: Set admin alert emails, enable member self-subscriptions, and configure scheduled fingerprint checks.

### Optional: Standalone CLI

```bash
PORTAL_ADMIN_PORT=3496 \
PORTAL_PUBLIC_PORT=3497 \
PORTAL_PREFIX=/_register \
MAGPIE_GATEWAY_URL=http://127.0.0.1:3425 \
node server/cli.mjs
```

## Security Model

- Admin port binds `127.0.0.1:3496` only and requires `X-Portal-Admin-Token`.
- Public port (`127.0.0.1:3497`) mounts no admin endpoints; POST mutations require same-origin + `X-Portal-Action: 1`.
- Scheduled fingerprint triggers enforce loopback-only target URLs (`127.0.0.1` / `localhost` / `::1`).
- Config secrets (`adminKey`, SMTP password, Feishu App Secret) are stored in `config.json` (`0600`) and redacted in all API responses.

## Testing

Zero-dependency test suites run on both Node.js (≥ 22.5) and Bun:

```bash
npm test
# or
bun test
```

## License

MIT
