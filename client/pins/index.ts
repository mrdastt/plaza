// The Pins part: its own pill above the message box and its card in the side panel. Counts come from one subscription per host.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { listPins, pinCounts } from "../../shared/rpc";
import type { PlazaHost } from "../host";
import type { ClientModule } from "../runner";
import { keepSubscribed } from "../subscribe";
import { makePinList } from "./PinList";

type Counts = Record<string, { count: number; unread: number; error?: boolean; rev: number }>;

export class PinCounts {
  private value: Counts = {};
  private readonly listeners = new Set<() => void>();
  set(next: Counts) {
    this.value = next;
    for (const listener of this.listeners) listener();
  }
  get(agentId: string): Counts[string] {
    return this.value[agentId] ?? { count: 0, unread: 0, rev: 0 };
  }
  /** Chats whose removed pin can still be brought back: their list stays, also after the last pin. */
  private readonly undoing = new Set<string>();
  setUndoing(agentId: string, on: boolean) {
    if (this.undoing.has(agentId) === on) return;
    if (on) this.undoing.add(agentId);
    else this.undoing.delete(agentId);
    for (const listener of this.listeners) listener();
  }
  /** Also a mistake in the project's pins file: whoever wrote it should see it, before any pin. */
  hasList(agentId: string) {
    return this.get(agentId).count > 0 || !!this.get(agentId).error || this.undoing.has(agentId);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}

export const pinLabel = (count: number) => `${count} ${count === 1 ? "pin" : "pins"}`;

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
        icon: "Pin",
        pillLabel: pinLabel,
        ownPill: true,
        count: (agentId) => counts.get(agentId).count,
        hasContent: (agentId) => counts.hasList(agentId),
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
