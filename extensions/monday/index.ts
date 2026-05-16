import { defineBundledChannelEntry } from "openclaw/plugin-sdk/channel-entry-contract";

export default defineBundledChannelEntry({
  id: "monday",
  name: "monday.com",
  description: "monday.com channel plugin for OpenClaw",
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./channel-plugin-api.js",
    exportName: "mondayPlugin",
  },
  runtime: {
    specifier: "./api.js",
    exportName: "setMondayRuntime",
  },
});
