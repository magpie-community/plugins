// Whether anyone has the office open. The page loads live.js again every
// second, through magpie's own file server, so the host is never told; but
// a read of a file moves its access time (macOS APFS, Linux's relatime,
// Windows NTFS alike). After each look that saw a read, and after each
// write of live.js (wrote), the access time is set BEHIND the clock, so the
// next read shows again. Most of the time nobody has the page open, and
// then the session files needn't be read every second and a half.
//
// The page asks for live.js at one address (plugins#3032), so the file
// server is asked "changed since?", and answers "not modified" without
// reading the file for as long as its modification time, in whole seconds,
// hasn't moved: no read would show, and a second write within a second
// would never reach the page. So the same calls move the modification time
// on by a whole second at least, also past the one a host before this one
// left, which a page still open may hold.
//
// A disk that keeps no access times (noatime, an HFS+ drive) shows no read
// at all, so this is tried once on live.js itself: if our own read doesn't
// show, every look answers "read", which is how it was before.
import { readFileSync, statSync, utimesSync } from "node:fs"

// whether a tick reads the session files: always while the page reads
// live.js, else once in every ms (a clock set back reads at once)
export function due(now, at, reading, every) {
  return reading || now < at || now - at >= every
}

const BEHIND = 10e3

export function createReadWatch(file, fs = {}) {
  const stat = fs.stat || statSync
  const utimes = fs.utimes || utimesSync
  const clock = fs.now || Date.now
  const read = fs.read || ((f) => readFileSync(f))
  let works = null // null until tried: unknown, so "read"

  let armed = 0 // the access time set last, ms
  let second = 0 // the modification time set last, whole seconds
  try { second = Math.floor(stat(file).mtimeMs / 1000) } catch {}

  // unread, and changed to a page that asks
  function arm() {
    const now = clock()
    second = Math.max(Math.floor(now / 1000), second + 1)
    armed = now - BEHIND
    utimes(file, armed / 1000, second)
  }
  // half of BEHIND: coarse times, and a disk that rounds them. A clock set
  // back past the time set can't tell: read
  const read_ = (st) => st.atimeMs > armed + BEHIND / 2 || clock() < armed

  return {
    get works() { return works },
    // true when live.js was read since the last look, or when that can't
    // be known here
    seen() {
      try {
        if (works === null) {
          arm()
          read(file)
          works = read_(stat(file))
          if (works) arm()
          return true
        }
        if (!works) return true
        if (!read_(stat(file))) return false
        arm()
        return true
      } catch {
        // no live.js yet, or it can't be stat'ed or touched: unknown
        return true
      }
    },
    // live.js was written anew: its access time is its write, not a read
    wrote() {
      try { arm() } catch {}
    },
  }
}
