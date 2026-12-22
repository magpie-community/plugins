# magpie-agy-expanded-batch

A standalone Magpie gateway middleware for NewMax. It fixes two problems at the request boundary,
without changing Magpie's official provider plugins or their files.

一个独立的 Magpie 网关中间件，专门处理 NewMax 经 Magpie 时的两个问题；不改官方插件文件，官方包怎么更新都不影响它。

## Problems / 解决的两个问题

### 1. `409` after a batch tool call / 批量工具调用后 409

NewMax expands one batch tool call (`newmax_read_files`, `newmax_write_files`, `newmax_run_commands`)
into several native calls whose ids carry a suffix:

```
toolu_xxx              ← the call the bridge issued
toolu_xxx_read_1       ← appended ids
toolu_xxx_read_2
```

The `agy-cli` bridge only remembers the one call it issued. When a continuation sends the expanded
results back, it sees results it cannot match and refuses the whole turn:

```
409 some tool results do not belong to the active response
```

Each expanded group is folded back into the single call the bridge issued: the head id is kept,
member ids are removed, their results are merged in order. A turn that mixes Bash with a batch group,
or one with several batch groups, is handled; a group whose results are incomplete is left untouched,
so nothing is half-folded.

### 2. `自动续执行已停止` / a turn NewMax counts as unfinished

NewMax re-asks a turn in two shapes, up to two times (`MAX_AUTO_CONTINUATION_TURNS = 2`), and then
replaces the turn with:

> ⚠️ 自动续执行已停止，未能补齐最终结果。

- no visible text at all, only tool calls — an empty continuation (`tool-only`);
- a reply that only narrates progress ("我先…", "接下来…", "我会…").

1.1 asked the model not to narrate progress, and the model answered by ending turns with nothing but
tool calls — the other failing shape. 1.2 asks for the opposite of both failures:

- every turn carries one short visible line, written as a fact (`已改好 X，下一步跑 Y`);
- the openers NewMax counts as progress are named and avoided;
- closing promises ("我会…", "最后…") are forbidden;
- on an auto-continue prompt the same rule is re-stated with the turn number.

When the previous assistant turn carried nothing but tool calls, the rule adds one reminder that the
client already counted that turn as empty.

It can only steer the model's next reply; it does not invent text the model never produced.

## Install / 安装

```sh
magpie plugin add magpie-agy-expanded-batch
# or from this repository
magpie plugin add github:lumiai101/magpie-agy-expanded-batch
# or from a local folder
magpie plugin add ./magpie-agy-expanded-batch
```

Reload after editing:

```sh
magpie plugin off magpie-agy-expanded-batch
magpie plugin on magpie-agy-expanded-batch
```

## Scope / 生效范围

- protocol `anthropic` (or unspecified);
- a NewMax client, recognised by Magpie as `agent=newmax` (the client name is also checked);
- folding applies when the model name contains `agy-cli/`;
- the closing rule applies when the last user turn carries tool results, or is one of NewMax's
  `（系统自动续 N）` / `(System auto-continue N)` prompts.

Requests from other clients, plain user turns and non-`anthropic` protocols are left untouched.

## Verify / 验证

```sh
node --test test/batch.test.mjs test/middleware.test.mjs
magpie plugin list        # gateway middleware  onRequest
```

End-to-end checks:

- 21/21 unit tests pass (`node --test test/batch.test.mjs test/middleware.test.mjs`);
- 1.1.0: a real `agy-cli/gemini-4-neon` request in the expanded shape returned `200` and the model
  read the merged `AAABBB`;
- 1.1.0: in a real NewMax session the closing rule reached the model on a tool-result turn;
- 1.2.0: the injected rule is visible on tool-result turns of a live NewMax session.

## Limits / 限制

- It changes the request only; replies, tool execution and history stay the client's.
- The closing rule is visible to the model, not saved into NewMax's history.
- An unknown expanded tool has its ids folded but keeps its own name and arguments.
- The plugin registers no provider and claims no provider id.

## License

MIT
