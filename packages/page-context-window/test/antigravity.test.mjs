import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findTranscriptPath,
  isAllowedTranscriptPath,
  isValidConvId,
  listBrainTranscripts,
  parseTranscript,
  resolveActiveConversation,
  resolveSessionTranscriptPath,
} from "../lib/antigravity.mjs";

const ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "ANTIGRAVITY_APP_DATA_DIR",
  "ANTIGRAVITY_BRAIN_DIR",
  "ANTIGRAVITY_ACTIVE_STATE",
  "PLUGIN_DATA",
];

function withEnv(overrides, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) {
    if (k in overrides) {
      if (overrides[k] === undefined) delete process.env[k];
      else process.env[k] = overrides[k];
    }
  }
  try {
    return fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

describe("antigravity conversation IDs & path security", () => {
  test("isValidConvId rejects traversal, slashes, null bytes, and short/invalid IDs", () => {
    expect(isValidConvId("cc111f22-404b-41f0-8c4f-2546655f9bd0")).toBe(true);
    expect(isValidConvId("session_01.test")).toBe(true);
    expect(isValidConvId("")).toBe(false);
    expect(isValidConvId("a")).toBe(false);
    expect(isValidConvId("../escape")).toBe(false);
    expect(isValidConvId("abc/def")).toBe(false);
    expect(isValidConvId("abc\\def")).toBe(false);
    expect(isValidConvId("abc\0def")).toBe(false);
    expect(isValidConvId(".hidden")).toBe(false);
  });

  test("rejects external junction / symlink traversal and accepts Windows mixed-case paths", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-agy-sec-"));
    try {
      const brainDir = join(tmp, "brain");
      const outsideDir = join(tmp, "outside-secret");
      const convA = join(brainDir, "conv-alpha");
      const convB = join(brainDir, "conv-beta");
      mkdirSync(join(convA, ".system_generated", "logs"), { recursive: true });
      mkdirSync(join(convB, "logs"), { recursive: true });
      mkdirSync(join(outsideDir, "logs"), { recursive: true });

      const validTp = join(convA, ".system_generated", "logs", "transcript_full.jsonl");
      const otherTp = join(convB, "logs", "transcript.jsonl");
      const outsideTp = join(outsideDir, "logs", "transcript.jsonl");
      writeFileSync(validTp, '{"type":"USER_INPUT","content":"hello"}\n', "utf-8");
      writeFileSync(otherTp, '{"type":"USER_INPUT","content":"beta"}\n', "utf-8");
      writeFileSync(outsideTp, '{"type":"USER_INPUT","content":"secret"}\n', "utf-8");

      const linkType = process.platform === "win32" ? "junction" : "dir";
      // Junction inside brain pretending to be conv-escape -> outsideDir
      const evilConv = join(brainDir, "conv-escape");
      symlinkSync(outsideDir, evilConv, linkType);

      // Nested junction shadowing logs inside conv-shadow
      const shadowConv = join(brainDir, "conv-shadow", ".system_generated");
      mkdirSync(shadowConv, { recursive: true });
      symlinkSync(join(outsideDir, "logs"), join(shadowConv, "logs"), linkType);

      // Cross-conversation junction inside conv-cross/logs -> convB/logs
      const crossConv = join(brainDir, "conv-cross");
      mkdirSync(crossConv, { recursive: true });
      symlinkSync(join(convB, "logs"), join(crossConv, "logs"), linkType);

      withEnv(
        {
          HOME: tmp,
          ANTIGRAVITY_BRAIN_DIR: brainDir,
          ANTIGRAVITY_ACTIVE_STATE: join(tmp, "active_state.json"),
        },
        () => {
          expect(isAllowedTranscriptPath(validTp, [brainDir], "conv-alpha")).toBe(true);
          // Windows case-insensitivity tolerance
          if (process.platform === "win32") {
            expect(isAllowedTranscriptPath(validTp.toUpperCase(), [brainDir], "CONV-ALPHA")).toBe(true);
          }
          // Cross-session path rejected
          expect(isAllowedTranscriptPath(otherTp, [brainDir], "conv-alpha")).toBe(false);
          // Non-transcript filename rejected
          expect(isAllowedTranscriptPath(join(convA, "logs", "secret.json"), [brainDir], "conv-alpha")).toBe(
            false,
          );
          // Junctions escaping brainDir or crossing sessions rejected
          expect(findTranscriptPath(evilConv, [brainDir], "conv-escape")).toBe("");
          expect(findTranscriptPath(join(brainDir, "conv-shadow"), [brainDir], "conv-shadow")).toBe("");
          expect(findTranscriptPath(crossConv, [brainDir], "conv-cross")).toBe("");

          const listed = listBrainTranscripts().map((x) => x.conversationId);
          expect(listed).toContain("conv-alpha");
          expect(listed).toContain("conv-beta");
          expect(listed).not.toContain("conv-escape");
          expect(listed).not.toContain("conv-shadow");
          expect(listed).not.toContain("conv-cross");
        },
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("antigravity transcript chunked parsing & hook active_state", () => {
  test("reads head title + tail 512KB of large transcript, detects CHECKPOINT, and skips non-numeric tokens", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-agy-large-"));
    try {
      const brainDir = join(tmp, "brain");
      const convDir = join(brainDir, "conv-large-01");
      const logsDir = join(convDir, ".system_generated", "logs");
      mkdirSync(logsDir, { recursive: true });
      const tp = join(logsDir, "transcript_full.jsonl");

      const firstUser = JSON.stringify({
        type: "USER_INPUT",
        content: "<USER_REQUEST>\nRefactor large file chunk reader carefully\n</USER_REQUEST>",
      });
      const filler = JSON.stringify({
        type: "TOOL_OUTPUT",
        payload: "a".repeat(600),
      });
      const fillers = Array.from({ length: 1100 }, () => filler);
      const malformedStep = JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 5,
        model: "claude-sonnet-4-5",
        input_tokens: "NaN",
        cache_read_tokens: 1000,
        output_tokens: 50,
      });
      const boolStep = JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 6,
        model: "claude-sonnet-4-5",
        input_tokens: 500,
        cache_read_tokens: true,
        output_tokens: 50,
      });
      const validStep1 = JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 7,
        model: "gemini-2.5-pro",
        input_tokens: 4000,
        cache_read_tokens: 16000,
        output_tokens: 500,
        created_at: "2026-11-30T03:00:00Z",
      });
      const checkpointStep = JSON.stringify({
        type: "CHECKPOINT",
        step_index: 8,
        model: "gemini-2.5-pro",
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 100,
        created_at: "2026-11-30T03:05:00Z",
      });

      const body = [firstUser, ...fillers, malformedStep, boolStep, validStep1, checkpointStep].join("\n") + "\n";
      expect(Buffer.byteLength(body, "utf-8")).toBeGreaterThan(512 * 1024);
      writeFileSync(tp, body, "utf-8");

      const parsed = parseTranscript(tp);
      expect(parsed).not.toBeNull();
      expect(parsed.firstUserText).toBe("Refactor large file chunk reader carefully");
      expect(parsed.stepCount).toBe(2);
      expect(parsed.checkpointCount).toBe(1);
      expect(parsed.compactions.length).toBe(1);
      expect(parsed.compactions[0].stepIndex).toBe(8);
      expect(parsed.lastEntry.type).toBe("CHECKPOINT");
      expect(parsed.lastEntry.usedTokens).toBe(10100);
      expect(parsed.lastEntry.cacheHitRate).toBeCloseTo(8000 / 10000, 6);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("accepts Hook activeTranscriptPath (case-insensitive on Win) and preserves empty new session without fallback", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-agy-hook-"));
    try {
      const brainDir = join(tmp, "brain");
      const activeStatePath = join(tmp, "plugin_data", "active_state.json");
      mkdirSync(join(tmp, "plugin_data"), { recursive: true });

      const oldConv = "conv-old-session";
      const oldLogs = join(brainDir, oldConv, ".system_generated", "logs");
      mkdirSync(oldLogs, { recursive: true });
      const oldTp = join(oldLogs, "transcript_full.jsonl");
      writeFileSync(
        oldTp,
        `${JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 1,
          model: "gpt-4o",
          input_tokens: 5000,
          cache_read_tokens: 15000,
          output_tokens: 400,
        })}\n`,
        "utf-8",
      );

      const newEmptyConv = "conv-brand-new";
      const newEmptyLogs = join(brainDir, newEmptyConv, ".system_generated", "logs");
      mkdirSync(newEmptyLogs, { recursive: true });

      const activeHookConv = "conv-hook-active";
      const hookLogs = join(brainDir, activeHookConv, "logs");
      mkdirSync(hookLogs, { recursive: true });
      const hookTp = join(hookLogs, "transcript.jsonl");
      writeFileSync(
        hookTp,
        `${JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 2,
          model: "claude-sonnet-4-5",
          input_tokens: 3000,
          cache_read_tokens: 9000,
          output_tokens: 300,
        })}\n`,
        "utf-8",
      );

      const hookTpGiven = process.platform === "win32" ? hookTp.toUpperCase() : hookTp;
      writeFileSync(
        activeStatePath,
        JSON.stringify({
          activeConversationId: activeHookConv,
          activeTranscriptPath: hookTpGiven,
          updatedTs: Date.now() / 1000 + 60,
          sessions: {
            [activeHookConv]: { transcriptPath: hookTpGiven },
          },
        }),
        "utf-8",
      );

      withEnv(
        {
          HOME: tmp,
          ANTIGRAVITY_BRAIN_DIR: brainDir,
          ANTIGRAVITY_ACTIVE_STATE: activeStatePath,
        },
        () => {
          // 1. Hook explicit transcriptPath accepted
          const resolvedHook = resolveActiveConversation("");
          expect(resolvedHook.source).toBe("active_state");
          expect(resolvedHook.hasLogs).toBe(true);
          expect(resolvedHook.conversationId).toBe(activeHookConv);
          expect(resolvedHook.parsed.lastEntry.usedTokens).toBe(12300);

          const directTp = resolveSessionTranscriptPath(activeHookConv, {
            activeConversationId: activeHookConv,
            activeTranscriptPath: hookTpGiven,
          });
          expect(directTp.toLowerCase()).toBe(hookTp.toLowerCase());

          // 2. Selecting empty new session preserves selected_empty and never falls back to old session
          const selEmpty = resolveActiveConversation(newEmptyConv);
          expect(selEmpty.source).toBe("selected_empty");
          expect(selEmpty.hasLogs).toBe(false);
          expect(selEmpty.conversationId).toBe(newEmptyConv);
          expect(selEmpty.parsed).toBeNull();

          // 3. Active hook pointing to an empty new session yields active_empty without fallback
          writeFileSync(
            activeStatePath,
            JSON.stringify({
              activeConversationId: newEmptyConv,
              updatedTs: Date.now() / 1000 + 120,
            }),
            "utf-8",
          );
          const actEmpty = resolveActiveConversation("");
          expect(actEmpty.source).toBe("active_empty");
          expect(actEmpty.hasLogs).toBe(false);
          expect(actEmpty.conversationId).toBe(newEmptyConv);
          expect(actEmpty.parsed).toBeNull();
        },
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
