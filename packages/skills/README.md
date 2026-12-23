# @magpie-community/tools-skills

Search and read agent skills, as tools [magpie](https://usemagpie.ai) offers every agent it connects. An agent that only has tools, not a skills folder of its own, can find a skill for the task at hand and follow its SKILL.md: one from the Library skills magpie gives that agent, or one from [skills.sh](https://skills.sh) or GitHub. Nothing is installed and nothing is written to disk.

Install it from magpie's **Plugins › Discover**, or with:

```sh
magpie plugin add @magpie-community/tools-skills
magpie plugin            # lists its tools
```

magpie serves the tools on its MCP server, `/mcp/magpie/tools`, to every agent it has connected. Their names start with the plugin's short name, `skills`: `skills_search_skills` and `skills_read_skill`.

The Library side needs magpie v0.1.6755 or later, which tells a plugin that asks for `"skills:read"` (this one does, in its package.json) the skills given to the calling agent. With an older magpie, or in another app, `source: "online"` still works and `library` says it isn't available.

## Tools

**`search_skills`** `{query?, source?, limit?}` finds skills by what they do.

- `source: "library"` looks only at the Library skills given to the calling agent, by name and description. Every word of `query` has to be in one of them; an empty query lists them all.
- `source: "online"` searches skills.sh (a query of 2 characters or more).
- `source: "all"` (the default) gives the Library's hits first, then skills.sh's. An online hit the Library already has carries `library_id`. If one side fails, the other's hits still come back, with `library_error` or `online_error` saying why.
- `limit` is 1 to 50, 10 by default, counted over both sides.

Each hit has an `id` for `read_skill`: `library:<name>`, or `owner/repo/skill` for an online one.

**`read_skill`** `{id}` answers a skill's SKILL.md as `text`.

- `library:<name>` (or just the name) reads a Library skill given to the calling agent; magpie reads it, and only those.
- `owner/repo/skill` reads it from the repository's default branch on GitHub: `skills/<skill>/SKILL.md`, `<skill>/SKILL.md`, `.claude/skills/<skill>/SKILL.md`, `skill/<skill>/SKILL.md`, or a root `SKILL.md` whose name is the skill, then any folder of that name in the repository's file list.
- A GitHub link to a folder or a SKILL.md (`github.com/…/tree/…`, `…/blob/…`, `raw.githubusercontent.com/…`) or a skills.sh skill page is read as given. No other site is fetched.
- A file over 1 MiB is refused. A failed request is the tool's error, naming who answered what.

## Test

```sh
bun test packages/skills
```

The tests stub `fetch` and never reach the network.

中文：给 magpie 连接的每个 agent 提供技能搜索与阅读工具。`search_skills` 在 magpie 给这个 agent 的 Library 技能里、skills.sh 上，或两边一起（Library 的结果在前）按用途查找技能；`read_skill` 读出一个技能的 SKILL.md，Library 的由 magpie 读，线上的从 GitHub 读。只读，不安装，不写任何文件。
