import assert from "node:assert/strict";
import test from "node:test";
import { cutShortNote, droppedNote, guardToolResponse } from "./tool-response.mjs";

const encoder = new TextEncoder();

for (const type of [
  "custom_tool_call",
  "computer_call",
  "local_shell_call",
  "shell_call",
  "mcp_call",
  "apply_patch_call",
]) {
  test(`Responses rejects unsupported ${type} in JSON and streaming snapshots`, async () => {
    const item = { type, name: "undeclared_command", call_id: "call1", input: "run" };
    const json = await guardToolResponse(Response.json({ output: [item] }), "responses", policy);
    assert.equal(json.status, 502);
    assertError("responses", await json.json(), false);
    for (const data of [
      { type: "response.output_item.added", item },
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { output: [item] } },
    ]) {
      const response = await guardToolResponse(
        sse(event(data) + terminal("responses")),
        "responses",
        policy,
      );
      const text = await response.text();
      assert.doesNotMatch(text, /undeclared_command/);
      assertError("responses", parse(text)[0].data);
    }
  });
}
const policy = {
  declared: new Set(["Bash", "Read"]),
  injected: new Set(["bash", "read", "shell"]),
};
const protocols = ["chat", "responses", "anthropic"];
const event = (data, name) =>
  `${name ? `event: ${name}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
const terminal = (protocol) =>
  event(
    protocol === "chat"
      ? "[DONE]"
      : { type: protocol === "responses" ? "response.completed" : "message_stop" },
  );
const chat = (delta, finish_reason = null, index = 0) => ({
  choices: [{ index, delta, finish_reason }],
});
const call = (name, index = 0, args = "{}") => ({
  index,
  id: `call-${index}`,
  type: "function",
  function: { name, arguments: args },
});
const tool = (protocol, name) =>
  protocol === "chat"
    ? call(name)
    : protocol === "responses"
      ? { type: "function_call", name, call_id: "call", arguments: "{}" }
      : { type: "tool_use", name, id: "call", input: {} };
function snapshot(protocol, names) {
  const tools = names.map((name) => tool(protocol, name));
  if (protocol === "chat")
    return { choices: [{ message: { role: "assistant", tool_calls: tools } }] };
  return protocol === "responses" ? { output: tools } : { type: "message", content: tools };
}
function streamSnapshot(protocol, names) {
  if (protocol === "chat")
    return chat({ tool_calls: names.map((name, index) => call(name, index)) }, "tool_calls");
  if (protocol === "responses")
    return { type: "response.completed", response: snapshot(protocol, names) };
  return { type: "message_start", message: snapshot(protocol, names) };
}
function namesIn(protocol, data) {
  if (protocol === "chat")
    return data.choices
      .flatMap((choice) => (choice.message ?? choice.delta)?.tool_calls ?? [])
      .map((value) => value.function.name);
  return (
    protocol === "responses" ? (data.response ?? data).output : (data.message ?? data).content
  ).map((value) => value.name);
}
// The calls a reply (JSON, or every SSE frame's data) hands the agent, and
// the text it says.
function callsIn(protocol, values) {
  return values.flatMap((data) => {
    if (protocol === "chat")
      return (data.choices ?? [])
        .flatMap((choice) => (choice.message ?? choice.delta)?.tool_calls ?? [])
        .map((value) => value.function.name);
    const items =
      protocol === "responses"
        ? [...((data.response ?? data).output ?? []), ...(data.item ? [data.item] : [])]
        : [
            ...((data.message ?? data).content ?? []),
            ...(data.content_block ? [data.content_block] : []),
          ];
    return items
      .filter((item) => ["function_call", "tool_use", "server_tool_use"].includes(item.type))
      .map((item) => item.name);
  });
}
function textIn(protocol, values) {
  if (protocol === "chat")
    return values
      .flatMap((data) => data.choices ?? [])
      .map((choice) => (choice.message ?? choice.delta)?.content ?? "")
      .join("");
  // A stream's text is its deltas; a reply or snapshot's is its text parts.
  const deltas = values.filter((data) =>
    protocol === "responses"
      ? data.type === "response.output_text.delta"
      : data.type === "content_block_delta" && data.delta?.type === "text_delta",
  );
  if (deltas.length)
    return deltas.map((data) => (protocol === "responses" ? data.delta : data.delta.text)).join("");
  const snapshot = values
    .map((data) =>
      protocol === "responses" ? (data.response ?? data).output : (data.message ?? data).content,
    )
    .filter(Array.isArray)
    .at(-1);
  return (snapshot ?? [])
    .flatMap((item) =>
      protocol === "responses"
        ? item.type === "message"
          ? item.content.map((part) => part.text)
          : []
        : item.type === "text"
          ? [item.text]
          : [],
    )
    .join("");
}
const frameData = (text) =>
  parse(text)
    .map((frame) => frame.data)
    .filter((data) => data && data !== "[DONE]");
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One call streamed the way Zen streams it. Chat's is step-5-preview-free's
// own shape (2026-10-11): the name whole in the first delta with empty
// arguments, the arguments in pieces, and two tool_calls finishes.
function toolStream(protocol, name) {
  if (protocol === "chat") {
    const id = { id: "chatcmpl-1", model: "step-5-preview-free" };
    return (
      event({ ...id, choices: [{ index: 0, delta: { role: "assistant", content: "" } }] }) +
      event({
        ...id,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_773767abbc494d2a82872502",
                  type: "function",
                  function: { name, arguments: "" },
                },
              ],
            },
          },
        ],
      }) +
      ["", "{", '"command": "ls"', "}"]
        .map((part) =>
          event({
            ...id,
            choices: [
              { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: part } }] } },
            ],
          }),
        )
        .join("") +
      event({ ...id, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) +
      event({
        ...id,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }) +
      "data: [DONE]\n\n"
    );
  }
  if (protocol === "responses") {
    const item = { id: "fc_1", type: "function_call", call_id: "call_1", name, arguments: "" };
    const done = { ...item, arguments: '{"command":"ls"}', status: "completed" };
    const where = { item_id: "fc_1", output_index: 0 };
    return [
      { type: "response.created", response: { id: "r1", status: "in_progress", output: [] } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress" },
      },
      { type: "response.function_call_arguments.delta", ...where, delta: '{"command":' },
      { type: "response.function_call_arguments.delta", ...where, delta: '"ls"}' },
      { type: "response.function_call_arguments.done", ...where, arguments: '{"command":"ls"}' },
      { type: "response.output_item.done", output_index: 0, item: done },
      { type: "response.completed", response: { id: "r1", status: "completed", output: [done] } },
    ]
      .map((value) => event(value, value.type))
      .join("");
  }
  return [
    {
      type: "message_start",
      message: { id: "m1", type: "message", role: "assistant", content: [] },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t1", name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"command":' },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '"ls"}' },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]
    .map((value) => event(value, value.type))
    .join("");
}
// An event no undeclared name can explain: a call of a kind the agent
// can't be handed, beside a declared one.
function badMixed(protocol) {
  if (protocol === "chat")
    return chat({ tool_calls: [call("Read"), { ...call("x", 1), type: "custom" }] }, "tool_calls");
  if (protocol === "responses")
    return {
      type: "response.completed",
      response: { output: [tool(protocol, "Read"), { type: "custom_tool_call", name: "x" }] },
    };
  return { type: "message_start", message: { content: [tool(protocol, "Read"), 5] } };
}
function sse(text, { chunkSize = 31, headers = {}, status = 200 } = {}) {
  const bytes = encoder.encode(text);
  let offset = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) return controller.close();
        const end = Math.min(offset + chunkSize, bytes.length);
        controller.enqueue(bytes.slice(offset, end));
        offset = end;
      },
    }),
    { status, headers: { "content-type": "text/event-stream", ...headers } },
  );
}
function parse(text) {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r\n\r\n|\n\n|\r\r/)
    .filter(Boolean)
    .map((frame) => {
      const lines = frame.split(/\r\n|\r|\n/);
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      return {
        name: lines
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim(),
        data: !data || data === "[DONE]" ? data : JSON.parse(data),
      };
    });
}
function assertError(protocol, data, stream = true) {
  if (protocol === "chat") assert.equal(data.error.type, "upstream_error");
  if (protocol === "responses") {
    if (stream) {
      assert.equal(data.type, "error");
      assert.equal(data.code, "undeclared_tool");
    } else {
      assert.equal(data.error.type, "upstream_error");
      assert.equal(data.error.code, "undeclared_tool");
    }
  }
  if (protocol === "anthropic") {
    assert.equal(data.type, "error");
    assert.equal(data.error.type, "api_error");
  }
  assert.equal(typeof (data.message ?? data.error?.message), "string");
}
async function withTimeout(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("stream waited for EOF")), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function openSource(text, cancel = () => {}) {
  let controller;
  let pulls = 0;
  const response = new Response(
    new ReadableStream(
      {
        start(value) {
          controller = value;
        },
        pull(value) {
          pulls++;
          if (pulls === 1) value.enqueue(encoder.encode(text));
        },
        cancel,
      },
      { highWaterMark: 0 },
    ),
    { headers: { "content-type": "text/event-stream" } },
  );
  return {
    response,
    push: (value) => controller.enqueue(encoder.encode(value)),
    close: () => controller.close(),
    pulls: () => pulls,
  };
}

