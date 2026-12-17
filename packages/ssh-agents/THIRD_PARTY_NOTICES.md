# Third-party notices

## Magpie page bridge

`ui/bridge.js` is the readable page bridge from [yetone/magpie](https://github.com/yetone/magpie) (`internal/gui/pagebridge.js`), included so the plugin page and the host UI look and theme like Magpie's own window.

```text
MIT License

Copyright (c) 2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Agent icons

The agent and maker icons embedded in `ui/app.js` (the monochrome SVGs and the `COLOR_SVG` data URLs: `claude`, `codex`, `dsh`, `claude-color`, `openai`, `gemini-color`, `deepseek-color`, `xai`, `qwen-color`, `kimi`, `zhipu-color`, `minimax-color`, `mistral-color`, `mimocode`, `stepfun`) are taken from [yetone/magpie](https://github.com/yetone/magpie) (`internal/gui/assets/icons/`), which imported them from [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons) (MIT, Copyright (c) 2023 LobeHub), so the rows and model list draw the same icons as Magpie's own pages without separate icon files. Provider icons are not bundled: the page requests `providers:list` through Magpie's page bridge. Unknown providers fall back to embedded local icons or a colored initial.

```text
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The Claude, Codex, Grok, OpenCode and DeepSeek marks belong to their respective owners and are used only to identify those agents. `dsh` (DeepSeek Harness) uses DeepSeek's logo, as Magpie does.
