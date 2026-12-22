# skillseco

Two tools for any agent:

- **`skillseco_status`** — what the local [SkillsEco](https://github.com/Greatbeing/SkillsEco)
  ledger has recorded: run count, outcome mix, baseline coverage, gains vs
  regressions, per-skill run counts, and shadow self-organization proposals
  awaiting human adjudication. Aggregates only — task text and notes are
  never returned. **No network, no tokens, no writes.**
- **`skillseco_checkup`** — the local `skillseco` CLI's read-only population
  checkup: a 7-dimension score (contract completeness, duplicates/conflicts,
  staleness, credit distribution, niche coverage, toxicity suspicion,
  evidence supply), the issue list, and the top-3 fixes.

```sh
magpie plugin add @magpie-community/tools-skillseco
pip install skillseco   # for skillseco_checkup; status works without it
```

## Why

Agent users accumulate skills the way they accumulate browser tabs: duplicates
that fight over the same trigger, stale ones nobody dares delete, and no
evidence about which ones actually help. SkillsEco is the governance layer
for that population — a fulfillment ledger (which skill ran, against what
baseline, with what outcome), negative selection (`audit`), and
self-organization proposals that stay in shadow mode behind a human approval
gate until their precision is proven. Its experiments are pre-registered and
the negative results are kept: single-shot selection did not beat native
discovery, and structural self-organization is scored zero until evidence
supply crosses the line (see the
[evidence](https://github.com/Greatbeing/SkillsEco#evidence)).

This plugin is the read side of that, for every agent magpie connects: an
agent can answer "how is my skill population doing, and which skills have
evidence?" without the user opening a terminal.

## How it works

- `status` reads `~/.skillseco/ledger.jsonl` and
  `~/.skillseco/organize-shadow.jsonl` on this computer (options:
  `state_dir`, `ledger_file`). It returns counts and per-skill aggregates
  only. A missing ledger is reported as such, with the install hint — not
  an error.
- `checkup` runs one fixed command, `skillseco checkup --format json`,
  without a shell and with no caller-supplied arguments, so a tool argument
  can never become a CLI flag. The binary name is the `cli` option (default
  `skillseco`), set by the user in magpie. The CLI's checkup is read-only:
  it writes no ledger, state or shadow log.

Nothing here writes, deletes, demotes or retires a skill. SkillsEco's
governance keeps every structural change behind a human approval gate
(shadow proposals need ≥10 adjudications at ≥0.5 precision before any
automation), and this plugin does not widen that.

## Relation to the skills plugin

[`tools-skills`](../skills) finds and reads skills (Library, skills.sh,
GitHub). This package governs the population you already have: evidence,
duplicates, staleness and proposals. Search answers "what exists";
SkillsEco answers "what is mine doing".

## Options

```sh
magpie plugin options skillseco '{"cli": "/path/to/skillseco", "state_dir": "~/.skillseco"}'
```

## License

MIT. SkillsEco itself: <https://github.com/Greatbeing/SkillsEco>
(`pip install skillseco`, Python 3.10+, zero runtime dependencies).
