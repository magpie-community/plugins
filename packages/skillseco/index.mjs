// Tools magpie offers every agent (its MCP server /mcp/magpie/tools,
// as skillseco_status and skillseco_checkup). Arguments are JSON
// Schema, so the package needs no zod and no other dependency.
//
// Both tools are read-only and local. status reads the SkillsEco
// ledger on this computer and returns aggregates only (never task
// text); checkup runs the installed skillseco CLI's read-only
// population checkup with a fixed command line. Nothing here writes,
// deletes, demotes or retires a skill: SkillsEco's own governance
// keeps every structural change behind a human approval gate, and
// this plugin does not widen that.
import { MAX_SKILLS, readStatus } from "./status.mjs"
import { runCheckup } from "./checkup.mjs"

export const SkillsecoTools = async (_input, options) => ({
  tool: {
    status: {
      description:
        "SkillsEco ledger summary from this computer: how many recorded runs, outcome mix, " +
        "baseline coverage (the share of runs compared against a no-skill baseline), gains vs " +
        "regressions, per-skill run counts, and shadow self-organization proposals awaiting " +
        "human adjudication. Aggregates only — task text is never returned. Zero network, " +
        "zero tokens, no writes. Use it when the user asks how their skill population is " +
        "doing or which skills have evidence behind them; call skillseco_checkup for the " +
        "scored health check.",
      args: {
        type: "object",
        additionalProperties: false,
        properties: {
          skills: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_SKILLS,
            description: `Optional skill names to look up (up to ${MAX_SKILLS}); omit for the most-run skills`,
          },
        },
      },
      async execute(args) {
        return readStatus(args || {}, { options })
      },
    },
    checkup: {
      description:
        "Run the local skillseco CLI's read-only population checkup: a 7-dimension score " +
        "(contract completeness, duplicates/conflicts, staleness, credit distribution, niche " +
        "coverage, toxicity suspicion, evidence supply), the issue list and the top-3 fixes. " +
        "Needs skillseco installed (pip install skillseco); says so plainly when it is not. " +
        "Read-only: it changes no skill and writes no state; suggested fixes stay " +
        "approval-gated in SkillsEco itself.",
      args: { type: "object", additionalProperties: false, properties: {} },
      async execute(_args, ctx) {
        return runCheckup({ options, signal: ctx?.abort })
      },
    },
  },
})
