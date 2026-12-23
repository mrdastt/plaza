// A value the server pushes (one subscription per host per kind), that components read.
import { useSyncExternalStore } from "react";

export class Live<T> {
  private readonly listeners = new Set<() => void>();
  constructor(private value: T) {}
  set(next: T) {
    this.value = next;
    for (const listener of this.listeners) listener();
  }
  get = (): T => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}

export function useLive<T>(live: Live<T>): T {
  return useSyncExternalStore(live.subscribe, live.get, live.get);
}

/** Words for a count: plural(3, "task") is "3 tasks". */
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
