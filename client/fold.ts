// Which Plaza parts the user folded. The plugin SDK has no device storage, so this keeps the
// fold state in the app's own `localStorage` where there is one (web and desktop) and in memory
// elsewhere (iOS and Android keep it until the app restarts). Shared by the panel and the popover.
import { useSyncExternalStore } from "react";

const KEY = "plaza.folded";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const deviceStorage = (): Storage | null => {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    return null;
  }
};

export class FoldState {
  private folded: Record<string, boolean>;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage | null = deviceStorage()) {
    this.folded = {};
    try {
      const saved = JSON.parse(storage?.getItem(KEY) ?? "{}");
      if (saved && typeof saved === "object") this.folded = saved;
    } catch {
      // A broken value reads as nothing folded.
    }
  }

  /** A part with nothing in it is always folded; else what the user last chose (open unless
   * `byDefault`: the panel's Settings starts folded). */
  isFolded(id: string, empty: boolean, byDefault = false): boolean {
    return empty || (this.folded[id] ?? byDefault);
  }

  toggle(id: string, byDefault = false) {
    this.set(id, !(this.folded[id] ?? byDefault));
  }

  set(id: string, folded: boolean) {
    this.folded = { ...this.folded, [id]: folded };
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.folded));
    } catch {
      // Full or blocked storage: the fold still holds for this session.
    }
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  snapshot = () => this.folded;
}

export function useFolds(folds: FoldState) {
  useSyncExternalStore(folds.subscribe, folds.snapshot, folds.snapshot);
  return folds;
}

/** The app's one fold state, for the panel, the popover and the parts. */
export const folds = new FoldState();