for (const protocol of protocols) {
  test(`${protocol}: JSON maps injected casing and retains declared names`, async () => {
    for (const names of [
      ["bash", "read"],
      ["Bash", "Read"],
    ]) {
      const result = await guardToolResponse(
        Response.json(snapshot(protocol, names)),
        protocol,
        policy,
      );
      assert.equal(result.status, 200);
      assert.deepEqual(namesIn(protocol, await result.json()), ["Bash", "Read"]);
    }
  });

  test(`${protocol}: JSON hands on unknown, non-injected, ambiguous and semantic aliases as called (#209)`, async () => {
    for (const [name, rules] of [
      ["unknown", policy],
      ["shell", policy],
      ["bash", { declared: new Set(["Read", "Bash", "BASH"]), injected: new Set(["bash"]) }],
      [
        "todowrite",
        { declared: new Set(["Read", "todo_write", "todo-write"]), injected: new Set() },
      ],
      ["bash", { declared: new Set(["Read"]), injected: new Set(["bash"]) }],
    ]) {
      const response = await guardToolResponse(
        Response.json(snapshot(protocol, ["Read", name])),
        protocol,
        rules,
      );
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(callsIn(protocol, [body]), ["Read", name]);
      assert.equal(textIn(protocol, [body]), "");
    }
  });

  // #76, tkhs101's table of 2026-10-10, and #209, xiotbox's DSH sessions
  // of 2026-10-16/17 (pwsh declared): the names Zen's free models called
  // that the agent has no tool for, and no spelling of one either. Left
  // out, a reply of only such a call ended DSH's turn as a plain answer.
  // Each now reaches the agent as called, with its id and a tool-call
  // finish, so the agent answers it with its own unknown-tool error and
  // the model corrects it.
  test(`${protocol}: a call of a tool the agent doesn't have reaches it as called, with its id and a tool-call finish (#76, #209)`, async () => {
    const rules = {
      declared: new Set([
        "bash",
        "read",
        "edit",
        "glob",
        "grep",
        "write",
        "pwsh",
        "todo_write",
        "mcp__netcatty-external__list_hosts",
      ]),
      injected: new Set(),
    };
    const ids = (values) =>
      values.flatMap((data) => {
        if (protocol === "chat")
          return (data.choices ?? [])
            .flatMap((choice) => (choice.message ?? choice.delta)?.tool_calls ?? [])
            .map((value) => value.id)
            .filter(Boolean);
        const items =
          protocol === "responses"
            ? [...((data.response ?? data).output ?? []), ...(data.item ? [data.item] : [])]
            : [
                ...((data.message ?? data).content ?? []),
                ...(data.content_block ? [data.content_block] : []),
              ];
        return items
          .filter((item) => ["function_call", "tool_use"].includes(item.type))
          .map((item) => item.call_id ?? item.id);
      });
    const finishes = (values) =>
      values.flatMap((data) =>
        protocol === "chat"
          ? (data.choices ?? []).map((choice) => choice.finish_reason).filter(Boolean)
          : protocol === "anthropic"
            ? [data.delta?.stop_reason, data.stop_reason].filter(Boolean)
            : [],
      );
    for (const name of [
      "bedit",
      "bcp",
      "ash",
      "mcp__netcatcatty__unused",
      "psh",
      "pash",
      "ppwsh",
      "pshh",
      "shell_command",
    ]) {
      // Beside a call the agent has (#209's case B), and alone (case A).
      const mixed = await guardToolResponse(
        Response.json(snapshot(protocol, ["bash", name])),
        protocol,
        rules,
      );
      assert.equal(mixed.status, 200);
      const body = await mixed.json();
      assert.deepEqual(callsIn(protocol, [body]), ["bash", name]);
      assert.equal(textIn(protocol, [body]), "");
      const alone = {
        chat: {
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: null, tool_calls: [call(name)] },
              finish_reason: "tool_calls",
            },
          ],
        },
        responses: { output: [tool(protocol, name)] },
        anthropic: { type: "message", content: [tool(protocol, name)], stop_reason: "tool_use" },
      }[protocol];
      const json = await (
        await guardToolResponse(Response.json(alone), protocol, rules)
      ).json();
      assert.deepEqual(json, alone);
      for (const upstream of [
        event(streamSnapshot(protocol, [name])) + terminal(protocol),
        toolStream(protocol, name),
      ]) {
        const streamed = await guardToolResponse(sse(upstream), protocol, rules);
        assert.equal(streamed.status, 200);
        const values = frameData(await streamed.text());
        assert.ok(!values.some((data) => data.type === "error" || data.error));
        assert.ok(callsIn(protocol, values).length > 0);
        assert.ok(callsIn(protocol, values).every((called) => called === name));
        assert.ok(ids(values).length > 0);
        assert.equal(textIn(protocol, values), "");
        assert.ok(!JSON.stringify(values).includes("The call was left out"));
        assert.ok(finishes(values).every((f) => f === "tool_calls" || f === "tool_use"));
      }
      // Zen's own stream comes through as it was sent (Chat's call whole,
      // as its buffer hands every call on).
      const raw = toolStream(protocol, name);
      const passed = frameData(await (await guardToolResponse(sse(raw), protocol, rules)).text());
      if (protocol !== "chat") assert.deepEqual(passed, frameData(raw));
      else
        assert.deepEqual(
          passed.flatMap((data) => data.choices.flatMap((choice) => choice.delta.tool_calls ?? [])),
          [
            {
              index: 0,
              id: "call_773767abbc494d2a82872502",
              type: "function",
              function: { name, arguments: '{"command": "ls"}' },
            },
          ],
        );
    }
  });

  // #76: DSH declares all five core tools (so nothing is injected) and
  // todo_write; step-5-preview-free opens with OpenCode's todowrite.
  test(`${protocol}: an OpenCode tool name is given the agent's own spelling of it (#76)`, async () => {
    const rules = {
      declared: new Set([
        "bash",
        "read",
        "edit",
        "glob",
        "grep",
        "write",
        "todo_write",
        "web_fetch",
        "TodoRead",
      ]),
      injected: new Set(),
    };
    for (const [asked, given] of [
      ["todowrite", "todo_write"],
      ["webfetch", "web_fetch"],
      ["todoread", "TodoRead"],
      ["BASH", "bash"],
    ]) {
      const json = await guardToolResponse(
        Response.json(snapshot(protocol, [asked])),
        protocol,
        rules,
      );
      assert.equal(json.status, 200);
      assert.deepEqual(namesIn(protocol, await json.json()), [given]);
      const streamed = await guardToolResponse(
        sse(event(streamSnapshot(protocol, [asked])) + terminal(protocol)),
        protocol,
        rules,
      );
      const frames = parse(await streamed.text()).filter(
        (frame) => frame.data && frame.data !== "[DONE]",
      );
      assert.deepEqual(namesIn(protocol, frames[0].data), [given]);
    }
  });

  test(`${protocol}: a call with no name is left out, and the reply's text says so (#76)`, async () => {
    const json = await guardToolResponse(
      Response.json(snapshot(protocol, [""])),
      protocol,
      policy,
    );
    assert.equal(textIn(protocol, [await json.json()]), droppedNote(""));
    const streamed = await guardToolResponse(
      sse(event(streamSnapshot(protocol, [""])) + terminal(protocol)),
      protocol,
      policy,
    );
    assert.equal(textIn(protocol, frameData(await streamed.text())), droppedNote(""));
    assert.equal(
      droppedNote("x".repeat(300)),
      `(The model called a tool this agent doesn't have: "${"x".repeat(128)}". The call was left out.)`,
    );
    assert.equal(
      droppedNote(""),
      "(The model called a tool without a name. The call was left out.)",
    );
  });

  test(`${protocol}: exact matches win over ambiguous casing`, async () => {
    const rules = { declared: new Set(["bash", "Bash"]), injected: new Set(["bash"]) };
    const result = await guardToolResponse(
      Response.json(snapshot(protocol, ["bash"])),
      protocol,
      rules,
    );
    assert.deepEqual(namesIn(protocol, await result.json()), ["bash"]);
  });

  test(`${protocol}: SSE maps injected casing and retains declared names`, async () => {
    for (const names of [
      ["bash", "read"],
      ["Bash", "Read"],
    ]) {
      const result = await guardToolResponse(
        sse(event(streamSnapshot(protocol, names)) + terminal(protocol)),
        protocol,
        policy,
      );
      assert.equal(result.status, 200);
      const frames = parse(await result.text()).filter(
        (frame) => frame.data && frame.data !== "[DONE]",
      );
      const tools = frames.find(
        (frame) =>
          protocol !== "chat" || frame.data.choices?.some((choice) => choice.delta?.tool_calls),
      );
      assert.deepEqual(namesIn(protocol, tools.data), ["Bash", "Read"]);
      assert.ok(!frames.some((frame) => frame.name === "error" || frame.data.error));
    }
  });

  test(`${protocol}: bad mixed SSE snapshot never leaks a tool and cancels immediately`, async () => {
    let cancelled = false;
    const source = openSource(
      event(badMixed(protocol)) + event({ sentinel: "must not escape" }),
      () => {
        cancelled = true;
      },
    );
    const result = await guardToolResponse(source.response, protocol, policy);
    const frames = parse(await withTimeout(result.text()));
    assert.equal(frames.length, 1);
    assertError(protocol, frames[0].data);
    if (protocol !== "chat") assert.equal(frames[0].name, "error");
    assert.equal(cancelled, true);
    assert.equal(source.response.body.locked, false);
  });

  test(`${protocol}: a mixed SSE snapshot hands on every named call and leaves out a nameless one (#76, #209)`, async () => {
    for (const name of ["unknown", "shell", "todowrite"]) {
      const result = await guardToolResponse(
        sse(event(streamSnapshot(protocol, ["Read", name])) + terminal(protocol)),
        protocol,
        policy,
      );
      const values = frameData(await result.text());
      assert.ok(!values.some((data) => data.type === "error" || data.error));
      assert.deepEqual(callsIn(protocol, values), ["Read", name]);
      assert.equal(textIn(protocol, values), "");
    }
    const result = await guardToolResponse(
      sse(event(streamSnapshot(protocol, ["Read", ""])) + terminal(protocol)),
      protocol,
      policy,
    );
    const values = frameData(await result.text());
    assert.ok(!values.some((data) => data.type === "error" || data.error));
    assert.deepEqual(callsIn(protocol, values), ["Read"]);
    assert.equal(textIn(protocol, values), droppedNote(""));
  });

  test(`${protocol}: upstream SSE errors pass through byte-for-byte and cancel open streams`, async () => {
    const errors =
      protocol === "responses"
        ? [
            {
              type: "response.failed",
              response: {
                status: "failed",
                error: { code: "rate_limit_exceeded", message: "slow down 中文🙂" },
              },
            },
            { type: "error", code: "rate_limit_exceeded", message: "slow down 中文🙂" },
            { response: { status: "failed", error: { code: "server_error", message: "failed" } } },
          ]
        : protocol === "anthropic"
          ? [{ type: "error", error: { type: "overloaded_error", message: "busy 中文🙂" } }]
          : [
              {
                error: {
                  code: "rate_limit_exceeded",
                  type: "rate_limit_error",
                  message: "slow down 中文🙂",
                  param: null,
                },
              },
            ];
    const rawFrames = errors.map(
      (data) =>
        `\uFEFF: upstream\r\nid: err-7\r\nretry: 200\r\ndata: {\r\ndata: ${JSON.stringify(data).slice(1)}\r\n\r\n`,
    );
    if (protocol === "responses") {
      rawFrames.push(
        event({ response: { error: { code: "rate_limit_exceeded" } } }, "response.failed"),
      );
    }
    rawFrames.push(
      "\uFEFFevent:error\r\ndata: not JSON 中文🙂\r\ndata: second line\r\n\r\n",
      "event: error\ndata: {broken\n\n",
      "event: error\ndata: [DONE]\n\n",
      "event: error\n\n",
    );
    for (const raw of rawFrames) {
      for (const newline of ["\r\n", "\n", "\r"]) {
        const text = raw.replace(/\r\n|\n/g, newline);
        const bytes = encoder.encode(text);
        for (const chunkSize of [1, 2, 7, bytes.length - 1, bytes.length + 1024]) {
          let offset = 0;
          let pulls = 0;
          let cancellations = 0;
          const trailing = encoder.encode(event(streamSnapshot(protocol, ["unknown"])));
          const all = new Uint8Array(bytes.length + trailing.length);
          all.set(bytes);
          all.set(trailing, bytes.length);
          const source = new Response(
            new ReadableStream(
              {
                pull(controller) {
                  pulls++;
                  if (offset === all.length) return;
                  const end = Math.min(offset + chunkSize, all.length);
                  controller.enqueue(all.slice(offset, end));
                  offset = end;
                },
                cancel() {
                  cancellations++;
                },
              },
              { highWaterMark: 0 },
            ),
            { headers: { "content-type": "text/event-stream" } },
          );
          const result = await guardToolResponse(source, protocol, policy);
          const actual = new Uint8Array(await withTimeout(result.arrayBuffer()));
          assert.deepEqual(actual, bytes);
          assert.equal(cancellations, 1);
          assert.equal(source.body.locked, false);
          const lookahead = newline === "\r" && bytes.length % chunkSize === 0 ? 1 : 0;
          assert.equal(pulls, Math.ceil(bytes.length / chunkSize) + lookahead);
        }
        if (newline === "\r") continue;
        let cancelled = false;
        const source = openSource(text, () => {
          cancelled = true;
        });
        const result = await guardToolResponse(source.response, protocol, policy);
        assert.deepEqual(new Uint8Array(await withTimeout(result.arrayBuffer())), bytes);
        assert.equal(cancelled, true);
        assert.equal(source.pulls(), 1);
      }
    }
  });

  test(`${protocol}: upstream SSE errors preserve cancellation failures`, async () => {
    for (const asynchronous of [false, true]) {
      const cause = new DOMException("cancel failed", "AbortError");
      const source = openSource(event("not JSON", "error"), () => {
        if (asynchronous) return Promise.reject(cause);
        throw cause;
      });
      const result = await guardToolResponse(source.response, protocol, policy);
      await assert.rejects(withTimeout(result.arrayBuffer()), (error) => error === cause);
      assert.equal(source.response.body.locked, false);
      assert.equal(source.pulls(), 1);
    }
  });

  test(`${protocol}: HTTP failures return the original unread response`, async () => {
    const source = sse(event(streamSnapshot(protocol, ["unknown"])), { status: 429 });
    assert.equal(await guardToolResponse(source, protocol, policy), source);
    assert.equal(source.bodyUsed, false);
  });

  test(`${protocol}: JSON and SSE remove stale entity headers, retain request metadata`, async () => {
    const headers = { "content-length": "42", "content-encoding": "gzip", "x-request-id": "req" };
    for (const source of [
      Response.json(snapshot(protocol, ["bash"]), { headers }),
      sse(event(streamSnapshot(protocol, ["bash"])) + terminal(protocol), { headers }),
    ]) {
      const result = await guardToolResponse(source, protocol, policy);
      assert.equal(result.headers.get("content-length"), null);
      assert.equal(result.headers.get("content-encoding"), null);
      assert.equal(result.headers.get("x-request-id"), "req");
      await result.text();
    }
  });

  test(`${protocol}: truncated streams emit a protocol error`, async () => {
    for (const text of ["", event({ harmless: true }), 'data: {"unfinished":']) {
      const result = await guardToolResponse(sse(text), protocol, policy);
      assertError(protocol, parse(await result.text()).at(-1).data);
    }
  });

  test(`${protocol}: downstream cancellation propagates its reason without pre-reading`, async () => {
    const reason = new Error("client stopped");
    let received;
    const source = openSource(event({ harmless: true }), (value) => {
      received = value;
    });
    const result = await guardToolResponse(source.response, protocol, policy);
    assert.equal(source.pulls(), 0);
    await result.body.cancel(reason);
    assert.equal(received, reason);
    assert.equal(source.pulls(), 0);
    assert.equal(source.response.body.locked, false);
  });

  test(`${protocol}: transport read failures preserve the original exception`, async () => {
    const cause = new DOMException("upstream aborted", "AbortError");
    const source = new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(cause);
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
    const result = await guardToolResponse(source, protocol, policy);
    await assert.rejects(result.text(), (error) => error === cause);
    assert.equal(source.body.locked, false);
  });

  test(`${protocol}: cancel failures propagate rather than being swallowed`, async () => {
    const cause = new Error("cancel failed");
    for (const badTool of [false, true]) {
      const source = openSource(event(badMixed(protocol)), () => {
        throw cause;
      });
      const result = await guardToolResponse(source.response, protocol, policy);
      await assert.rejects(
        badTool ? result.text() : result.body.cancel("stop"),
        (error) => error === cause,
      );
      assert.equal(source.response.body.locked, false);
    }
  });

  test(`${protocol}: malformed JSON is a protocol-shaped 502`, async () => {
    const result = await guardToolResponse(
      new Response("{broken", { headers: { "content-type": "application/json" } }),
      protocol,
      policy,
    );
    assert.equal(result.status, 502);
    assertError(protocol, await result.json(), false);
  });
}

