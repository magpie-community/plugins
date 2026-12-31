# magpie-oidc-gateway

A [magpie](https://usemagpie.ai) provider plugin for any LLM gateway that takes
OpenID Connect access tokens. You sign in once in the browser; magpie then
renews the token by itself and offers the gateway's models to every agent.

Nothing about a gateway or an identity provider is built in: every value comes
from the plugin's settings.

## What you need

- A gateway that takes `Authorization: Bearer <access token>` and speaks
  Anthropic Messages, OpenAI Chat Completions or OpenAI Responses.
- An OpenID Connect application that is public (no client secret), allows the
  authorization code flow with PKCE and refresh tokens, and has a redirect URI
  on this computer, such as `http://127.0.0.1:8080/callback`.

## Install

```sh
magpie plugin add github:tuxtof/magpie-oidc-gateway
```

or, from a checkout, `magpie plugin add ./magpie-oidc-gateway`.

## Settings

Fill in the form under **Settings › Plugins**, then sign in from **Plugins**.

| Setting | Required | Default | |
|---|---|---|---|
| `baseURL` | yes | | The gateway's address before `/models`, `/messages`, `/chat/completions` or `/responses` |
| `issuer` | yes | | The OpenID Connect issuer; its endpoints are discovered |
| `clientId` | yes | | The application's client ID |
| `redirectUri` | yes | | Exactly as registered: `http://`, on `127.0.0.1`, `localhost` or `[::1]`, with a port |
| `scopes` | | `openid offline_access` | Separated by spaces; add those your gateway asks for |
| `apiFormat` | | `anthropic` | `anthropic`, `openai-chat` or `openai-responses` |
| `providerId` | | `oidc-gateway` | Agents name models as `<providerId>/<model>` |
| `name` | | `OIDC Gateway` | The name magpie shows |
| `models` | | `{}` | Optional limits, or models the gateway doesn't list |

The same from a terminal:

```sh
magpie plugin options magpie-oidc-gateway '{
  "baseURL": "https://gateway.example.com/v1",
  "issuer": "https://id.example.com/oauth2/default",
  "clientId": "my-application",
  "redirectUri": "http://127.0.0.1:8080/callback",
  "scopes": "openid offline_access"
}'
magpie plugin login oidc-gateway
```

### Models

The list is read from `GET <baseURL>/models`. An entry in `models` is laid over
the gateway's own, or added when the gateway doesn't list it:

```json
{ "my-model": { "name": "My model", "context": 200000, "output": 32000, "images": true, "tools": true, "reasoning": true } }
```

Every field is optional.

## Sign-in and tokens

- The sign-in uses the authorization code flow with PKCE, `state` and `nonce`.
- If the redirect URI's port is in use, the sign-in stops and says so. It never
  moves to another port, which the identity provider would refuse.
- magpie keeps the tokens in its `plugin-auth.json` (mode 600). They are never
  in the plugin's settings.
- The access token is renewed two minutes before it runs out, and each
  new refresh token replaces the last. When the identity provider refuses to
  renew it, magpie asks you to sign in again.
- Changing the gateway URL, the issuer, the client ID or the provider ID needs a
  new sign-in, so a token never goes to a gateway it wasn't obtained for.
- magpie names the account by the email in the ID token, else in the access
  token. Without either it shows the user name or the provider's own user ID;
  many identity providers need the `email` scope to send the email. An account
  that shows its user ID gets its email at the next renewal that has one.
- After `magpie plugin login` in a terminal while magpie is already running, its
  model list can stay empty and requests fail with "no endpoint configured".
  Restart magpie, or sign in from its window instead.

## Limits

- One gateway per installation.
- Applications with a client secret aren't supported.

## Development

```sh
bun test
```

The tests use a fake identity provider and a fake gateway on this computer.

## License

MIT
