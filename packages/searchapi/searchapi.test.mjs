import { expect, test } from "bun:test"
import { SearchApiTools } from "./index.mjs"

const { tool, search } = await SearchApiTools({})
const ctx = { agent: "test", abort: AbortSignal.timeout(5000) }
const seen = {}
const reply = (status, body) => async (url, init) => {
  seen.url = String(url)
  seen.init = init
  return new Response(JSON.stringify(body), { status })
}
const withFetch = async (impl, fn) => {
  const real = globalThis.fetch
  globalThis.fetch = impl
  process.env.SEARCHAPI_API_KEY = "sk_test"
  try {
    return await fn()
  } finally {
    globalThis.fetch = real
  }
}
const organic = (n) =>
  Array.from({ length: n }, (_, i) => ({ position: i + 1, title: `T${i + 1}`, link: `https://${i + 1}.test`, snippet: `s${i + 1}` }))

test("offers the tool and the search hook", () => {
  expect(Object.keys(tool)).toEqual(["web_search"])
  expect(tool.web_search.args.type).toBe("object")
  expect(typeof search.searchapi.execute).toBe("function")
})

test("web_search asks Google and reads organic_results", async () => {
  const body = { organic_results: [{ position: 1, title: "A", link: "https://a.test", snippet: "s", date: "Nov 3, 2026" }] }
  const out = await withFetch(reply(200, body), () => tool.web_search.execute({ query: "magpie plugins", count: 5, page: 2 }, ctx))
  expect(out.results).toEqual([{ position: 1, title: "A", link: "https://a.test", snippet: "s", date: "Nov 3, 2026" }])
  expect(seen.url).toBe("https://www.searchapi.io/api/v1/search?engine=google&q=magpie+plugins&num=5&page=2")
  expect(seen.init.headers.authorization).toBe("Bearer sk_test")
})

test("the search hook gives title, url, text, age", async () => {
  const body = { organic_results: [{ title: "A", link: "https://a.test", snippet: "s", date: "2 days ago" }] }
  const out = await withFetch(reply(200, body), () => search.searchapi.execute({ query: "x", count: 3, key: "k" }, ctx))
  expect(out).toEqual([{ title: "A", url: "https://a.test", text: "s", age: "2 days ago" }])
  expect(seen.init.headers.authorization).toBe("Bearer k")
})

test("count is sent as num up to 10, and the hook trims to count", async () => {
  await withFetch(reply(200, { organic_results: organic(10) }), async () => {
    const out = await search.searchapi.execute({ query: "x", count: 25, key: "k" }, ctx)
    expect(seen.url).toEndWith("&q=x&num=10")
    expect(out.length).toBe(10)
  })
  const out = await withFetch(reply(200, { organic_results: organic(3) }), () => search.searchapi.execute({ query: "x", count: 2, key: "k" }, ctx))
  expect(out.map((r) => r.title)).toEqual(["T1", "T2"])
})

test("web_search trims to count too, if a page comes back longer", async () => {
  const out = await withFetch(reply(200, { organic_results: organic(10) }), () => tool.web_search.execute({ query: "x", count: 3 }, ctx))
  expect(out.results.map((r) => r.title)).toEqual(["T1", "T2", "T3"])
  expect(seen.url).toEndWith("&q=x&num=3")
})

test("page 1 is the default and is not sent; later pages are", async () => {
  await withFetch(reply(200, { organic_results: organic(1) }), () => tool.web_search.execute({ query: "x", page: 1 }, ctx))
  expect(seen.url).toEndWith("/search?engine=google&q=x")
  await withFetch(reply(200, { organic_results: organic(1) }), () => tool.web_search.execute({ query: "x", page: 3 }, ctx))
  expect(seen.url).toEndWith("/search?engine=google&q=x&page=3")
})

test("a count or page that is no number sends neither", async () => {
  for (const v of ["many", NaN, 0, undefined]) {
    const out = await withFetch(reply(200, { organic_results: organic(1) }), () => tool.web_search.execute({ query: "x", count: v, page: v }, ctx))
    expect(out.results.length).toBe(1)
    expect(seen.url).toEndWith("/search?engine=google&q=x")
  }
})

test("google.com/goto links are passed on as given", async () => {
  const link = "https://www.google.com/goto?url=CAESabc"
  const out = await withFetch(reply(200, { organic_results: [{ title: "A", link }] }), () => search.searchapi.execute({ query: "x", key: "k" }, ctx))
  expect(out[0].url).toBe(link)
})

test("results with no link are dropped", async () => {
  const body = { organic_results: [{ title: "no link" }, { title: "A", link: "https://a.test" }] }
  const out = await withFetch(reply(200, body), () => tool.web_search.execute({ query: "x" }, ctx))
  expect(out.results.map((r) => r.link)).toEqual(["https://a.test"])
})

test("no results is an empty list, not an error", async () => {
  const body = { search_metadata: {}, error: "Google didn't return any results." }
  const out = await withFetch(reply(200, body), () => search.searchapi.execute({ query: "x", key: "k" }, ctx))
  expect(out).toEqual([])
})

test("an invalid key raises the error with its status", async () => {
  const err = await withFetch(reply(401, { error: "Invalid API key." }), () => search.searchapi.execute({ query: "x", key: "k" }, ctx)).catch((e) => e)
  expect(err.message).toBe("Invalid API key.")
  expect(err.status).toBe(401)
})

test("any other error in a 200 reply raises it, with no status", async () => {
  const err = await withFetch(reply(200, { error: "Something else." }), () => search.searchapi.execute({ query: "x", key: "k" }, ctx)).catch((e) => e)
  expect(err.message).toBe("Something else.")
  expect(err.status).toBeUndefined()
})

test("the search hook uses only the key magpie gives", async () => {
  let asked = false
  const impl = async () => ((asked = true), new Response("{}"))
  await expect(withFetch(impl, () => search.searchapi.execute({ query: "x" }, ctx))).rejects.toThrow("needs an API key")
  expect(asked).toBe(false)
})

test("web_search refuses a missing query and a missing key", async () => {
  await expect(tool.web_search.execute({ query: " " }, ctx)).rejects.toThrow("query is a string")
  delete process.env.SEARCHAPI_API_KEY
  await expect(tool.web_search.execute({ query: "x" }, ctx)).rejects.toThrow("SEARCHAPI_API_KEY")
})
