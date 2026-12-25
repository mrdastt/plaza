// The server half of the module runner. Each module says why it can't run (if so), starts and
// returns its cleanup, and hands over its agent tools and its Agent guide line. Settings changes
// reconcile at once: no plugin reload. Tools and guide lines are handed to each chat when it
// opens (agent.open.before), so an off module gives new chats nothing.
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { MODULE_IDS, type ModuleId, untaughtModules } from "../shared/modules";
import type { PlazaState } from "../shared/rpc";
import { defaultSettings, STATUS_PLACES, type PlazaSettings } from "../shared/settings";

/** `ending`: the whole plugin stops (a reload, a daemon stop); otherwise this part was switched off. */
export type Cleanup = (ending: boolean) => void | Promise<void>;

export interface ServerModule {
  id: ModuleId;
  /** Plain words for why the module can't run now, or null when it can. */
  blocked?(): string | null;
  start?(): Cleanup;
  tools?: readonly AgentToolDefinition[];
  /** One line for the Agent guide: what this part is and how a chat uses it. */
  guideLine?: string;
}

export const GUIDE_HEADER = "Plaza (a Paseo plugin) is on here. Use its parts:";
export const GUIDE_MAX_LINES = 5;

type OpenRequest = Pick<PluginSessionOpenRequest, "purpose" | "provider" | "workspaceId" | "labels"> & {
  capabilities?: Partial<PluginSessionOpenRequest["capabilities"]>;
};

export class ModuleRunner {
  private readonly running = new Map<ModuleId, Cleanup>();
  private values: PlazaSettings = defaultSettings();
  private readonly unsupported = new Set<string>();
  private stopped = false;

  constructor(
    private readonly modules: readonly ServerModule[],
    private readonly onState: (state: PlazaState) => void = () => {},
  ) {}

  get settings(): PlazaSettings {
    return this.values;
  }

  private module(id: ModuleId) {
    return this.modules.find((m) => m.id === id);
  }

  private reason(id: ModuleId): string | null {
    return this.module(id)?.blocked?.() ?? null;
  }

  isActive(id: ModuleId): boolean {
    return !this.stopped && this.values.modules[id].on && this.reason(id) === null;
  }

  /** Applies new settings (or re-checks the blocks) and starts or stops modules to match. */
  reconcile(values?: PlazaSettings): void {
    if (this.stopped) return;
    if (values) this.values = values;
    for (const id of MODULE_IDS) {
      const want = this.isActive(id);
      const cleanup = this.running.get(id);
      if (want && !cleanup) {
        this.running.set(id, this.module(id)?.start?.() ?? (() => {}));
      } else if (!want && cleanup) {
        this.running.delete(id);
        void Promise.resolve(cleanup(false)).catch((error) => console.error(`plaza: stopping ${id} failed`, error));
      }
    }
    this.onState(this.state());
  }

  state(): PlazaState {
    const entry = (id: ModuleId) => ({ on: this.values.modules[id].on, active: this.isActive(id), reason: this.reason(id) });
    const status = this.values.modules.status;
    return {
      modules: Object.fromEntries(MODULE_IDS.map((id) => [id, entry(id)])) as PlazaState["modules"],
      statusPlaces: STATUS_PLACES.filter((place) => status[place]),
      guideUnsupported: [...this.unsupported].sort(),
      openOnQuestion: this.values.modules.questions.openPanel,
      keepTab: this.values.keepTab,
    };
  }

  /** What a chat gets when it opens: tools of active modules, and the guide lines when it applies. */
  contributions(request: OpenRequest): { tools: AgentToolDefinition[]; lines: string[] } {
    if (this.stopped || request.purpose === "history") return { tools: [], lines: [] };
    const skip = untaughtModules(request.labels);
    const active = this.modules.filter((m) => this.isActive(m.id) && !skip.has(m.id));
    const tools = request.workspaceId ? active.flatMap((m) => m.tools ?? []) : [];
    return { tools, lines: this.guideLines(request, active) };
  }

  private guideLines(request: OpenRequest, active: readonly ServerModule[]): string[] {
    if (!active.some((m) => m.id === "guide")) return [];
    // Older daemons send no capabilities; they apply the lines for the providers that can.
    if (request.capabilities?.appendSystemPrompt === false) {
      if (!this.unsupported.has(request.provider)) {
        this.unsupported.add(request.provider);
        this.onState(this.state());
      }
      return [];
    }
    const lines = active
      .flatMap((m) => (m.guideLine && (m.tools?.length ? request.workspaceId : true) ? [m.guideLine] : []));
    return lines.length ? [GUIDE_HEADER, ...lines].slice(0, GUIDE_MAX_LINES) : [];
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const cleanups = [...this.running.values()];
    this.running.clear();
    await Promise.allSettled(cleanups.map((c) => c(true)));
  }
}
