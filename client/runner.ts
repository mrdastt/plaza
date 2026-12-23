// The client half of the module runner: a module that becomes active starts (its parts and
// registrations), one that stops being active has its cleanup called. No plugin reload.
import type { ModuleId } from "../shared/modules";
import type { PlazaState } from "../shared/rpc";

export type Cleanup = () => void;

export interface ClientModule {
  id: ModuleId;
  start(): Cleanup;
  /** Called with each server state while the module runs (Status reads its placements here). */
  configure?(state: PlazaState): void;
}

export class ClientRunner {
  private readonly running = new Map<ModuleId, Cleanup>();

  constructor(private readonly modules: readonly ClientModule[]) {}

  reconcile(active: ReadonlySet<ModuleId>, state?: PlazaState): void {
    for (const module of this.modules) {
      const cleanup = this.running.get(module.id);
      if (active.has(module.id) && !cleanup) this.running.set(module.id, module.start());
      else if (!active.has(module.id) && cleanup) {
        this.running.delete(module.id);
        cleanup();
      }
      if (state && this.running.has(module.id)) module.configure?.(state);
    }
  }

  isRunning(id: ModuleId): boolean {
    return this.running.has(id);
  }

  stop(): void {
    for (const cleanup of this.running.values()) cleanup();
    this.running.clear();
  }
}
