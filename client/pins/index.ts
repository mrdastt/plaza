// The Pins part of the Plaza side panel (not the pill). Counts come from one subscription per host.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { listPins, pinCounts } from "../../shared/rpc";
import type { PlazaHost } from "../host";
import type { ClientModule } from "../runner";
import { keepSubscribed } from "../subscribe";
import { makePinList } from "./PinList";

type Counts = Record<string, { count: number; unread: number; rev: number }>;

export class PinCounts {
  private value: Counts = {};
  private readonly listeners = new Set<() => void>();
  set(next: Counts) {
    this.value = next;
    for (const listener of this.listeners) listener();
  }
  get(agentId: string) {
    return this.value[agentId] ?? { count: 0, unread: 0, rev: 0 };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}

export function pinsClientModule(client: PluginClientContext, host: PlazaHost): ClientModule {
  return {
    id: "pins",
    start() {
      const counts = new PinCounts();
      const handle = keepSubscribed(client, pinCounts, (event) => counts.set(event.chats), "pin counts");
      const ensured = new Set<string>();
      const removePart = host.add({
        id: "pins",
        name: "Pins",
        empty: "No pins yet. Links and files this chat makes are pinned here.",
        icon: "Pin",
        count: (agentId) => counts.get(agentId).count,
        ensure(agentId) {
          if (ensured.has(agentId)) return;
          ensured.add(agentId);
          // Reading the list picks up the project's pins file; a change comes back as a count.
          void client.rpc(listPins, { agentId }).catch(() => ensured.delete(agentId));
        },
        subscribe: counts.subscribe,
        Section: makePinList(client, counts),
      });
      return () => {
        handle?.();
        removePart();
      };
    },
  };
}
