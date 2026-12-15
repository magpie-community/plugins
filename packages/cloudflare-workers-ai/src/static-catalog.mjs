// Static fallback catalog generated from Cloudflare Workers AI official model docs
// (https://developers.cloudflare.com/workers-ai/models/) on 2026-12-15.
// Capabilities, context windows, pricing and paid-access flags are taken from
// each model's official page; output limits come from models.dev where present.
// This list is a fallback only: provider.models refreshes from models.dev and
// merges the live catalog over these entries.
export const STATIC_MODEL_DEFS = {
  "@cf/swiss-ai/apertus-v1.5-8b": {
    "name": "apertus-v1.5-8b",
    "context": 262144,
    "tool_call": true,
    "reasoning": false,
    "vision": true,
    "paid": false
  },
  "@cf/cloudflare/clairic": {
    "name": "clairic",
    "context": 65536,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "cost": {
      "input": 0.24
    }
  },
  "@cf/cloudflare/clairic-flash": {
    "name": "Clairic Flash",
    "context": 65536,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "output": 65536,
    "cost": {
      "input": 0.1,
      "output": 0
    }
  },
  "@cf/cloudflare/clef": {
    "name": "clef",
    "context": 65536,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "cost": {
      "input": 0.24
    }
  },
  "@cf/cloudflare/clef-2": {
    "name": "clef-2",
    "context": 65536,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "cost": {
      "input": 0.24
    }
  },
  "@cf/cloudflare/clef-omni": {
    "name": "clef-omni",
    "context": 64000,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "cost": {
      "input": 0.15
    }
  },
  "@cf/cloudflare/clef-flash": {
    "name": "clef-flash",
    "context": 24576,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "cost": {
      "input": 0.038
    }
  },
  "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b": {
    "name": "deepseek-r1-distill-qwen-32b",
    "context": 80000,
    "tool_call": false,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.497,
      "output": 4.881
    }
  },
  "@cf/deepseek-ai/deepseek-v4-flash-0731": {
    "name": "deepseek-v4-flash-0731",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": true,
    "reasoning_efforts": [
      "none",
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 0.44,
      "output": 1.32,
      "cache_read": 0.014
    }
  },
  "@cf/deepseek-ai/deepseek-v4-pro-0813": {
    "name": "deepseek-v4-pro-0813",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": true,
    "reasoning_efforts": [
      "none",
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 1.32,
      "output": 3.96,
      "cache_read": 0.044
    }
  },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": {
    "name": "DeepSeek V4.1 Flash 1017",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": true,
    "output": 1048576,
    "reasoning_efforts": [
      "none",
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 0.3,
      "output": 1.2,
      "cache_read": 0.006
    }
  },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1214": {
    "name": "deepseek-v4.1-flash-1214",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": true,
    "reasoning_efforts": [
      "none",
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 0.3,
      "output": 1.2,
      "cache_read": 0.006
    }
  },
  "@cf/utter-project/eurollm-9b-it": {
    "name": "eurollm-9b-it",
    "context": 32000,
    "tool_call": true,
    "reasoning": false,
    "vision": false,
    "paid": false
  },
  "@cf/google/gemma-2b-it-lora": {
    "name": "gemma-2b-it-lora",
    "context": 8192,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false
  },
  "@cf/zai-org/glm-4.7-flash": {
    "name": "GLM-4.7-Flash",
    "context": 131072,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "output": 131072,
    "cost": {
      "input": 0.0605,
      "output": 0.4
    }
  },
  "@cf/google/gemma-7b-it-lora": {
    "name": "gemma-7b-it-lora",
    "context": 3500,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false
  },
  "@cf/google/gemma-4-26b-a4b-it": {
    "name": "Gemma 4 26B A4B IT",
    "context": 256000,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": false,
    "output": 16384,
    "cost": {
      "input": 0.1,
      "output": 0.3,
      "cache_read": 0.05
    }
  },
  "@cf/aisingapore/gemma-sea-lion-v4-27b-it": {
    "name": "Gemma Sea Lion V4 27B It",
    "context": 128000,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 128000,
    "cost": {
      "input": 0.351,
      "output": 0.555
    }
  },
  "@cf/zai-org/glm-5.2": {
    "name": "glm-5.2",
    "context": 262144,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": true,
    "reasoning_efforts": [
      "none",
      "high",
      "max"
    ],
    "cost": {
      "input": 1.4,
      "output": 4.4,
      "cache_read": 0.26
    }
  },
  "@cf/zai-org/glm-5.3": {
    "name": "Glm 5.3",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": true,
    "output": 1048576,
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 1.4,
      "output": 4.4,
      "cache_read": 0.26
    }
  },
  "@cf/openai/gpt-oss-120b": {
    "name": "GPT OSS 120B",
    "context": 128000,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "output": 16384,
    "reasoning_efforts": [
      "low",
      "medium",
      "high"
    ],
    "cost": {
      "input": 0.35,
      "output": 0.75
    }
  },
  "@cf/zai-org/glm-5.3-flash": {
    "name": "glm-5.3-flash",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": true,
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ],
    "cost": {
      "input": 0.15,
      "output": 0.5,
      "cache_read": 0.03
    }
  },
  "@cf/moonshotai/kimi-k2.6": {
    "name": "kimi-k2.6",
    "context": 262144,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": true,
    "reasoning_efforts": [
      "none",
      "high"
    ],
    "cost": {
      "input": 0.95,
      "output": 4,
      "cache_read": 0.16
    }
  },
  "@cf/moonshotai/kimi-k2.7-code": {
    "name": "kimi-k2.7-code",
    "context": 262144,
    "tool_call": true,
    "reasoning": false,
    "vision": true,
    "paid": true,
    "cost": {
      "input": 0.95,
      "output": 4,
      "cache_read": 0.19
    }
  },
  "@cf/thinkingmachines/inkling-2-small": {
    "name": "Inkling 2 Small",
    "context": 1048576,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": true,
    "output": 1048576,
    "reasoning_efforts": [
      "none",
      "low",
      "medium",
      "high",
      "max"
    ],
    "cost": {
      "input": 0.3,
      "output": 1,
      "cache_read": 0.1
    }
  },
  "@cf/ibm-granite/granite-4.0-h-micro": {
    "name": "Granite 4.0 H Micro",
    "context": 131000,
    "tool_call": true,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 131000,
    "cost": {
      "input": 0.017,
      "output": 0.112
    }
  },
  "@cf/openai/gpt-oss-20b": {
    "name": "GPT OSS 20B",
    "context": 128000,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "output": 16384,
    "reasoning_efforts": [
      "low",
      "medium",
      "high"
    ],
    "cost": {
      "input": 0.2,
      "output": 0.3
    }
  },
  "@cf/meta/llama-3.1-8b-instruct-fp8": {
    "name": "llama-3.1-8b-instruct-fp8",
    "context": 32000,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.152,
      "output": 0.287
    }
  },
  "@cf/meta/llama-3.2-11b-vision-instruct": {
    "name": "Llama 3.2 11B Vision Instruct",
    "context": 128000,
    "tool_call": false,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "output": 128000,
    "cost": {
      "input": 0.0485,
      "output": 0.676
    }
  },
  "@cf/meta/llama-3.2-3b-instruct": {
    "name": "llama-3.2-3b-instruct",
    "context": 80000,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.0509,
      "output": 0.335
    }
  },
  "@cf/meta/llama-3.2-1b-instruct": {
    "name": "llama-3.2-1b-instruct",
    "context": 60000,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.027,
      "output": 0.201
    }
  },
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": {
    "name": "Llama 3.3 70B Instruct fp8 Fast",
    "context": 24000,
    "tool_call": true,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 24000,
    "cost": {
      "input": 0.293,
      "output": 2.253
    }
  },
  "@cf/meta-llama/llama-2-7b-chat-hf-lora": {
    "name": "llama-2-7b-chat-hf-lora",
    "context": 8192,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false
  },
  "@cf/meta/llama-4-scout-17b-16e-instruct": {
    "name": "Llama 4 Scout 17B 16E Instruct",
    "context": 131000,
    "tool_call": true,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "output": 16384,
    "cost": {
      "input": 0.27,
      "output": 0.85
    }
  },
  "@cf/meta/llama-guard-3-8b": {
    "name": "Llama Guard 3 8B",
    "context": 131072,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 131072,
    "cost": {
      "input": 0.484,
      "output": 0.03
    }
  },
  "@cf/mistralai/mistral-small-3.1-24b-instruct": {
    "name": "Mistral Small 3.1 24B Instruct",
    "context": 128000,
    "tool_call": true,
    "reasoning": false,
    "vision": true,
    "paid": false,
    "output": 128000,
    "cost": {
      "input": 0.351,
      "output": 0.555
    }
  },
  "@cf/mistral/mistral-7b-instruct-v0.2-lora": {
    "name": "mistral-7b-instruct-v0.2-lora",
    "context": 15000,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false
  },
  "@cf/nvidia/nemotron-3-120b-a12b": {
    "name": "nemotron-3-120b-a12b",
    "context": 256000,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.5,
      "output": 1.5
    }
  },
  "@cf/daily-co/phonellm-mini-alpha-2": {
    "name": "PhoneLLM Mini Alpha 2",
    "context": 262140,
    "tool_call": true,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 262140,
    "cost": {
      "input": 0.06,
      "output": 0.24
    }
  },
  "@cf/qwen/qwen3-30b-a3b-fp8": {
    "name": "qwen3-30b-a3b-fp8",
    "context": 32768,
    "tool_call": true,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.0509,
      "output": 0.335
    }
  },
  "@cf/qwen/qwen2.5-coder-32b-instruct": {
    "name": "Qwen2.5 Coder 32B Instruct",
    "context": 32768,
    "tool_call": false,
    "reasoning": false,
    "vision": false,
    "paid": false,
    "output": 32768,
    "cost": {
      "input": 0.66,
      "output": 1
    }
  },
  "@cf/qwen/qwq-32b": {
    "name": "qwq-32b",
    "context": 24000,
    "tool_call": false,
    "reasoning": true,
    "vision": false,
    "paid": false,
    "cost": {
      "input": 0.66,
      "output": 1
    }
  },
  "@cf/qwen/qwen3.8-27b": {
    "name": "Qwen3.8 27B",
    "context": 262144,
    "tool_call": true,
    "reasoning": true,
    "vision": true,
    "paid": false,
    "output": 262144,
    "reasoning_efforts": [
      "low",
      "medium"
    ],
    "cost": {
      "input": 0.45,
      "output": 3.2,
      "cache_read": 0.05
    }
  }
};
