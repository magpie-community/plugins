#!/usr/bin/env node
import { basename, isAbsolute, join, resolve, sep } from "node:path";

const home = process.env.HOME;
if (!home || !isAbsolute(home) ||
    !resolve(home).split(sep).slice(0, -1).some((part) => part.startsWith("magpie-colab-tests-"))) {
  throw new Error("Mock executable only runs inside test profile directories");
}
const args = process.argv.slice(2);
if (process.env.GOOGLE_APPLICATION_CREDENTIALS === join(process.env.CLOUDSDK_CONFIG, "application_default_credentials.json")) {
  throw new Error("Explicit ADC must not use the SDK-default special case");
}
if (args[0] !== "--auth" || args[1] !== "adc" || args[2] !== "--config") {
  throw new Error("Mock requires isolated ADC");
}
const profile = basename(process.env.HOME);
if (args[4] === "usage") {
  console.log(`Current balance: ${profile === "mock-empty" ? "0.00" : "25.00"} compute units`);
  console.log("Usage rate: 1.00/hr\nActive assignments: 1");
} else if (args[4] === "exec") {
  if (profile === "mock-quota") {
    console.error("HTTP 429 RESOURCE_EXHAUSTED\nRetry-After: 120");
    process.exitCode = 1;
  } else {
    let code = "";
    for await (const chunk of process.stdin) code += chunk;
    console.log(JSON.stringify({ profile, code, session: args[6], config: args[3] }));
  }
} else {
  throw new Error("Runtime creation and all other commands are forbidden in the mock");
}