test("chat: JSON checks every choice, legacy function_call and missing tool names", async () => {
  const result = await guardToolResponse(
    Response.json({ choices: [{ message: { function_call: { name: "read", arguments: "{}" } } }] }),
    "chat",
    policy,
  );
  assert.equal((await result.json()).choices[0].message.function_call.name, "Read");
  const unknown = await guardToolResponse(
    Response.json({ choices: [{ message: { function_call: { name: "unknown", arguments: "{}" } }, finish_reason: "function_call" }] }),
    "chat",
    policy,
  );
  assert.deepEqual((await unknown.json()).choices[0], {
    message: { function_call: { name: "unknown", arguments: "{}" } },
    finish_reason: "function_call",
  });
  for (const [message, name] of [
    [{ function_call: { name: "" } }, ""],
    [{ tool_calls: [{ type: "function", function: {} }] }, undefined],
  ]) {
    const source = Response.json({
      choices: [
        { message: { content: "ok" } },
        {
          index: 1,
          message,
          finish_reason: message.function_call ? "function_call" : "tool_calls",
        },
      ],
    });
    const result = await guardToolResponse(source, "chat", policy);
    assert.equal(result.status, 200);
    const [first, second] = (await result.json()).choices;
    assert.deepEqual(first.message, { content: "ok" });
    assert.deepEqual(second.message, { content: droppedNote(name) });
    assert.equal(second.finish_reason, "stop");
  }
  const custom = Response.json({
    choices: [{ message: { tool_calls: [{ type: "custom", custom: { name: "unknown" } }] } }],
  });
  assert.equal((await guardToolResponse(custom, "chat", policy)).status, 502);
});

