import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { gatewayCandidates, gatewayUsage } from "../lib/gateway.mjs";

const GATEWAY_ENV_KEYS = ["MAGPIE_USAGE_TREE_GATEWAY", "MAGPIE_GATEWAY", "MAGPIE_ADDR"];

function withEnv(env, fn) {
  const saved = {};
  for (const key of GATEWAY_ENV_KEYS) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of GATEWAY_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("MAGPIE_ADDR=[::1]:port stays an IPv6 loopback candidate", () => {
  withEnv({ MAGPIE_ADDR: "[::1]:3425" }, () => {
    assert.equal(gatewayCandidates()[0], "http://[::1]:3425");
  });
});

test("MAGPIE_ADDR accepts other bracketed IPv6 literals", () => {
  withEnv({ MAGPIE_ADDR: "[fe80::1]:3425" }, () => {
    assert.equal(gatewayCandidates()[0], "http://[fe80::1]:3425");
  });
});

test("MAGPIE_ADDR accepts a bracketed IPv6 literal in uppercase hex", () => {
  withEnv({ MAGPIE_ADDR: "[FE80::1]:3425" }, () => {
    assert.equal(gatewayCandidates()[0], "http://[FE80::1]:3425");
  });
});

test("MAGPIE_ADDR wildcards still rewrite to 127.0.0.1", () => {
  withEnv({ MAGPIE_ADDR: "0.0.0.0:3425" }, () => {
    assert.equal(gatewayCandidates()[0], "http://127.0.0.1:3425");
  });
  withEnv({ MAGPIE_ADDR: "[::]:3425" }, () => {
    assert.equal(gatewayCandidates()[0], "http://127.0.0.1:3425");
  });
});

test("a successful HTTP answer that is not a JSON object is an error", async (t) => {
  const replies = [
    ["text/html", "<html>not the usage API</html>"],
    ["application/json", "[1, 2, 3]"],
  ];
  const gateway = createServer((_req, res) => {
    const [type, body] = replies.shift() || ["application/json", "null"];
    res.writeHead(200, { "Content-Type": type });
    res.end(body);
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => gateway.close(resolve)));

  const options = {
    gateway: `http://127.0.0.1:${gateway.address().port}`,
    timeout: 2_000,
  };
  await assert.rejects(gatewayUsage("today", options), /invalid JSON object/);
  await assert.rejects(gatewayUsage("today", options), /invalid JSON object/);
});
