// Is the registry's Pins plugin (`paseo-pins`) installed and on in this daemon? It registers
// the same four tool names as Plaza's Pins, so Pins stays off while it is. Reads only the
// `pluginsEnabled` and `plugins` fields of the daemon's config.json and each plugin's manifest id.
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const PINS_PLUGIN_ID = "paseo-pins";

export const paseoHome = (env: NodeJS.ProcessEnv = process.env): string => env.PASEO_HOME || path.join(homedir(), ".paseo");

export function registryPinsOn(home: string): boolean {
  let config: { pluginsEnabled?: unknown; plugins?: Record<string, { enabled?: unknown; path?: unknown }> };
  try {
    config = JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"));
  } catch {
    return false;
  }
  if (config.pluginsEnabled === false) return false;
  for (const [id, entry] of Object.entries(config.plugins ?? {})) {
    if (entry?.enabled !== true) continue;
    if (id === PINS_PLUGIN_ID) return true;
    if (typeof entry.path !== "string") continue;
    try {
      const manifest = JSON.parse(readFileSync(path.join(entry.path, "paseo-plugin.json"), "utf8")) as { id?: unknown };
      if (manifest.id === PINS_PLUGIN_ID) return true;
    } catch {
      // A plugin folder without a readable manifest is not the Pins plugin.
    }
  }
  return false;
}

/** Calls `onChange` when the answer changes (config.json is polled every 2 s). Returns the stopper. */
export function watchRegistryPins(home: string, onChange: (on: boolean) => void): { on: boolean; stop(): void } {
  const file = path.join(home, "config.json");
  const state = { on: registryPinsOn(home), stop: () => unwatchFile(file, listener) };
  function listener() {
    const on = registryPinsOn(home);
    if (on === state.on) return;
    state.on = on;
    onChange(on);
  }
  watchFile(file, { interval: 2000, persistent: false }, listener);
  return state;
}
