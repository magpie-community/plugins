import readline from "node:readline/promises";
import { createChatFetch } from "../lib/bridge.mjs";

const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
const key = process.env.DUMATE_API_KEY || await terminal.question("DuMate API Key: ");
terminal.close();
if (!key.trim()) throw new Error("DuMate API Key is required");

const bridgeFetch = createChatFetch({ getKey: async () => key.trim() });
const response = await bridgeFetch("https://api.dumate.cn/api/dma/v1/chat/completions", {
  method: "POST",
  body: JSON.stringify({
    model: process.argv[2] || "qwen4-max",
    messages: [{ role: "user", content: "只回复 PONG。" }],
  }),
});
const value = await response.json();
console.log(JSON.stringify({
  status: response.status,
  model: value.model,
  answer: value.choices?.[0]?.message?.content,
  error: value.error?.message,
}, null, 2));
if (!response.ok) process.exitCode = 1;
