import { Plugin } from "@opencode/plugin";
import { setupSmartTitle } from "./adapter.mjs";

export default Plugin.define({
  id: "opencode-smart-title",
  setup: setupSmartTitle,
});
