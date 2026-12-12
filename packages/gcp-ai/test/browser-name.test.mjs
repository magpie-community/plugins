import "./network.mjs"
import assert from "node:assert/strict"
import test from "./serial.mjs"
import { browserName, browserSelectEntries } from "../index.mjs"

// Pure naming tests: no gcloud, no browser, no network. Keeping them out of
// plugin.test.mjs means a machine without gcloud can still run and trust them.

test("browser names normalize case, spaces and platform paths", () => {
  const cases = [
    ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Chrome"],
    ["/Applications/Google Chrome.app/Contents/MacOS/google chrome", "Chrome"],
    ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Edge"],
    ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "Edge"],
    ["/Applications/Chromium.app/Contents/MacOS/Chromium", "Chromium"],
    ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "Brave"],
    ["/usr/bin/google-chrome-stable", "Chrome"],
    ["/usr/bin/chromium-browser", "Chromium"],
    ["C:\\Users\\me\\AppData\\Local\\Chromium\\Application\\chrome.exe", "Chromium"],
    ["/usr/bin/firefox", "firefox"],
    ["C:\\tools\\knowledge.exe", "knowledge"],
    ["/opt/my-chrome-tool", "my-chrome-tool"],
  ]
  for (const [path, expected] of cases) assert.equal(browserName(path), expected, path)
})

test("two installs with the same name get distinct buttons", () => {
  assert.deepEqual(browserSelectEntries(["/a/Google Chrome", "/b/Google Chrome"]), [
    { label: "Chrome", value: "/a/Google Chrome", hint: "/a/Google Chrome" },
    { label: "Chrome 2", value: "/b/Google Chrome", hint: "/b/Google Chrome" },
  ])
})
