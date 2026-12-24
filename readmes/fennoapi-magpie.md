# FennoAPI for Magpie and OpenCode

Use a FennoAPI key to load the chat models available to your account. The plugin connects to `https://api.fenno.ai` by default and selects the API protocol for each model. [Create or copy a FennoAPI key](https://api.fenno.ai/keys).

## Magpie

Install the plugin from npm and sign in. Paste your FennoAPI key when prompted.

```sh
magpie plugin add npm:fennoapi-magpie
magpie plugin login fennoapi
```

Refresh the model list to see which models your key can access.

```sh
magpie provider models fennoapi
```

In Magpie’s model picker, select a model under **FennoAPI** and assign it to a client such as Codex or Claude Code.

On macOS, if you installed only the desktop app, replace `magpie` in these commands with `/Applications/magpie.app/Contents/MacOS/magpie`.

If your npm mirror returns a 404 during Magpie’s security advisory check, run `magpie plugin registry https://registry.npmjs.org/` and retry the install. Run `magpie plugin registry default` afterward to restore Magpie’s default registry selection.

### Usage and accounts

- Open **Usage** in Magpie or run `magpie quota fennoapi` to check your wallet balance, subscription usage, or key limits. The details depend on how your key is billed.
- To add another key, run `magpie plugin login fennoapi` again. Magpie saves each account separately, and the plugin loads the models available to each key.
- If sign-in reports that no chat models are available, check your key’s group, subscription status, and model permissions on the [API keys page](https://api.fenno.ai/keys).

The plugin displays errors and usage labels in Chinese when Magpie’s language is Chinese and in English for all other languages. Refresh **Usage** after switching languages. Custom plan names appear as configured in FennoAPI.

### Install from GitHub or a local directory

To install from GitHub, use the following command, then sign in and refresh the model list as described above.

```sh
magpie plugin add github:fennoai/fenno-magpie-plugin
```

For a local installation, clone the repository or extract the ZIP archive. Run `magpie plugin add .` in the directory containing `package.json`, then sign in and refresh the model list. Keep the directory in place because Magpie loads the plugin directly from it.

## OpenCode

Clone the plugin repository.

```sh
git clone https://github.com/fennoai/fenno-magpie-plugin.git
```

Add the entry for your version of OpenCode to the `plugin` array in `opencode.json`. Replace the example path with the absolute path to your clone and keep any existing plugins. Error messages follow your system language.

### OpenCode 2.x

Point OpenCode to the plugin directory.

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin"]
}
```

Run the following command and paste your FennoAPI key when prompted. You can also set the `FENNO_API_KEY` environment variable before starting OpenCode.

```sh
opencode auth login fennoapi --method key
```

Run `opencode models` and look for model IDs starting with `fennoapi/`.

### OpenCode 1.x

Point OpenCode to the `index.mjs` entry file.

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin/index.mjs"]
}
```

Set `FENNO_API_KEY` in the environment where you start OpenCode. Run `opencode models fennoapi` to list available models. Restart OpenCode after changing the key.
