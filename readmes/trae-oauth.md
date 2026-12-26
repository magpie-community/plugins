# TRAE-OAuth

Trae CN / Trae Global as a provider for [Magpie](https://github.com/yetone/magpie) (and OpenCode).

npm package: `trae-oauth`. A fork of [`@magpie-community/opencode-trae-auth`](https://github.com/magpie-community/plugins/tree/main/packages/trae) 0.2.97. I made it because on Dec 26, 2026 Trae CN started answering every request from outside its own client with `403 4011 access_rejected [U002]`, and upstream decided not to carry the workarounds. The fixes are small, so here they are.

Unofficial. Not reviewed by magpie. It works as of 2026-12-27 and will probably break again the next time Trae changes something.

## What was wrong

Every trae-cn model failed with:

```
HTTP 403 {"code":4011,"message":"access_rejected [U002]"}
```

The accounts were fine, the official Trae app still talked, signing in again didn't help. Digging through the agent-v3 wire protocol turned up a handful of gates that all return the same 4011:

- `create_agent_task` wants a reasonably long `available_tool_list`. Send an empty one and you get 4011. This plugin sent `[]`. It now pads the list to 16 entries and throws away any call to a placeholder name on the way back, so the client never sees a tool it didn't declare.
- `user_input` (the JSON field, not the prompt text) has a ~1 MiB ceiling. The old body put the whole prompt there twice, once in `query` and once in `text_content`, which made it look like a 512 KiB prompt limit. It isn't: the model reads `render_context.variables.raw_input`, which takes the full prompt (tried up to 4 MB). So the full prompt stays there, and `user_input` keeps a head+tail excerpt clamped under 950 KB.
- Requests over 3.8 MB of prompt text get a local `400 context_length_exceeded` instead. Magpie understands that as an overflow, sends the request to another member of the routing group, and doesn't put the account in the 30-minute penalty box. Before, the oversized request got 4011, the plugin reported it as a rate limit, and both trae-cn accounts went to sleep for half an hour.
- The plugin also sends client-shaped `X-Helios` / `X-Medusa` headers and reports itself as client 3.4.44.
- A turn that ends empty or gets cut early is retried (up to twice) while nothing has been emitted yet. `turn_cut_early` no longer counts as an account refusal.
- Small hardening: SSE lines capped at 4 MB, enterprise direct endpoints only over https, `uiPromptOf` won't slice a UTF-8 character in half.

If you want the measurements, the audit notes and the stuff I knowingly left alone, they're in [`CHANGELOG-own.md`](CHANGELOG-own.md). The diff against 0.2.97 is [`patches.diff`](patches.diff). Upstream's own docs are kept as [`UPSTREAM-README.md`](UPSTREAM-README.md).

## Install

```sh
magpie plugin rm @magpie-community/opencode-trae-auth@latest

# pick one
magpie plugin add github:mojingjing-git/Trae-Oauth
# magpie plugin add trae-oauth      (npm, once published)
# magpie plugin add F:\path\to\this\folder      (local checkout)
```

Your existing sign-ins are reused, no need to log in again. Restart Magpie. Then tick the models you want under Trae CN and call them as `trae-cn/<model>`, or put `trae-cn/<model>` in a routing group with your other providers.

One thing worth knowing: the `contexts` value in `providers.json` is in tokens, while Trae's `user_input` gate is in bytes. If you want everything to stay on Trae, keep the context around 100k tokens; if you leave it at 512k, the occasional giant request just overflows to another group member.

## Things that might bite you

- These are protocol compatibility hacks, not magic. If Trae tightens the checks, this stops working.
- Fake `X-Helios` / `X-Medusa` headers are exactly what upstream didn't want to merge, since they stand in for a signature the desktop client produces. Use your own judgement and your account's terms.
- Tested on Trae CN, Magpie 0.1.7771, Windows, mostly `deepseek-v4.1-flash-*`. Trae Global is upstream code with only the SSE cap applied.
- Performance: there is a known quadratic path in the streamed-text tool parser (`TextTools.push`). It only matters for very long tool calls written as plain text; nothing else in the hot path is slow.

## Credits

MIT. Based on [`magpie-community/plugins`](https://github.com/magpie-community/plugins) `packages/trae`, © 2026 magpie-community contributors, which ports parts of [`shuishuipingan/trae2api-hub`](https://github.com/shuishuipingan/trae2api-hub). See [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

---

## 中文

Magpie 的 Trae CN / Trae Global 供应商，基于社区版 `@magpie-community/opencode-trae-auth@0.2.97` 的自维护 fork。

起因是 2026-12-26 起 Trae CN 对所有非官方客户端请求一律返回 `403 4011 access_rejected [U002]`，社区版后来虽然补了客户端头，但请求仍然会撞别的东西。这个版本修了这些：

- `available_tool_list` 太短会被拒：现在补到 16 项，同时把占位名放回响应前过滤掉，不会把不存在的工具调用甩给 Codex。
- `user_input` 的 JSON 超过约 1 MiB 会 4011：以前 prompt 在那儿放了两份，看起来像 512 KiB 的文本上限。实际上模型读的是 `render_context.variables`，单独放全文 4 MB 都能过。现在完整 prompt 放那里，`user_input` 只留头尾截断版（序列化后 ≤ 950 KB）。
- 提示词超过 3.8 MB 时本地直接回 `400 context_length_exceeded`，Magpie 会按 overflow 切到路由组里别的供应商，不再把 trae-cn 冷却 30 分钟。
- 补 `X-Helios` / `X-Medusa` 等客户端头，修空回合/断流重试，给 SSE 加 4 MB 上限，企业直连只允许 https。

安装、注意事项和英文版在上面的正文里。详细的改动记录和测量数据见 [`CHANGELOG-own.md`](CHANGELOG-own.md)，相对上游 0.2.97 的完整 diff 见 [`patches.diff`](patches.diff)。仓库内置的上游原版文档在 [`UPSTREAM-README.md`](UPSTREAM-README.md)。

这不是 magpie 官方插件，也不承诺兼容性；协议变了就要再修。用不用、合不合规，自行判断。
