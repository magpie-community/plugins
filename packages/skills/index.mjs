// Search and read agent skills, as tools for every agent: the Library skills
// the calling agent is given (the host's ctx.skills and ctx.readSkill, which
// package.json's "skills:read" asks for), skills.sh's directory, and SKILL.md
// files on GitHub. The arguments are JSON Schema, so the package needs no
// zod and no other dependency. Nothing is installed or written.
import { inLibrary, library, parseRef, readOnline, searchLibrary, searchOnline } from "./skills.mjs"

const sources = ["library", "online", "all"]

const count = (v) => {
  if (v === undefined || v === null || v === "") return 10
  const n = Math.trunc(Number(v))
  if (!Number.isFinite(n) || n < 1) throw new Error("limit is a number from 1 to 50")
  return Math.min(n, 50)
}

export const SkillsTools = async () => ({
  tool: {
    search_skills: {
      description:
        "Searches agent skills (a folder with a SKILL.md of instructions for a kind of task) by what they do. " +
        "source library looks only at the skills already given to this agent; online searches the public skills.sh directory; " +
        "all (the default) gives the library's first, then online ones, each online hit saying whether the library has it. " +
        "Each hit has an id to pass to read_skill.",
      args: {
        type: "object",
        properties: {
          query: { type: "string", description: "what the skill is for, e.g. pdf forms, react testing; empty lists the library's skills" },
          source: { type: "string", enum: sources, description: "library, online or all (the default)" },
          limit: { type: "number", description: "how many hits at most, 1 to 50 (10 when left out)" },
        },
      },
      async execute(args, ctx) {
        const q = args.query === undefined || args.query === null ? "" : String(args.query).trim()
        const source = args.source === undefined || args.source === "" ? "all" : String(args.source)
        if (!sources.includes(source)) throw new Error(`source is one of ${sources.join(", ")}`)
        const limit = count(args.limit)
        const signal = ctx?.abort
        const lib = library(ctx)
        if (source === "library") {
          if (lib.error) throw new Error(lib.error)
          return { results: searchLibrary(lib.skills, q).slice(0, limit) }
        }
        if (source === "online") {
          if (q.length < 2) throw new Error("an online search needs a query of 2 characters or more")
          const found = await searchOnline(q, limit, signal)
          return { results: lib.skills ? marked(lib.skills, found) : found }
        }
        // all: the library's first, then skills.sh's up to limit; one side
        // failing still gives the other, with why
        const out = { results: lib.skills ? searchLibrary(lib.skills, q).slice(0, limit) : [] }
        if (lib.error) out.library_error = lib.error
        const room = limit - out.results.length
        if (room > 0 && q.length >= 2) {
          try {
            out.results.push(...(lib.skills ? marked(lib.skills, await searchOnline(q, room, signal)) : await searchOnline(q, room, signal)))
          } catch (e) {
            if (signal?.aborted) throw e
            if (lib.error) throw new Error(`${lib.error}; online: ${e.message}`)
            out.online_error = e.message
          }
        } else if (lib.error && q.length < 2) {
          throw new Error(`${lib.error}, and an online search needs a query of 2 characters or more`)
        }
        return out
      },
    },
    read_skill: {
      description:
        "Reads a skill's SKILL.md, the instructions to follow for its task. " +
        "id is one from search_skills: library:<name> for a skill given to this agent, or an online skill as owner/repo/skill " +
        "(skills.sh's id), a GitHub link to its folder or SKILL.md, or a skills.sh link. Reads only; installs nothing.",
      args: {
        type: "object",
        properties: {
          id: { type: "string", description: "e.g. library:pdf, owner/repo/skill, https://github.com/owner/repo/tree/main/skills/name" },
        },
        required: ["id"],
      },
      async execute(args, ctx) {
        const lib = library(ctx)
        const ref = parseRef(args.id, lib.skills)
        if (ref.library !== undefined) {
          if (lib.error) throw new Error(lib.error)
          const s = lib.skills.find((k) => k.name === ref.library)
          if (!s) throw new Error(`no skill ${ref.library} in the Library given to this agent`)
          if (typeof ctx.readSkill !== "function") throw new Error("this host doesn't read Library skills")
          const text = await ctx.readSkill(s.name)
          return { id: `library:${s.name}`, name: s.name, source: "library", from: s.source ?? "", text }
        }
        const { url, text } = await readOnline(ref, ctx?.abort)
        const id = ref.repo ? (ref.skill ? `${ref.repo}/${ref.skill}` : ref.repo) : String(args.id).trim()
        const hit = ref.repo && ref.skill && lib.skills ? inLibrary(lib.skills, { id: `${ref.repo}/${ref.skill}`, name: ref.skill }) : null
        return { id, source: "online", url, text, ...(hit ? { library_id: `library:${hit.name}` } : {}) }
      },
    },
  },
})

// marked is online hits, each the library has saying so
function marked(skills, found) {
  return found.map((h) => {
    const s = inLibrary(skills, h)
    return s ? { ...h, library_id: `library:${s.name}` } : h
  })
}