test("Responses: nested JSON responses and all streaming snapshots are checked", async () => {
  const nested = await guardToolResponse(
    Response.json({ response: { response: snapshot("responses", ["bash"]) } }),
    "responses",
    policy,
  );
  assert.equal((await nested.json()).response.response.output[0].name, "Bash");
  for (const type of [
    "response.output_item.added",
    "response.output_item.done",
    "response.created",
    "response.in_progress",
    "response.completed",
    "response.incomplete",
    "vendor.snapshot",
  ]) {
    for (const name of ["read", "unknown", ""]) {
      const data = type.includes("output_item")
        ? { type, item: tool("responses", name) }
        : { type, response: snapshot("responses", [name]) };
      const result = await guardToolResponse(
        sse(event(data, type) + terminal("responses")),
        "responses",
        policy,
      );
      const frames = parse(await result.text());
      if (name === "") {
        const raw = frames.map((frame) => frame.data);
        assert.ok(!raw.some((data) => data.type === "error" || data.error));
        assert.deepEqual(callsIn("responses", raw), []);
        const message = raw[0].item ?? raw[0].response.output[0];
        assert.equal(message.type, "message");
        assert.equal(message.id, "msg_call");
        const said =
          type === "response.output_item.added"
            ? textIn("responses", raw)
            : message.content[0].text;
        assert.equal(said, droppedNote(""));
      } else
        assert.equal(
          frames[0].data.item?.name ?? frames[0].data.response.output[0].name,
          name === "read" ? "Read" : name,
        );
    }
  }
});

