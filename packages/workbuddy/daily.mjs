import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { cycle } from "./travel.mjs"
import { collect } from "./rewards.mjs"

export const dailyOption = {
  key: "buddy_daily", label: "Daily Buddy activities", default: false,
  labels: { zh: "猫猫每日自动活动" },
  description: "Collect and dispatch Buddy, redeem streak rewards and use free draws. Automated participation may result in account restrictions.",
  descriptions: { zh: "每天领取旅行奖励并派出，领取全部可领连登档位，用完免费抽奖机会。自动参加活动可能导致账号受限。" },
}

export const boxesOption = {
  key: "buddy_boxes", label: "Open Buddy boxes during daily activities", default: false,
  labels: { zh: "每日活动中自动开盲盒" },
  description: "Requires Daily Buddy activities. Spend 10 energy per box until fewer than 10 remain.",
  descriptions: { zh: "需开启猫猫每日自动活动。每 10 能量开一个盲盒，直到不足 10 能量。" },
}

// WorkBuddy CN resets at midnight in China, regardless of the host timezone.
export const dayOf = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
const retryAt = new Map()

function completed(path, day) {
  try { return JSON.parse(readFileSync(path, "utf8")).day === day }
  catch (e) { if (e.code !== "ENOENT") throw e; return false }
}

// The CLI and the gateway may both refresh the same account. Recheck the
// journal under a short exclusive lock; recover a lock left by a power loss.
export async function daily(file, uid, enabled, client, boxes, clock = Date.now) {
  if (!file || !uid || !enabled()) return
  const day = dayOf(clock())
  const id = createHash("sha256").update(String(uid)).digest("hex").slice(0, 24)
  const path = `${file}.buddy-${id}.json`
  const lock = path + ".lock"
  if (completed(path, day) || retryAt.get(path) > clock()) return
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 })
  } catch (e) {
    if (e.code !== "EEXIST") throw e
    if (clock() - statSync(lock).mtimeMs > 5 * 60000) unlinkSync(lock)
    return
  }
  try {
    const active = () => enabled() && dayOf(clock()) === day
    if (completed(path, day) || !active()) return
    retryAt.set(path, clock() + 30 * 60000)
    const trip = await cycle(client(), active)
    const sentToday = trip.depart_at > 0 && dayOf(trip.depart_at * 1000) === day
    if (trip.state === "traveling" && !sentToday && trip.daily_limit_reached !== true) {
      const seconds = trip.arrive_at - trip.server_now
      if (seconds > 0) retryAt.set(path, clock() + (seconds + 2) * 1000)
      return
    }
    if (!(sentToday || trip.daily_limit_reached === true) || !active()) return
    await collect(client, active, boxes)
    if (!active()) return
    writeFileSync(path + ".tmp", JSON.stringify({ day }), { mode: 0o600 })
    renameSync(path + ".tmp", path)
    retryAt.delete(path)
  } finally { unlinkSync(lock) }
}
