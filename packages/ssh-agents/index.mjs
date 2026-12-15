// magpie-ssh-agents — a Magpie page plugin.
//
// The page is served by a small loopback HTTP service this module starts in
// Magpie's Bun plugin host. Nothing runs on the SSH servers except plain POSIX
// shell scripts piped through the system OpenSSH client.

import { startService } from "./lib/service.mjs"

export default {
  id: "magpie-ssh-agents",
  async server(_input, options = {}) {
    await startService(options || {})
    return {}
  },
}