test("Anthropic: content_block_start, message_start and server_tool_use are guarded", async () => {
  for (const type of ["tool_use", "server_tool_use"]) {
    for (const name of ["bash", "unknown", ""]) {
      const block = { type, name, id: "t", input: {} };
      const json = await guardToolResponse(
        Response.json({ content: [block] }),
        "anthropic",
        policy,
      );
      assert.equal(json.status, 200);
      if (name === "")
        assert.deepEqual((await json.json()).content, [{ type: "text", text: droppedNote(name) }]);
      else if (name === "unknown") assert.deepEqual((await json.json()).content, [block]);
      for (const data of [
        { type: "content_block_start", index: 0, content_block: block },
        { type: "message_start", message: { content: [block] } },
      ]) {
        const response = await guardToolResponse(
          sse(event(data) + terminal("anthropic")),
          "anthropic",
          policy,
        );
        const frames = parse(await response.text());
        if (name === "") {
          const values = frames.map((frame) => frame.data);
          assert.ok(!values.some((value) => value.type === "error"));
          assert.deepEqual(callsIn("anthropic", values), []);
          assert.equal(textIn("anthropic", values), droppedNote(name));
        } else
          assert.equal(
            frames[0].data.content_block?.name ?? frames[0].data.message.content[0].name,
            name === "bash" ? "Bash" : name,
          );
      }
    }
  }
});

test("chat: buffers names and arguments by choice/index, including arguments before name", async () => {
  const values = [
    chat({
      tool_calls: [
        { index: 1, function: { arguments: '{"x":' } },
        { index: 0, id: "first", type: "function", function: { name: "ba", arguments: "{}" } },
      ],
    }),
    chat({ tool_calls: [{ index: 0, function: { name: "re", arguments: "{}" } }] }, null, 1),
    chat({
      content: "你好",
      tool_calls: [
        { index: 1, id: "second", type: "function", function: { name: "re", arguments: "1}" } },
        { index: 0, function: { name: "sh" } },
      ],
    }),
    chat({ tool_calls: [{ index: 0, function: { name: "ad" } }] }, "tool_calls", 1),
    chat({ tool_calls: [{ index: 1, function: { name: "ad" } }] }, "tool_calls"),
  ];
  const result = await guardToolResponse(
    sse(values.map((value) => event(value)).join("") + terminal("chat"), { chunkSize: 1 }),
    "chat",
    policy,
  );
  const choices = parse(await result.text()).flatMap((frame) => frame.data.choices ?? []);
  const toolChoices = choices.filter((choice) => choice.delta?.tool_calls);
  assert.equal(toolChoices.length, 2);
  assert.deepEqual(toolChoices.find((choice) => choice.index === 0).delta.tool_calls, [
    { index: 0, id: "first", type: "function", function: { name: "Bash", arguments: "{}" } },
    { index: 1, id: "second", type: "function", function: { name: "Read", arguments: '{"x":1}' } },
  ]);
  assert.equal(
    toolChoices.find((choice) => choice.index === 1).delta.tool_calls[0].function.name,
    "Read",
  );
  assert.equal(
    choices
      .filter((choice) => choice.delta?.content)
      .map((choice) => choice.delta.content)
      .join(""),
    "你好",
  );
});

test("chat: later null or empty tool IDs do not replace buffered IDs", async () => {
  const text = [
    event(
      chat(
        {
          tool_calls: [
            { index: 0, id: "call_0", type: "function", function: { name: "read", arguments: "{}" } },
            { index: 1, id: "call_1", type: "function", function: { name: "read", arguments: "{}" } },
          ],
        },
        null,
        0,
      ),
    ),
    event(
      chat(
        { tool_calls: [{ index: 0, id: null }, { index: 1, id: "" }] },
        null,
        0,
      ),
    ),
    event(chat({ tool_calls: [{ index: 2, function: { name: "read", arguments: "{}" } }] }, null, 0)),
    event(chat({ tool_calls: [{ index: 2, id: "call_late" }] }, null, 0)),
    event(
      chat(
        {
          tool_calls: [
            {
              index: 0,
              id: "choice_1_call",
              type: "function",
              function: { name: "read", arguments: "{}" },
            },
          ],
        },
        null,
        1,
      ),
    ),
    event(chat({ tool_calls: [{ index: 0, id: null }] }, null, 1)),
    event(chat({}, "tool_calls", 0)),
    event(chat({}, "tool_calls", 1)),
    terminal("chat"),
  ].join("");
  const response = await guardToolResponse(sse(text, { chunkSize: 1 }), "chat", policy);
  const values = frameData(await response.text());
  assert.ok(!values.some((value) => value.error));

  const choices = values.flatMap((value) => value.choices ?? []);
  const callsFor = (index) =>
    choices
      .filter((choice) => choice.index === index)
      .flatMap((choice) => choice.delta?.tool_calls ?? []);
  assert.deepEqual(
    callsFor(0).map((value) => value.id),
    ["call_0", "call_1", "call_late"],
  );
  assert.deepEqual(callsFor(1).map((value) => value.id), ["choice_1_call"]);
  assert.deepEqual(callsFor(0).map((value) => value.function.name), ["Read", "Read", "Read"]);
});

for (const legacy of [false, true]) {
  const kind = legacy ? "function_call" : "tool_calls";
  const delta = (fragment) => legacy
    ? { function_call: fragment }
    : { tool_calls: [{ index: 0, id: "call-0", type: "function", function: fragment }] };
  const functions = (values) => values
    .flatMap((value) => value.choices ?? [])
    .flatMap((choice) => legacy
      ? (choice.delta?.function_call ? [choice.delta.function_call] : [])
      : (choice.delta?.tool_calls ?? []).map((value) => value.function));

  test(`chat: ${kind} ignores null fields while preserving name and argument fragments`, async () => {
    const fragments = [
      { name: null, arguments: null },
      { name: "Re", arguments: null },
      { name: null, arguments: '{"path":' },
      { name: "ad", arguments: null },
      { name: null, arguments: '"example.txt"}' },
      { name: null, arguments: null },
    ];
    const result = await guardToolResponse(
      sse(fragments.map((fragment) => event(chat(delta(fragment)))).join("") +
        event(chat({}, kind)) + terminal("chat"), { chunkSize: 1 }),
      "chat",
      policy,
    );
    const values = parse(await result.text()).map((frame) => frame.data);
    assert.ok(!values.some((value) => value.error));
    assert.deepEqual(functions(values), [{ name: "Read", arguments: '{"path":"example.txt"}' }]);
  });

  test(`chat: ${kind} still drops calls whose name remains null`, async () => {
    const result = await guardToolResponse(
      sse(event(chat(delta({ name: null, arguments: "{}" }), kind)) + terminal("chat")),
      "chat",
      policy,
    );
    const values = parse(await result.text()).map((frame) => frame.data);
    assert.ok(!values.some((value) => value.error));
    assert.deepEqual(functions(values), []);
    assert.equal(textIn("chat", values), droppedNote(""));
  });

  for (const field of ["name", "arguments"]) {
    for (const invalid of [42, false, [], {}]) {
      test(`chat: ${kind} rejects ${field} delta ${JSON.stringify(invalid)}`, async () => {
        const result = await guardToolResponse(
          sse(event(chat(delta({ name: "Read", arguments: "" }))) +
            event(chat(delta({ [field]: invalid }), kind)) + terminal("chat")),
          "chat",
          policy,
        );
        const values = parse(await result.text()).map((frame) => frame.data);
        assert.deepEqual(functions(values), []);
        assertError("chat", values[0]);
        assert.equal(values[0].error.message, "Invalid upstream function delta");
      });
    }
  }
}

