// Status per chat, kept per workspace. Every change also goes to workspace metadata
// `plaza.status` (the newest chat's status) and to the chat's own metadata, so sidebars and
// the composer line read it without Plaza's RPC.
import type { PaseoApi } from "@getpaseo/client";
import { isDeepStrictEqual } from "node:util";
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
  type StatusMetadata,
  toMetadata,
} from "../../shared/status";

const docSchema = z.object({ workspaceId: z.string(), agents: z.array(statusEntrySchema) });
type StatusDoc = z.infer<typeof docSchema>;

/** How often every chat with a status is looked up: a deleted chat sends no hook. */
const SETTLE_MS = 60 * 60 * 1000;
/** How often a chat that waits for its own work is looked up, while there is one. */
const WAIT_MS = 15 * 1000;

export interface StatusAgent {
  id: string;
  workspaceId: string;
  title: string | null;
}

export class StatusService {
  private readonly store: DocStore<"workspaceId", StatusDoc>;
  private entries = new Map<string, StatusEntry[]>();
  /** Chats whose turn started since Plaza did and hasn't ended, with that turn's id. */
  readonly running = new Map<string, string | null>();
  /** Waiting chats whose work was over at the last look. */
  private readonly over = new Set<string>();
  /** Chats Paseo couldn't speak for when their turn ended. */
  private readonly unsure = new Set<string>();
  private waitTimer: ReturnType<typeof setInterval> | undefined;
  /** Between `start` and its cleanup. */
  private started = false;
  /** One metadata write at a time per workspace. */
  private readonly writes = new Map<string, Promise<void>>();
  /** What metadata shows. "ending": Plaza stops and comes back, so chats keep the line of a job that is over. */
  private showing: "all" | "ending" | "none" = "all";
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
      this.watch();
      this.onChange();
    });
  }

  all(): Record<string, StatusEntry[]> {
    return Object.fromEntries([...this.entries].filter(([, list]) => list.length > 0).map(([id, list]) => [id, list.map(shown)]));
  }

  /** Loads what is stored, corrects it, and puts it back into metadata. */
  async load(): Promise<void> {
    const docs = await this.store.all();
    // A workspace saved meanwhile is newer than what was read here.
    for (const doc of docs) if (!this.entries.has(doc.workspaceId)) this.entries.set(doc.workspaceId, doc.agents);
    this.onChange();
    if (!this.api()) return;
    await this.settle(true);
    this.watch();
    await Promise.all([...this.entries].map(([workspaceId, list]) => this.publish(workspaceId, list.map((e) => e.agentId))));
  }

  /** Corrects what changed while Plaza wasn't there to hear it (a crash, a restart, the part switched off) or
   * never heard of: the status of a chat that is archived or gone goes, and one that no longer runs isn't
   * working. */
  async settle(starting = false): Promise<void> {
    for (const [workspaceId, list] of [...this.entries]) for (const { agentId } of list) await this.check(agentId, workspaceId, starting);
  }

  /** Looks again at the chats that wait for their own work, or may. */
  async recheck(): Promise<void> {
    for (const [workspaceId, list] of [...this.entries]) for (const entry of list) if (this.waits(entry)) await this.check(entry.agentId, workspaceId);
    this.watch();
  }

  private waits(entry: StatusEntry) {
    return entry.waitingOn !== undefined || (this.unsure.has(entry.agentId) && !this.running.has(entry.agentId));
  }

  /** Runs the timer for `recheck` only while a chat waits. */
  private watch() {
    const waits = this.started && [...this.entries.values()].flat().some((e) => this.waits(e));
    if (!waits) {
      clearInterval(this.waitTimer);
      this.waitTimer = undefined;
    } else this.waitTimer ??= setInterval(() => void this.recheck().catch(failed), WAIT_MS);
  }

  private async check(agentId: string, workspaceId: string, starting = false): Promise<void> {
    const chat = await this.lookUp(agentId);
    if (chat === undefined) return;
    this.unsure.delete(agentId);
    if (chat === null || chat.archivedAt) return this.forget(agentId, workspaceId);
    if (chat.status === "running" || chat.status === "initializing") return void this.over.delete(agentId);
    const left = workLeft(chat);
    // Work that ends mostly starts a turn: the chat stopped only when the next look finds none either.
    if (!left && !starting && !this.over.has(agentId) && this.entries.get(workspaceId)?.some((e) => e.agentId === agentId && e.waitingOn)) return void this.over.add(agentId);
    this.over.delete(agentId);
    await this.end(agentId, workspaceId, null, left);
  }

  /** The chat as Paseo has it now: null when it doesn't exist, undefined when Paseo couldn't say. */
  private async lookUp(agentId: string) {
    const api = this.api();
    if (!api) return undefined;
    try {
      return (await api.agents.ref(agentId).refresh())?.agent ?? null;
    } catch {
      return undefined;
    }
  }

  /** Shows the statuses, now and until the returned cleanup runs. `ending`: the plugin stops, the part stays on. */
  start(): (ending: boolean) => Promise<void> {
    this.showing = "all";
    this.started = true;
    void this.load().catch(failed);
    const timer = setInterval(() => void this.settle().catch(failed), SETTLE_MS);
    return (ending) => {
      clearInterval(timer);
      this.started = false;
      this.watch();
      return this.clearMetadata(ending);
    };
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
    this.running.set(agentId, turnId);
    this.over.delete(agentId);
    const changed = await this.store.update(workspaceId, (doc) => {
      const entry = doc.agents.find((e) => e.agentId === agentId);
      if (!entry) return { save: false, result: false };
      if (entry.state === "working" && entry.resumedIn === undefined) {
        // Its job goes on: the work it waited for is over, or the user wrote.
        const waited = entry.waitingOn !== undefined;
        delete entry.waitingOn;
        return { save: waited, result: waited };
      }
      delete entry.waitingOn;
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
   * leaves the status alone. While work it started still runs, the chat waits: it hasn't stopped. */
  async turnEnded(agentId: string, workspaceId: string, turnId: string | null = null): Promise<void> {
    const current = this.running.get(agentId);
    if (current && turnId && current !== turnId) return;
    this.running.delete(agentId);
    const working = this.entries.get(workspaceId)?.some((e) => e.agentId === agentId && e.state === "working");
    const chat = working ? await this.lookUp(agentId) : null;
    if (chat !== undefined) return this.end(agentId, workspaceId, turnId, workLeft(chat));
    this.unsure.add(agentId);
    this.watch();
  }

  private async end(agentId: string, workspaceId: string, turnId: string | null, waitingOn: number): Promise<void> {
    const changed = await this.store.update(workspaceId, (doc) => {
      const entry = doc.agents.find((e) => e.agentId === agentId);
      // Asked here, not before: a turn may have started while Paseo was asked, and not show as running yet.
      if (!entry || this.running.has(agentId) || (entry.state !== "working" && !isDoneResumed(entry))) return { save: false, result: false };
      if (entry.resumedIn && turnId && entry.resumedIn !== turnId) return { save: false, result: false };
      if (entry.state === "working" && waitingOn) {
        const same = entry.waitingOn === waitingOn;
        entry.waitingOn = waitingOn;
        return { save: !same, result: !same };
      }
      delete entry.waitingOn;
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

  /** An archived chat's status goes, also from the chat itself: restored, it would show as working for good. */
  async forget(agentId: string, workspaceId: string): Promise<void> {
    const changed = await this.store.update(workspaceId, (doc) => {
      const before = doc.agents.length;
      doc.agents = doc.agents.filter((e) => e.agentId !== agentId);
      return { save: doc.agents.length !== before, result: doc.agents.length !== before };
    });
    if (changed) void this.publish(workspaceId, [agentId]);
  }

  /** Writes the metadata sidebars read, for the workspace and these chats, as the status is when their turn
   * comes. Only what differs: every write counts as a change of the chat and moves it up in Paseo's lists. */
  private publish(workspaceId: string, agentIds: readonly string[]): Promise<void> {
    const next = (this.writes.get(workspaceId) ?? Promise.resolve()).then(async () => {
      const api = this.api();
      if (!api) return;
      const list = () => (this.entries.get(workspaceId) ?? []).map(shown);
      const workspace = api.workspaces.ref(workspaceId);
      await this.write(workspaceId, async () => (await workspace.refresh())?.metadata, () => (this.showing === "all" ? latest(list()) : null), workspace);
      for (const agentId of agentIds) {
        const agent = api.agents.ref(agentId);
        const wanted = () => {
          const entry = list().find((e) => e.agentId === agentId) ?? null;
          return this.showing === "none" || (this.showing === "ending" && entry?.state === "working") ? null : entry;
        };
        await this.write(agentId, async () => (await agent.refresh())?.agent.metadata, wanted, agent);
      }
    });
    this.writes.set(workspaceId, next);
    void next.then(() => this.writes.get(workspaceId) === next && this.writes.delete(workspaceId));
    return next;
  }

  /** One failure (a chat that is gone) doesn't keep the others from theirs. */
  private async write(
    id: string,
    read: () => Promise<Readonly<Record<string, unknown>> | null | undefined>,
    wanted: () => StatusEntry | null,
    target: { setMetadata(patch: Record<string, StatusMetadata | null>): Promise<void> },
  ): Promise<void> {
    try {
      const now = (await read())?.[STATUS_METADATA_KEY] ?? null;
      const entry = wanted();
      const next = entry && toMetadata(entry);
      if (!isDeepStrictEqual(now, next)) await target.setMetadata({ [STATUS_METADATA_KEY]: next });
    } catch (error) {
      console.error("plaza status: writing metadata failed", id, error);
    }
  }

  /** No sidebar shows a status nobody updates. Switched off, all of it goes; when only the plugin stops
   * (`ending`) a chat keeps the line of a job that is over, so a reload doesn't touch it. Data stays. */
  async clearMetadata(ending: boolean): Promise<void> {
    this.showing = ending ? "ending" : "none";
    for (const [workspaceId, list] of this.entries)
      await this.publish(workspaceId, list.filter((e) => !ending || shown(e).state === "working").map((e) => e.agentId));
  }

  async close() {
    await this.store.close();
    await Promise.all(this.writes.values());
  }
}

const failed = (error: unknown) => console.error("plaza status: checking the chats failed", error);

type Chat = NonNullable<Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>>["agent"];

/** How many things a chat started that still run: commands in the background and chats it waits for. */
const workLeft = (chat: Chat | null | undefined) => chat?.waitingOn ?? chat?.backgroundWork?.runningCount ?? chat?.backgroundWork?.count ?? 0;

const step = (entry: StatusEntry) => ({ text: entry.text, at: entry.updatedAt });
