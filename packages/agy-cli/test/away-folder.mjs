import assert from "node:assert/strict"
import { test } from "node:test"
import { workDirectory } from "../index.mjs"

test("a working directory on a stranger's computer is not looked at on Windows", () => {
  const looked = []
  const stat = (dir) => { looked.push(dir); return { isDirectory: () => true } }
  for (const dir of ["\\\\evil.example\\share\\app", "\\\\8.8.8.8\\share", "\\\\?\\UNC\\evil.example\\share", "//evil.example/share/app"]) {
    assert.equal(workDirectory(dir, "win32", stat), null, dir)
  }
  assert.deepEqual(looked, [])
  for (const dir of ["C:\\work\\app", "\\\\wsl.localhost\\Ubuntu\\home\\me", "\\\\192.168.1.4\\work\\app"]) {
    assert.equal(workDirectory(dir, "win32", stat), dir)
  }
  assert.equal(workDirectory("/mnt/c/work/app", "win32", stat), "C:\\work\\app")
  assert.equal(workDirectory("//evil.example/share", "linux", stat), "/evil.example/share")
})