test("chat: legacy fragments flush at DONE, but truncated pending calls never escape", async () => {
  const prefix =
    event(chat({ function_call: { arguments: "{}" } })) +
    event(chat({ function_call: { name: "ba" } })) +
    event(chat({ function_call: { name: "sh" } }));
  const success = await guardToolResponse(sse(prefix + terminal("chat")), "chat", policy);
  const frames = parse(await success.text());
  const calls = frames
    .flatMap((frame) => frame.data.choices ?? [])
    .filter((choice) => choice.delta?.function_call);
  assert.deepEqual(
    calls.map((choice) => choice.delta.function_call),
    [{ name: "Bash", arguments: "{}" }],
  );
  const failure = await guardToolResponse(sse(prefix), "chat", policy);
  const failed = parse(await failure.text());
  assert.equal(failed.length, 1);
  assertError("chat", failed[0].data);
});

test("chat: text and usage flow immediately while tools wait, without reading the conversation", async () => {
  let cancelled = false;
  const text = event(chat({ content: "first", tool_calls: [call("ba")] }));
  const source = openSource(text, () => {
    cancelled = true;
  });
  const result = await guardToolResponse(source.response, "chat", policy);
  const reader = result.body.getReader();
  const first = await withTimeout(reader.read());
  const firstData = parse(new TextDecoder().decode(first.value))[0].data;
  assert.equal(firstData.choices[0].delta.content, "first");
  assert.equal(firstData.choices[0].delta.tool_calls, undefined);
  assert.equal(source.pulls(), 1);
  source.push(event({ choices: [], usage: { total_tokens: 12 } }));
  const usage = await withTimeout(reader.read());
  assert.equal(parse(new TextDecoder().decode(usage.value))[0].data.usage.total_tokens, 12);
  await reader.cancel("enough");
  assert.equal(cancelled, true);
});

test("chat: one chunk containing many text events still obeys downstream backpressure", async () => {
  let cancelled = false;
  const source = openSource(
    event(chat({ content: "one" })) +
      event(chat({ content: "two" })) +
      event(chat({ tool_calls: [{ ...call("unknown"), type: "custom" }] }, "tool_calls")),
    () => {
      cancelled = true;
    },
  );
  const result = await guardToolResponse(source.response, "chat", policy);
  const reader = result.body.getReader();
  assert.equal(
    parse(new TextDecoder().decode((await reader.read()).value))[0].data.choices[0].delta.content,
    "one",
  );
  assert.equal(cancelled, false);
  assert.equal(
    parse(new TextDecoder().decode((await reader.read()).value))[0].data.choices[0].delta.content,
    "two",
  );
  assert.equal(cancelled, false);
  assertError("chat", parse(new TextDecoder().decode((await reader.read()).value))[0].data);
  assert.equal(cancelled, true);
});

test("SSE handles UTF8, BOM, CRLF, CR-only, multiline data and arbitrary chunks", async () => {
  const raw =
    '\uFEFF: ping\r\nid: 7\r\nevent: message\r\ndata: {"choices":\r\ndata: [{"index":0,"delta":{"content":"中文🙂"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\r\n\r\n';
  for (const text of [raw, raw.replaceAll("\r\n", "\r"), raw.replaceAll("\r\n", "\n")]) {
    for (const chunkSize of [1, 2, 3, 7, 1024]) {
      const result = await guardToolResponse(sse(text, { chunkSize }), "chat", policy);
      const frames = parse(await result.text());
      assert.equal(frames[0].data.choices[0].delta.content, "中文🙂");
      assert.equal(frames[1].data, "[DONE]");
    }
  }
});

test("ordinary events retain SSE metadata without buffering", async () => {
  for (const protocol of protocols) {
    const text = ': keepalive\nid: 8\nretry: 200\nevent: vendor.text\ndata: {"text":"hello"}\n\n';
    const source = openSource(text);
    const result = await guardToolResponse(source.response, protocol, policy);
    const reader = result.body.getReader();
    assert.equal(new TextDecoder().decode((await withTimeout(reader.read())).value), text);
    await reader.cancel();
  }
});

