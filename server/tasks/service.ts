// Tasks per chat: the chat keeps the list, the user adds ideas. Ids are short ("t4") so a
// chat can name a task in tasks_update.
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import type { TaskProgress } from "../../shared/status";
import { isOpen, type Task, type TaskEdit, type TaskState, taskSchema, tellMessage } from "../../shared/tasks";
import { DocStore } from "../doc-store";

/** A task the user removed, kept so Undo can put it back in its place. */
export const removalSchema = z.object({ id: z.string(), task: taskSchema, index: z.number().int().nonnegative(), used: z.boolean() });
const docSchema = z.object({
  agentId: z.string(),
  next: z.number().int().positive(),
  tasks: z.array(taskSchema),
  removals: z.array(removalSchema).default([]),
});
type TaskDoc = z.infer<typeof docSchema>;
export type TaskItems = Pick<TaskDoc, "next" | "tasks" | "removals">;

/** A chat's tasks_update that met a user edit it hadn't seen: nothing changed, and why. */
export class OwnerEditedError extends Error {
  constructor(readonly task: Task) {
    super("The user changed this task");
  }
}

/** Removed or never there: a chat's tool result says which. */
const missing = (doc: TaskDoc, id: string) => {
  const n = Number(id.replace(/^t/, ""));
  return Number.isInteger(n) && n > 0 && n < doc.next
    ? new Error(`The user removed task ${id} from the list. Don't add it back unless they ask.`)
    : new Error(`No task ${id} in this chat. tasks_list shows the ids.`);
};

export class TaskService {
  private readonly store: DocStore<"agentId", TaskDoc>;
  private counts: Record<string, { open: number; all: number; rev: number }> = {};
  /** Ideas on their way to the chat: a second device's press waits for the first. */
  private readonly telling = new Map<string, Promise<Task>>();
  private progress: Record<string, TaskProgress> = {};
  private readonly now: () => string;

  constructor(directory: string, private readonly onChange: () => void, now?: () => string) {
    this.now = now ?? (() => new Date().toISOString());
    this.store = new DocStore("agentId", directory, docSchema, (agentId) => ({ agentId, next: 1, tasks: [], removals: [] }), (doc) => {
      this.count(doc);
      this.onChange();
    });
  }

  private count(doc: TaskDoc) {
    this.counts = { ...this.counts, [doc.agentId]: { open: doc.tasks.filter(isOpen).length, all: doc.tasks.length, rev: (this.counts[doc.agentId]?.rev ?? 0) + 1 } };
    const work = doc.tasks.filter((t) => t.state !== "idea" && t.state !== "dropped");
    const { [doc.agentId]: _old, ...others } = this.progress;
    this.progress = work.length ? { ...others, [doc.agentId]: { done: work.filter((t) => t.state === "done").length, total: work.length } } : others;
  }

  allCounts() {
    return this.counts;
  }

  /** Each chat's tasks, done of total, by agent id: the bar on its status. */
  allProgress(): Record<string, TaskProgress> {
    return this.progress;
  }

  async load(): Promise<void> {
    // A chat that saved something meanwhile is newer than what was read here.
    for (const doc of await this.store.all()) if (!this.counts[doc.agentId]) this.count(doc);
    this.onChange();
  }

  async list(agentId: string): Promise<Task[]> {
    return (await this.store.read(agentId)).tasks;
  }

  add(agentId: string, text: string, state: TaskState, by: Task["by"]): Promise<Task> {
    return this.store.update(agentId, (doc) => {
      const at = this.now();
      const task: Task = { id: `t${doc.next}`, text, state, by, createdAt: at, updatedAt: at, told: null, edited: null };
      doc.next += 1;
      doc.tasks.push(task);
      return { save: true, result: task };
    });
  }

  /** A chat moves or rewords a task. A user edit it hasn't seen wins: nothing changes, the chat
   * is told (OwnerEditedError) and has seen it, so its next call goes through. */
  async update(agentId: string, id: string, change: TaskEdit): Promise<Task> {
    const { task, refused } = await this.store.update(agentId, (doc) => {
      const task = doc.tasks.find((t) => t.id === id);
      if (!task) throw missing(doc, id);
      const changed = (change.state !== undefined && change.state !== task.state) || (change.text !== undefined && change.text !== task.text);
      if (changed && task.edited && !task.edited.seen) {
        task.edited.seen = true;
        return { save: true, result: { task, refused: true } };
      }
      if (change.state) task.state = change.state;
      if (change.text) task.text = change.text;
      if (changed) {
        task.updatedAt = this.now();
        task.edited = null;
      }
      return { save: changed, result: { task, refused: false } };
    });
    if (refused) throw new OwnerEditedError(task);
    return task;
  }

