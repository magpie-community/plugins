// Whether anyone has the office open. The page loads live.js again every
// second, through magpie's own file server, so the host is never told; but
// a read of a file moves its access time past its modification time
// (macOS APFS, Linux's relatime, Windows NTFS alike). After each look, and
// after each write of live.js (wrote), the access time is set a second
// behind the modification time, so the next read shows again. A read is an
// access time less than half a second behind: Linux keeps coarse times, and
// a read in the same tick as the write leaves both times equal. Most of the time nobody has the page open, and then the
// session files needn't be read every second and a half.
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

export function createReadWatch(file, fs = {}) {
  const stat = fs.stat || statSync
  const utimes = fs.utimes || utimesSync
  const read = fs.read || ((f) => readFileSync(f))
  let works = null // null until tried: unknown, so "read"

  // the access time a second behind the modification time: unread
  function arm(st = stat(file)) {
    utimes(file, (st.mtimeMs - 1000) / 1000, st.mtimeMs / 1000)
  }
  const read_ = (st) => st.atimeMs > st.mtimeMs - 500

  return {
    get works() { return works },
    // true when live.js was read since the last look, or when that can't
    // be known here
    seen() {
      try {
        if (works === null) {
          arm()
          read(file)
          const st = stat(file)
          works = read_(st)
          if (works) arm(st)
          return true
        }
        if (!works) return true
        const st = stat(file)
        if (!read_(st)) return false
        arm(st)
        return true
      } catch {
        // no live.js yet, or it can't be stat'ed or touched: unknown
        return true
      }
    },
    // live.js was written anew: its access time is its write, not a read
    wrote() {
      if (!works) return
      try { arm() } catch {}
    },
  }
}