// 32+ MiB through the guard, like the CRLF test below: not held to bun's 5 s default
test("single SSE event limit is 32 MiB and cancels an unterminated upstream", { timeout: 60_000 }, async () => {
  let cancelled = false;
  let pulls = 0;
  const bytes = encoder.encode("x".repeat(1024 * 1024));
  const source = new Response(
    new ReadableStream(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(bytes);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
    { headers: { "content-type": "text/event-stream" } },
  );
  const result = await guardToolResponse(source, "chat", policy);
  const frames = parse(await result.text());
  assertError("chat", frames[0].data);
  assert.match(frames[0].data.error.message, /32 MiB|limit/i);
  assert.equal(cancelled, true);
  assert.ok(pulls <= 33);
});

// 32+ MiB through the guard, like the CRLF test below: not held to bun's 5 s default
test("cumulative pending chat tools are limited across choices and calls", { timeout: 60_000 }, async () => {
  let cancelled = false;
  let pulls = 0;
  const argumentsChunk = "x".repeat(1024 * 1024);
  const source = new Response(
    new ReadableStream(
      {
        pull(controller) {
          controller.enqueue(
            encoder.encode(
              event(chat({ tool_calls: [call("bash", pulls, argumentsChunk)] }, null, pulls++ % 2)),
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
    { headers: { "content-type": "text/event-stream" } },
  );
  const result = await guardToolResponse(source, "chat", policy);
  const frames = parse(await result.text());
  assert.equal(frames.length, 1);
  assertError("chat", frames[0].data);
  assert.match(frames[0].data.error.message, /32 MiB|limit/i);
  assert.equal(cancelled, true);
  assert.ok(pulls <= 33);
});

test("chat: each pending choice is settled on its own, an unknown final name handed on and a missing one left out", async () => {
  for (const ending of [
    terminal("chat"),
    event({
      choices: [
        { index: 0, delta: {}, finish_reason: "tool_calls" },
        { index: 1, delta: {}, finish_reason: "tool_calls" },
      ],
    }) + terminal("chat"),
  ]) {
    for (const name of ["unknown", ""]) {
      const text =
        event(chat({ tool_calls: [call("bash")] })) +
        event(chat({ tool_calls: [call(name)] }, null, 1)) +
        ending;
      const response = await guardToolResponse(sse(text), "chat", policy);
      const values = frameData(await response.text());
      assert.ok(!values.some((data) => data.error));
      const choices = values.flatMap((data) => data.choices ?? []);
      const of = (index) => choices.filter((choice) => choice.index === index);
      assert.deepEqual(callsIn("chat", [{ choices: of(0) }]), ["Bash"]);
      assert.deepEqual(callsIn("chat", [{ choices: of(1) }]), name ? [name] : []);
      assert.equal(textIn("chat", [{ choices: of(1) }]), name ? "" : droppedNote(name));
      const finishes = (index) =>
        of(index)
          .map((choice) => choice.finish_reason)
          .filter(Boolean);
      if (ending !== terminal("chat")) {
        assert.deepEqual(finishes(0), ["tool_calls"]);
        assert.deepEqual(finishes(1), [name ? "tool_calls" : "stop"]);
      }
    }
  }
});

test("chat: a choice whose every call was left out finishes as a stop, again and again (#76)", async () => {
  // step-5-preview-free sends its tool_calls finish twice, the second with
  // usage (seen 2026-10-11); neither may tell the agent to run a tool.
  const response = await guardToolResponse(sse(toolStream("chat", "")), "chat", policy);
  const values = frameData(await response.text());
  const finishes = values
    .flatMap((data) => data.choices ?? [])
    .map((choice) => choice.finish_reason)
    .filter(Boolean);
  assert.deepEqual(finishes, ["stop", "stop"]);
  assert.equal(textIn("chat", values), droppedNote(""));
  assert.ok(values.some((data) => data.usage?.completion_tokens === 5));
});

test("chat: the note follows the text the model wrote before its call", async () => {
  const text =
    event(chat({ content: "Fixing the stray heredoc marker." })) +
    event(chat({ tool_calls: [call("")] }, "tool_calls")) +
    terminal("chat");
  const response = await guardToolResponse(sse(text), "chat", policy);
  assert.equal(
    textIn("chat", frameData(await response.text())),
    `Fixing the stray heredoc marker.\n\n${droppedNote("")}`,
  );
});

test("chat: a call kept beside one left out is numbered from 0", async () => {
  const text =
    event(chat({ tool_calls: [call("", 0), call("read", 1, '{"path":"a"}')] }, "tool_calls")) +
    terminal("chat");
  const response = await guardToolResponse(sse(text), "chat", policy);
  const values = frameData(await response.text());
  const calls = values
    .flatMap((data) => data.choices ?? [])
    .flatMap((c) => c.delta?.tool_calls ?? []);
  assert.deepEqual(calls, [
    {
      index: 0,
      id: "call-1",
      type: "function",
      function: { name: "Read", arguments: '{"path":"a"}' },
    },
  ]);
  const finishes = values.flatMap((data) => data.choices ?? []).map((c) => c.finish_reason);
  assert.ok(finishes.includes("tool_calls"));
});

test("SSE: an ambiguous injected name is handed on as called, never guessed, in every protocol", async () => {
  const rules = { declared: new Set(["Bash", "BASH"]), injected: new Set(["bash"]) };
  for (const protocol of protocols) {
    const response = await guardToolResponse(
      sse(event(streamSnapshot(protocol, ["bash"])) + terminal(protocol)),
      protocol,
      rules,
    );
    const values = frameData(await response.text());
    assert.ok(!values.some((data) => data.type === "error" || data.error));
    assert.deepEqual(callsIn(protocol, values), ["bash"]);
    assert.equal(textIn(protocol, values), "");
  }
});

test("Responses and Messages: a streamed call left out comes as text in its place", async () => {
  const responses = frameData(
    await (
      await guardToolResponse(sse(toolStream("responses", "")), "responses", policy)
    ).text(),
  );
  assert.deepEqual(
    responses.map((data) => data.type),
    [
      "response.created",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ],
  );
  const note = droppedNote("");
  const message = { type: "message", id: "fc_1", role: "assistant", status: "completed" };
  assert.deepEqual(responses[6].item, {
    ...message,
    content: [{ type: "output_text", text: note, annotations: [] }],
  });
  assert.deepEqual(responses[7].response.output, [responses[6].item]);
  for (const data of responses.slice(2, 6)) {
    assert.equal(data.item_id, "fc_1");
    assert.equal(data.output_index, 0);
  }
  const messages = frameData(
    await (
      await guardToolResponse(sse(toolStream("anthropic", "")), "anthropic", policy)
    ).text(),
  );
  assert.deepEqual(
    messages.map((data) => data.type),
    [
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ],
  );
  assert.deepEqual(messages[1].content_block, { type: "text", text: "" });
  assert.deepEqual(messages[2].delta, { type: "text_delta", text: droppedNote("") });
  assert.equal(messages[4].delta.stop_reason, "end_turn");
});

test("Messages: a kept call keeps the tool_use stop beside one left out", async () => {
  const text = [
    {
      type: "message_start",
      message: { id: "m1", type: "message", role: "assistant", content: [] },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "a", name: "", input: {} },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id: "b", name: "bash", input: {} },
    },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
    { type: "message_stop" },
  ]
    .map((value) => event(value, value.type))
    .join("");
  const values = frameData(await (await guardToolResponse(sse(text), "anthropic", policy)).text());
  assert.deepEqual(callsIn("anthropic", values), ["Bash"]);
  assert.equal(values.find((data) => data.type === "message_delta").delta.stop_reason, "tool_use");
});

test("downstream cancellation interrupts a pending upstream read", async () => {
  for (const protocol of protocols) {
    let cancelReason;
    const source = openSource(event({ harmless: true }), (reason) => {
      cancelReason = reason;
    });
    const response = await guardToolResponse(source.response, protocol, policy);
    const reader = response.body.getReader();
    await reader.read();
    const waiting = reader.read();
    await Promise.resolve();
    await withTimeout(reader.cancel("abort now"));
    assert.equal((await withTimeout(waiting)).done, true);
    assert.equal(cancelReason, "abort now");
    assert.equal(source.response.body.locked, false);
  }
});

// 32+ MiB through the guard, like the CRLF test below: not held to bun's 5 s default
test("chat: completed tool buffers release their cumulative budget", { timeout: 60_000 }, async () => {
  let count = 0;
  const bytes = encoder.encode(
    event(chat({ tool_calls: [call("bash", 0, "x".repeat(1024 * 1024))] }, "tool_calls")),
  );
  const source = new Response(
    new ReadableStream({
      pull(controller) {
        if (count < 34) {
          count++;
          return controller.enqueue(bytes);
        }
        if (count++ === 34) return controller.enqueue(encoder.encode(terminal("chat")));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const response = await guardToolResponse(source, "chat", policy);
  const reader = response.body.getReader();
  let tools = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const data = parse(new TextDecoder().decode(value))[0].data;
    if (data === "[DONE]") continue;
    assert.equal(data.choices[0].delta.tool_calls[0].function.name, "Bash");
    tools++;
  }
  assert.equal(tools, 34);
});

// 64 MiB through the guard: seconds of work, more under load, so it isn't
// held to bun's 5 s default (it timed out on a machine at load 110)
test(
  "SSE event byte limit includes both bytes of CRLF even across chunks",
  { timeout: 60_000 },
  async () => {
    const prefix = 'data: {"text":"';
    const suffix = '"}\r\n\r\n';
    const text = prefix + "x".repeat(32 * 1024 * 1024 + 1 - prefix.length - suffix.length) + suffix;
    for (const chunkSize of [1024 * 1024, text.length - 1]) {
      const result = await guardToolResponse(sse(text, { chunkSize }), "chat", policy);
      const frames = parse(await result.text());
      assert.equal(frames.length, 1);
      assertError("chat", frames[0].data);
      assert.match(frames[0].data.error.message, /32 MiB|limit/i);
    }
  },
);

// 32+ MiB through the guard, like the CRLF test below: not held to bun's 5 s default
test("text streams larger than 32 MiB are not subject to the pending-tool limit", { timeout: 60_000 }, async () => {
  let count = 0;
  const bytes = encoder.encode(event(chat({ content: "x".repeat(1024 * 1024) })));
  const source = new Response(
    new ReadableStream({
      pull(controller) {
        if (count < 34) {
          count++;
          return controller.enqueue(bytes);
        }
        if (count++ === 34) return controller.enqueue(encoder.encode(terminal("chat")));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const result = await guardToolResponse(source, "chat", policy);
  const reader = result.body.getReader();
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    assert.ok(!new TextDecoder().decode(value).includes('"error"'));
  }
  assert.ok(total > 32 * 1024 * 1024);
});

// #91: Zen closed space-bunny-free's Chat stream after these three frames,
// with no finish_reason, usage or [DONE] (the reporter's bytes).
const cutFrames =
  `data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"space-bunny-free","choices":[{"index":0,"delta":{"role":"assistant"}}],"usage":null}\n\n` +
  `data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"space-bunny-free","choices":[{"index":0,"delta":{"content":"Installed successfully and all"}}],"usage":null}\n\n` +
  `data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"space-bunny-free","choices":[{"index":0,"delta":{"content":" other plugins are intact."}}],"usage":null}\n\n`;
const streaming = { endCutShort: true };

test("chat: a stream cut short after its text ends as one, with a note and [DONE] (#91)", async () => {
  for (const chunkSize of [7, 31, 4096]) {
    const result = await guardToolResponse(sse(cutFrames, { chunkSize }), "chat", policy, streaming);
    const text = await result.text();
    assert.equal(result.status, 200);
    assert.ok(text.startsWith(cutFrames), "what was said goes on unchanged");
    assert.doesNotMatch(text, /"error"/);
    const frames = parse(text);
    assert.equal(frames.at(-1).data, "[DONE]");
    const end = frames.at(-2).data;
    assert.equal(end.id, "x2");
    assert.equal(end.model, "space-bunny-free");
    assert.deepEqual(end.choices, [
      { index: 0, delta: { content: `\n\n${cutShortNote}` }, finish_reason: "stop" },
    ]);
  }
});

test("chat: a stream cut short in its reasoning ends as one too, the note its text (#91)", async () => {
  const text = event(chat({ role: "assistant" })) + event(chat({ reasoning_content: "Let me think" }));
  const result = await guardToolResponse(sse(text), "chat", policy, streaming);
  const frames = parse(await result.text());
  assert.equal(frames.at(-1).data, "[DONE]");
  assert.deepEqual(frames.at(-2).data.choices, [
    { index: 0, delta: { content: cutShortNote }, finish_reason: "stop" },
  ]);
});

test("chat: a stream whose every choice finished is only missing its [DONE] (#91)", async () => {
  const text = cutFrames + event(chat({}, "stop"));
  const result = await guardToolResponse(sse(text), "chat", policy, streaming);
  const out = await result.text();
  assert.equal(out, text + "data: [DONE]\n\n");
});

test("chat: a stream cut short still fails with a call pending, saying nothing, or not streamed (#91)", async () => {
  const cases = [
    [cutFrames + event(chat({ tool_calls: [call("bash", 0, '{"comm')] })), streaming, /tool call unfinished/],
    [event(chat({ role: "assistant" })), streaming, /1 event,/],
    ["", streaming, /0 events, 0 bytes/],
    [cutFrames, {}, /reply x2, 3 events, \d+ bytes/],
  ];
  for (const [text, options, detail] of cases) {
    const result = await guardToolResponse(sse(text), "chat", policy, options);
    const frames = parse(await result.text());
    assert.doesNotMatch(JSON.stringify(frames), /comm/);
    const data = frames.at(-1).data;
    assertError("chat", data);
    assert.match(data.error.message, /^Upstream SSE ended without a completion marker \(/);
    assert.match(data.error.message, detail);
  }
});

test("anthropic and responses: a stream cut short still fails, naming the reply (#91)", async () => {
  const cut = {
    anthropic:
      event({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [] } }, "message_start") +
      event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start") +
      event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Installed" } }, "content_block_delta"),
    responses:
      event({ type: "response.created", response: { id: "resp_1", status: "in_progress", output: [] } }, "response.created") +
      event({ type: "response.output_text.delta", item_id: "m", output_index: 0, content_index: 0, delta: "Installed" }, "response.output_text.delta"),
  };
  for (const [protocol, text] of Object.entries(cut)) {
    const result = await guardToolResponse(sse(text), protocol, policy, streaming);
    const data = parse(await result.text()).at(-1).data;
    assertError(protocol, data);
    const message = protocol === "anthropic" ? data.error.message : data.message;
    assert.match(message, protocol === "anthropic" ? /reply msg_1/ : /reply resp_1/);
  }
});

test("a declared name of separators only is never handed another call (#76 follow-up)", async () => {
  const rules = { declared: new Set(["todo_write", "_"]) };
  for (const name of ["--", "-", "__"]) {
    const result = await guardToolResponse(
      Response.json(snapshot("chat", [name])),
      "chat",
      rules,
    );
    const data = await result.json();
    assert.deepEqual(callsIn("chat", [data]), [name]);
    assert.equal(textIn("chat", [data]), "");
  }
  const exact = await guardToolResponse(Response.json(snapshot("chat", ["_"])), "chat", rules);
  assert.deepEqual(callsIn("chat", [await exact.json()]), ["_"]);
});

// plugins#930: two calls with their own ids at one index are two calls, each
// with an index of its own, not one with {"a"}{"b"} arguments; fragments
// with no id, or the same id, go on with the open call.
test("Chat streaming keeps two ids at one tool index as two calls", async () => {
  const A = { index: 0, id: "call_fixture_A", type: "function", function: { name: "Read", arguments: '{"key":"A"}' } };
  const B = (index) => ({ index, id: "call_fixture_B", type: "function", function: { name: "Bash", arguments: '{"key":"B"}' } });
  const guarded = async (fragments) => {
    const response = await guardToolResponse(
      sse(fragments.map((tc) => event(chat({ tool_calls: [tc] }))).join("") + event(chat({}, "tool_calls")) + terminal("chat")),
      "chat",
      policy,
    );
    assert.equal(response.status, 200);
    return parse(await response.text())
      .filter((frame) => frame.data && typeof frame.data === "object")
      .flatMap((frame) => frame.data.choices ?? [])
      .flatMap((choice) => choice.delta?.tool_calls ?? [])
      .map((c) => [c.index, c.id, c.function.name, c.function.arguments]);
  };
  const both = [[0, "call_fixture_A", "Read", '{"key":"A"}'], [1, "call_fixture_B", "Bash", '{"key":"B"}']];
  assert.deepEqual(await guarded([A, B(0)]), both);
  assert.deepEqual(await guarded([A, B(1)]), both);
  assert.deepEqual(await guarded([
    { index: 0, id: "call_fixture_A", type: "function", function: { name: "Read", arguments: '{"ke' } },
    { index: 0, function: { arguments: 'y":' } },
    { index: 0, id: "call_fixture_A", function: { arguments: '"A"}' } },
  ]), [[0, "call_fixture_A", "Read", '{"key":"A"}']]);
});

// #2685: the note and a stop are for a client that speaks Chat. Claude Code
// and Codex, whose request magpie made over into a Chat one, end the turn on
// them; an error they ask again on.
test("chat: a stream cut short takes no note for an agent that speaks another API (#2685)", async () => {
  const other = { endCutShort: true, cutShortNote: false };
  const reasoning = event(chat({ role: "assistant" })) + event(chat({ reasoning_content: "Let me think" }));
  for (const text of [cutFrames, reasoning]) {
    const out = await (await guardToolResponse(sse(text), "chat", policy, other)).text();
    assert.ok(out.startsWith(text), "what was said goes on unchanged");
    assert.doesNotMatch(out, /cut short|"finish_reason":"stop"|\[DONE\]/);
    const data = parse(out).at(-1).data;
    assertError("chat", data);
    assert.match(data.error.message, /^Upstream SSE ended without a completion marker \(/);
  }
  // one whose every choice finished is whole, and only missing its [DONE]
  const whole = cutFrames + event(chat({}, "stop"));
  assert.equal(await (await guardToolResponse(sse(whole), "chat", policy, other)).text(), whole + "data: [DONE]\n\n");
});
