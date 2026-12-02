import { createChatFetch } from "../lib/bridge.mjs";

const key = process.env.DUMATE_API_KEY;
if (!key) throw new Error("Set DUMATE_API_KEY before running this smoke test");
const bridgeFetch = createChatFetch({ getKey: async () => key });
const url = "https://api.dumate.cn/api/dma/v1/chat/completions";
const ask = async (messages, tools) => {
  const response = await bridgeFetch(url, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages, tools, tool_choice: "required" }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${body.error?.message}`);
  return body.choices[0].message;
};
const user = { role: "user", content: "请调用 get_local_temperature 工具查询 Wenzhou 的温度，然后用一句话回答。" };
const first = await ask([user], [{
  type: "function",
  function: {
    name: "get_local_temperature",
    description: "Get the current temperature for a city",
    parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  },
}]);
const call = first.tool_calls?.[0];
if (!call) throw new Error(`Expected a tool call, received: ${first.content}`);
const second = await ask([
  user,
  { role: "assistant", content: first.content, tool_calls: first.tool_calls },
  { role: "tool", tool_call_id: call.id, content: "25°C" },
]);
console.log(JSON.stringify({ tool: call.function.name, argument: JSON.parse(call.function.arguments), answer: second.content }, null, 2));
