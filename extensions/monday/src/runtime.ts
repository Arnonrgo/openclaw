import { createPluginRuntimeStore, type PluginRuntime } from "openclaw/plugin-sdk/runtime-store";

const { setRuntime: setMondayRuntime, getRuntime: getMondayRuntime } =
  createPluginRuntimeStore<PluginRuntime>({
    pluginId: "monday",
    errorMessage: "monday runtime not initialized - plugin not registered",
  });

export { getMondayRuntime, setMondayRuntime };
