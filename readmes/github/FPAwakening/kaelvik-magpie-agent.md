# Kaelvik Agent for Magpie

Manage Kaelvik from Magpie's Agents and Library views. Requires a Kaelvik desktop build that supports Magpie-managed mode. Earlier releases without that mode are not compatible.

## Setup

1. In Kaelvik, enable its Magpie integration and select Magpie-managed mode. Authorize once to prepare the managed configuration directory.
2. In Magpie, install the Kaelvik Agent plugin and choose a model for Kaelvik in Agents.
3. In Library, assign only the instructions, skills and MCP servers that Kaelvik should use. Enable the MCP Router if required.
4. In Kaelvik, choose allowed resources and authorize synchronization.

The adapter declares Kaelvik's configuration paths and writes model connection settings through Magpie. It has no provider sign-in, no runtime dependencies and no embedded credentials. Kaelvik only permits the assigned local gateway and per-agent MCP route, and does not fall back to an unrelated model or the entire library when those assignments are unavailable. Tool calls remain subject to Kaelvik's confirmation and policy checks.

To disconnect, select the default model for Kaelvik in Magpie, withdraw any assigned Library resources, and disconnect in Kaelvik. The integration does not run skill scripts, hooks or subagents automatically.

License: AGPL-3.0-only.