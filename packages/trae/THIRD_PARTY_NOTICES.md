# Third-party notices

This package is MIT-licensed. Part of `agentv3.mjs` is ported from another
MIT-licensed project, and part of `v5bridge.mjs` is adapted from an
Apache-2.0 one. Their notices follow.

## shuishuipingan/trae2api-hub

- https://github.com/shuishuipingan/trae2api-hub, `trae_agent_v3.py`
- The agent task's wire format, the reading of its event stream (`visible`,
  from `_visible_events`), the tool labels (`toolLabel`, `resolveName`,
  `unwrapCall`, from `_tool_label` and `_unwrap_tool_call`) and the image
  upload's calls (`uploadImage`, from `upload_image`).

MIT License

Copyright (c) 2026 Trae2API-Hub contributors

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

## taylorpelisse/Trae-mouth

- https://github.com/taylorpelisse/Trae-mouth, `app/upstream/native_v5.py`
- The wording of the tool rule at the end of a v5 prompt (`toolRule`, from
  `TOOL_PROTOCOL_RULE`), how a refused call is told apart in the history
  events, and the reminder sent after one (from `retry_rule`).
- Changed here: rewritten in JavaScript, tools go by the client's own names,
  the example uses the first declared tool, and the reminder is a follow-up
  message on the same context.

Licensed under the Apache License, Version 2.0. Its text is in
`LICENSES/Apache-2.0.txt`.