  /** The user renames a task or moves it (an idea to do, done, not done, dropped). A chat's task
   * keeps the mark until a chat has seen the change. */
  edit(agentId: string, id: string, change: TaskEdit): Promise<Task> {
    return this.store.update(agentId, (doc) => {
      const task = doc.tasks.find((t) => t.id === id);
      if (!task) throw new Error("That task is gone.");
      const changed = (change.state !== undefined && change.state !== task.state) || (change.text !== undefined && change.text !== task.text);
      if (!changed) return { save: false, result: task };
      // The user's own idea isn't a chat's work: there is nothing for a chat to miss.
      const chats = task.by === "agent" || task.state !== "idea" || task.told !== null;
      if (change.state) task.state = change.state;
      if (change.text) task.text = change.text;
      task.updatedAt = this.now();
      if (chats) task.edited = { at: task.updatedAt, seen: false };
      return { save: true, result: task };
    });
  }

  /** The user removes a task; the receipt's id brings it back (undo). */
  remove(agentId: string, id: string): Promise<{ id: string; text: string }> {
    return this.store.update(agentId, (doc) => {
      const index = doc.tasks.findIndex((t) => t.id === id);
      if (index < 0) throw new Error("That task is gone.");
      const [task] = doc.tasks.splice(index, 1);
      const receipt = { id: `${id}-${Date.parse(this.now()) || doc.removals.length}`, task, index, used: false };
      doc.removals = [...doc.removals.slice(-49), receipt];
      return { save: true, result: { id: receipt.id, text: task.text } };
    });
  }

  undo(agentId: string, removalId: string): Promise<Task> {
    return this.store.update(agentId, (doc) => {
      const receipt = doc.removals.find((r) => r.id === removalId);
      if (!receipt || receipt.used) throw new Error("This task can't be brought back any more.");
      receipt.used = true;
      doc.tasks.splice(Math.min(receipt.index, doc.tasks.length), 0, receipt.task);
      return { save: true, result: receipt.task };
    });
  }

  /** A chat read the list: the user's edits in it count as seen. */
  async seen(agentId: string): Promise<Task[]> {
    return this.store.update(agentId, (doc) => {
      const unseen = doc.tasks.filter((t) => t.edited && !t.edited.seen);
      for (const task of unseen) task.edited = { ...task.edited!, seen: true };
      return { save: unseen.length > 0, result: doc.tasks };
    });
  }

  /** Tells the chat about an idea once: the message waits for the chat's current turn to end. */
  tell(api: PaseoApi, agentId: string, id: string): Promise<Task> {
    const key = `${agentId}\n${id}`;
    const run = this.telling.get(key) ?? this.tellNow(api, agentId, id).finally(() => this.telling.delete(key));
    this.telling.set(key, run);
    return run;
  }

  private async tellNow(api: PaseoApi, agentId: string, id: string): Promise<Task> {
    const task = (await this.store.read(agentId)).tasks.find((t) => t.id === id);
    if (!task) throw new Error("That task is gone.");
    if (task.told) return task;
    await api.agents.ref(agentId).send(tellMessage(task), { activeTurnBehavior: "queue" });
    return this.store.update(agentId, (doc) => {
      const target = doc.tasks.find((t) => t.id === id);
      if (!target) throw new Error("That task is gone.");
      target.told = { agentId, at: this.now() };
      return { save: true, result: target };
    });
  }

  /** Takes over tasks of another chat, or ones stored before tasks had a list per chat. Doing it again
   * adds nothing; an id that is taken gets the next free one. */
  absorb(agentId: string, from: TaskItems): Promise<void> {
    return this.store.update(agentId, (doc) => {
      doc.next = Math.max(doc.next, from.next);
      for (const task of from.tasks) {
        const same = doc.tasks.find((t) => t.id === task.id);
        if (same && same.createdAt === task.createdAt && same.text === task.text) continue;
        doc.tasks.push(same ? { ...task, id: `t${doc.next++}` } : task);
      }
      doc.removals = [...from.removals.filter((r) => !doc.removals.some((o) => o.id === r.id)), ...doc.removals].slice(-50);
      return { save: true, result: undefined };
    });
  }

  /** Gives a chat's whole list to another chat. */
  async handOver(from: string, to: string): Promise<void> {
    const old = await this.store.read(from);
    if (!old.tasks.length && !old.removals.length) return;
    await this.absorb(to, old);
    await this.store.update(from, (doc) => {
      doc.tasks = [];
      doc.removals = [];
      return { save: true, result: undefined };
    });
  }

  close() {
    return this.store.close();
  }
}
