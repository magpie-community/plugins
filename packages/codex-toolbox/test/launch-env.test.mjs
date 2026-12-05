import test from "node:test";
import assert from "node:assert/strict";
import { mergeNoProxy, isOurNoProxy } from "../lib/launch-env.mjs";

test("NO_PROXY keeps the user's own entries and appends loopback hosts", () => {
  assert.equal(mergeNoProxy("corp.internal,10.0.0.0/8"), "corp.internal,10.0.0.0/8,localhost,127.0.0.1,::1");
});

test("NO_PROXY does not duplicate hosts that are already listed", () => {
  assert.equal(mergeNoProxy("localhost,LOCALHOST"), "localhost,127.0.0.1,::1");
});

test("NO_PROXY accepts semicolon separators and blank input", () => {
  assert.equal(mergeNoProxy("a;b"), "a,b,localhost,127.0.0.1,::1");
  assert.equal(mergeNoProxy(""), "localhost,127.0.0.1,::1");
  assert.equal(mergeNoProxy(null), "localhost,127.0.0.1,::1");
});

test("only our loopback-only NO_PROXY counts as ours", () => {
  assert.equal(isOurNoProxy("localhost,127.0.0.1,::1"), true);
  assert.equal(isOurNoProxy(" 127.0.0.1 "), true);
  assert.equal(isOurNoProxy("corp.internal,localhost,127.0.0.1,::1"), false);
  assert.equal(isOurNoProxy(""), false);
  assert.equal(isOurNoProxy(null), false);
});