# Freefall

Pick a vision model for [Freefall](https://github.com/walidboulanouar/freefall)'s Python planner on Magpie's Agents page. Screen frames, task text and accessibility context can reach the chosen upstream provider. Use Freefall's Private mode to limit capture to one app.

1. Install the plugin with `magpie plugin add @magpie-community/agent-freefall`. For a checkout, use `magpie plugin add ./packages/agent-freefall` instead.
2. Choose a model in **Agents → Freefall** or run `magpie freefall <provider>/<model>`. For a source install, activate Freefall's `.venv` first.
3. Quit Freefall and start `freefall serve` without `--provider`. Leave it running and open Freefall.app at its default local brain address. Start in Dry-run. Restart the brain after switching models or disconnecting.

The stock Mac app passes its own `--provider` when starting a brain. It uses an existing brain if one is listening. Its model picker and recipient label can still reflect the app's own settings. Check the actual destination in Magpie before sharing your screen.

Magpie sets `provider` to `openai-compatible:<provider>/<model>` and `base_urls.openai-compatible` to its local `/agent/freefall/v1` endpoint in `~/.config/freefall/config.toml`. This endpoint also applies to other uses of the same compatible vendor. `FREEFALL_PROVIDER`, `FREEFALL_OPENAI_COMPATIBLE_BASE_URL` and explicit flags take precedence. The local gateway requires no key. Unset `OPENAI_COMPATIBLE_API_KEY` and any custom key variable for that vendor to avoid forwarding an unrelated credential to the gateway.

`magpie freefall disconnect` restores the previous settings. The plugin writes no credentials and leaves speech, Live mode, decision settings and input permissions to Freefall.
