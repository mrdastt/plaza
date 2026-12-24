// Status per chat, kept per workspace. Every change also goes to workspace metadata
// `plaza.status` (the newest chat's status) and to the chat's own metadata, so sidebars and
// the composer line read it without Plaza's RPC.
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import { DocStore } from "../doc-store";
import {
  isDoneResumed,
  latest,
  STATUS_HISTORY,
  STATUS_METADATA_KEY,
  shown,
  type StatusEntry,
  statusEntrySchema,
  type StatusInput,
  toMetadata,
} from "../../shared/status";

const docSchema = z.object({ workspaceId: z.string(), agents: z.array(statusEntrySchema) });
type StatusDoc = z.infer<typeof docSchema>;

export interface StatusAgent {
  id: string;
  workspaceId: string;
  title: string | null;
}

export class StatusService {
  private readonly store: DocStore<"workspaceId", StatusDoc>;
  private entries = new Map<string, StatusEntry[]>();
  /** Chats whose turn started since Plaza did and hasn't ended. */
  readonly running = new Set<string>();
  private readonly now: () => string;

  constructor(
    directory: string,
    private readonly api: () => PaseoApi | undefined,
    private readonly onChange: () => void,
    now?: () => string,
  ) {
    this.now = now ?? (() => new Date().toISOString());
    this.store = new DocStore("workspaceId", directory, docSchema, (workspaceId) => ({ workspaceId, agents: [] }), (doc) => {
      this.entries.set(doc.workspaceId, doc.agents);
      this.onChange();
    });
  }

  all(): Record<string, StatusEntry[]> {
    return Object.fromEntries([...this.entries].filter(([, list]) => list.length > 0).map(([id, list]) => [id, list.map(shown)]));
  }

  /** Loads what is stored and puts it back into metadata (after the module was off). */
  async load(): Promise<void> {
    const docs = await this.store.all();
    this.entries = new Map(docs.map((doc) => [doc.workspaceId, doc.agents]));
    this.onChange();
    for (const doc of docs) void this.publish(doc.workspaceId, doc.agents.map((e) => e.agentId));
    await this.settle(docs);
  }

  /** A turn that ended while Plaza wasn't there to hear it (a daemon restart, the part switched off)
   * would leave its chat working for good: puts back the status of those that no longer run. */
  private async settle(docs: readonly StatusDoc[]): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const { workspaceId, agents } of docs)
      for (const { agentId, resumedIn } of agents) {
        if (resumedIn === undefined) continue;
        const chat = await api.agents.ref(agentId).refresh().catch(() => undefined);
        if (chat === undefined || chat?.agent.status === "running" || chat?.agent.status === "initializing") continue;
        // Asked last: a turn that starts meanwhile may not show as running yet.
        if (!this.running.has(agentId)) await this.turnEnded(agentId, workspaceId, resumedIn);
      }
  }

  async set(agent: StatusAgent, input: StatusInput): Promise<StatusEntry> {
    const entry = await this.store.update(agent.workspaceId, (doc) => {
      const stored = doc.agents.find((e) => e.agentId === agent.id);
      // The first status after a reply to a done chat is a job of its own, also when it is done at once.
      const old = stored && !isDoneResumed(stored) ? stored : undefined;
      const at = this.now();
      const done = input.done === true;
      // A new line pushes the current one into the history; `done` keeps the last line.
      // A status after done or stopped starts a new job: its history begins afresh.
      const fresh = !old || ((old.state !== "working" || old.resumedIn !== undefined) && !done);
      const moved = old && !fresh && !done && old.text !== input.text;
      const history = fresh ? [] : moved ? [step(old), ...old.history].slice(0, STATUS_HISTORY) : old.history;
      const next: StatusEntry = {
        agentId: agent.id,
        chat: agent.title,
        text: input.text ?? old?.text ?? input.summary ?? "Finished",
        state: done ? "done" : "working",
        summary: done ? (input.summary ?? null) : null,
        updatedAt: at,
        history,
      };
      doc.agents = [next, ...doc.agents.filter((e) => e.agentId !== agent.id)];
      return { save: true, result: next };
    });
    void this.publish(agent.workspaceId, [agent.id]);
    return entry;
  }

  /** A new turn started: a stopped or done chat shows as working until it sets a status or the turn
   * ends. A turn whose end never came (a restart) gives way to the new one. */
  async turnStarted(agentId: string, workspaceId: string, turnId: string | null): Promise<void> {
    this.running.add(agentId);
    const changed = await this.store.update(workspaceId, (doc) => {
      const entry = doc.agents.find((e) => e.agentId === agentId);
      if (!entry || (entry.state === "working" && entry.resumedIn === undefined)) return { save: false, result: false };
      entry.resumedIn = turnId;
      if (entry.state === "done") entry.resumedAt = this.now();
      else {
        entry.state = "working";
        entry.updatedAt = this.now();
      }
      return { save: true, result: true };
    });
    if (changed) void this.publish(workspaceId, [agentId]);
  }

  /** The chat's turn ended while its status still said it was working: it stopped, or, done before
   * that turn, is done as it was. The end of an older turn that arrives after the next one started
   * leaves a resumed status alone. */
  async turnEnded(agentId: string, workspaceId: string, turnId: string | null = null): Promise<void> {
    const changed = await this.store.update(workspaceId, (doc) => {
      const entry = doc.agents.find((e) => e.agentId === agentId);
      if (!entry || (entry.state !== "working" && !isDoneResumed(entry))) return { save: false, result: false };
      if (entry.resumedIn && turnId && entry.resumedIn !== turnId) return { save: false, result: false };
      if (entry.state === "working") {
        entry.state = "stopped";
        entry.updatedAt = this.now();
      }
      delete entry.resumedIn;
      delete entry.resumedAt;
      return { save: true, result: true };
    });
    if (changed) void this.publish(workspaceId, [agentId]);
  }

  /** An archived chat's status goes. */
  async forget(agentId: string, workspaceId: string): Promise<void> {
    const changed = await this.store.update(workspaceId, (doc) => {
      const before = doc.agents.length;
      doc.agents = doc.agents.filter((e) => e.agentId !== agentId);
      return { save: doc.agents.length !== before, result: doc.agents.length !== before };
    });
    if (changed) void this.publish(workspaceId, []);
  }

  /** Writes (or clears) the metadata sidebars read. Older hosts without metadata are skipped. */
  private async publish(workspaceId: string, agentIds: readonly string[], stored = this.entries.get(workspaceId) ?? []): Promise<void> {
    const api = this.api();
    if (!api) return;
    const list = stored.map(shown);
    const top = latest(list);
    try {
      await api.workspaces.ref(workspaceId).setMetadata({ [STATUS_METADATA_KEY]: top ? toMetadata(top) : null });
      for (const agentId of agentIds) {
        const entry = list.find((e) => e.agentId === agentId);
        await api.agents.ref(agentId).setMetadata({ [STATUS_METADATA_KEY]: entry ? toMetadata(entry) : null });
      }
    } catch (error) {
      console.error("plaza status: writing metadata failed", error);
    }
  }

  /** Module off: the metadata goes too, so no sidebar shows a status nobody updates. Data stays. */
  async clearMetadata(): Promise<void> {
    for (const [workspaceId, list] of this.entries) await this.publish(workspaceId, list.map((e) => e.agentId), []);
  }

  close() {
    return this.store.close();
  }
}

const step = (entry: StatusEntry) => ({ text: entry.text, at: entry.updatedAt });
