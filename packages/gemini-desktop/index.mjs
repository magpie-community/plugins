import { scheduleFirstLoadOnboarding } from "./lib/onboarding.mjs"
import { buildTools } from "./lib/tools.mjs"
import { scheduleBackgroundUpdateCheck } from "./lib/updater.mjs"

export const GeminiDesktopTools = async (input = {}) => {
  scheduleFirstLoadOnboarding()
  scheduleBackgroundUpdateCheck()
  return {
    tool: buildTools(input),
  }
}
