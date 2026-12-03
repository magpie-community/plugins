// FreeHand (https://github.com/microsoft/FreeHand) keeps its settings in
// ~/.freehand/config.json. Its "gateway" object points every model at one
// OpenAI-compatible service, and the model name picks the API: Responses for
// most ids, Messages for ids with "claude-", Chat Completions for ids with
// "gemini-". magpie's gateway serves all three.
//
// The gateway's key comes from the environment variable named by
// "gateway.api_key_env"; freehand has no field for a key written into the
// file. FreeHand's Anthropic provider refuses to send without one, so magpie
// starts freehand through its shell function with MAGPIE_GATEWAY_KEY while
// the agent is on a magpie model. A freehand started outside magpie (desktop
// app, IDE, a script) needs the variable set for models whose id contains
// "claude-"; the other routes work without it against magpie's loopback
// gateway. Nothing secret is written into the file.
//
// The keys are returned as paths, so the user's other gateway members and
// every other config key stay.
//
// FreeHand reads config.json when a session starts; a session already open
// keeps the settings it began with.
export const agent = {
  id: "freehand",
  name: "FreeHand",
  bin: "freehand",
  dir: "~/.freehand",
  config: "~/.freehand/config.json",
  model: "model",
  prefix: "",
  launch: {
    env: { MAGPIE_GATEWAY_KEY: "{key}" },
  },
  notice: "FreeHand reads ~/.freehand/config.json when a session starts: restart it to use the new model.",
  library: {
    instructions: "~/.freehand/AGENTS.md",
    skills: "~/.freehand/skills",
  },
}

// The model key is written by magpie. These paths make freehand reach
// magpie's gateway instead of the vendor's own endpoint, and leave the rest
// of the user's "gateway" object in place.
export function connect({ gateway }) {
  return {
    "gateway.api_base": gateway.v1,
    "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
  }
}
