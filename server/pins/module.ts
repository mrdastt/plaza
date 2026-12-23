import path from "node:path";
import type { ServerModule } from "../runner";
import { importOnce, pinsPluginDataDir } from "./import";
import type { PinStore } from "./store";
import { createPinTools } from "./tools";

export const PINS_BLOCKED =
  "Pins is off while the Pins plugin from the registry is on. Disable that plugin, then turn this on.";

export function pinsModule(deps: {
  store: PinStore;
  dataDir: string;
  isOn: () => boolean;
  registryPinsOn: () => boolean;
  /** After start: the first-run import is done, give its pins to chats and count. */
  onStarted: () => void;
}): ServerModule {
  return {
    id: "pins",
    blocked: () => (deps.registryPinsOn() ? PINS_BLOCKED : null),
    tools: createPinTools(deps.store, deps.isOn),
    guideLine:
      "- Pins: pin links and files the user will want to open again (pins_upsert, pins_apply; pins_list first). They show above the message box and in the Plaza side panel while this chat is open.",
    start() {
      let live = true;
      void importOnce(path.join(deps.dataDir, "pins"), pinsPluginDataDir(), path.join(deps.dataDir, "pins-import.json"))
        .then((result) => {
          if (result?.pins) console.log(`plaza pins: imported ${result.pins} pins in ${result.workspaces} workspaces`);
        })
        .catch((error) => console.error("plaza pins: import failed", error))
        .finally(() => live && deps.onStarted());
      return () => {
        live = false;
      };
    },
  };
}
