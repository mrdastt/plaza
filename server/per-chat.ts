// Whose things are whose. Two jobs, both once per item and both safe to run again:
// - Before 0.7 pins, tasks and questions were kept per workspace, in `pins/`, `tasks/` and `questions/`.
//   Each goes to its chat; what has no chat goes to the workspace's main chat. Those files are only
//   read, so they stay as a backup.
// - A chat that continues another one (`plaza.continues`) takes that chat's pins, tasks and open
//   questions once the other is archived.
import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pinSchema, sectionSchema } from "../shared/pins";
import { questionSchema } from "../shared/questions";
import { statusEntrySchema } from "../shared/status";
import { taskSchema } from "../shared/tasks";
import { readStored } from "./doc-store";
import { removalSchema as pinRemovalSchema, type PinStore } from "./pins/store";
import type { QuestionService } from "./questions/service";
import { removalSchema as taskRemovalSchema, type TaskService } from "./tasks/service";

/** A task as it was stored before 0.7: with the chat that added it, null for the user's ideas. */
const oldTask = taskSchema.extend({ agentId: z.string().nullable().default(null) });
const oldDocs = {
  pins: z.object({ workspaceId: z.string(), pins: z.array(pinSchema), sections: z.array(sectionSchema), removals: z.array(pinRemovalSchema) }),
  tasks: z.object({ workspaceId: z.string(), next: z.number(), tasks: z.array(oldTask), removals: z.array(taskRemovalSchema.extend({ task: oldTask })).default([]) }),
  questions: z.object({ workspaceId: z.string(), questions: z.array(questionSchema) }),
};
type Part = keyof typeof oldDocs;
type Old = { [P in Part]?: z.infer<(typeof oldDocs)[P]> };

const recordSchema = z.object({
  /** Old files moved, by "part/file": when, and the workspace's main chat (null: it had no chat left, so
   * what had no chat is only in the old file; or not known, see `renew`). */
  moved: z.record(z.string(), z.object({ at: z.string(), main: z.string().nullable() })).default({}),
  /** Chats waiting for the chat they continue to be archived: new id to old id. */
  waiting: z.record(z.string(), z.string()).default({}),
  /** Chats that took their predecessor's things: new id to old id. */
  taken: z.record(z.string(), z.string()).default({}),
});
type MoveRecord = z.infer<typeof recordSchema>;

type Chat = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];

/** The chat that gets what has no chat: the one with the most Plaza data, else the oldest that no other
 * chat started. An archived one only when no other is left. */
export function mainChat(chats: readonly Pick<Chat, "id" | "createdAt" | "archivedAt" | "labels">[], data: ReadonlyMap<string, number>): string | null {
  const live = chats.filter((c) => !c.archivedAt);
  const rank = (c: (typeof chats)[number]) => [-(data.get(c.id) ?? 0), c.labels["paseo.parent-agent-id"] ? 1 : 0, Date.parse(c.createdAt) || 0];
  return (
    [...(live.length ? live : chats)].sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })[0]?.id ?? null
  );
}

export class PerChat {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly recordFile: string;

  constructor(
    private readonly dataDir: string,
    private readonly parts: { pins: PinStore; tasks: TaskService; questions: QuestionService },
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.recordFile = path.join(dataDir, "per-chat.json");
  }

  /** One job at a time: they share the record. */
  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(job);
    this.queue = next;
    return next;
  }

  private async record(): Promise<MoveRecord> {
    let stored: unknown;
    try {
      stored = await readStored(this.recordFile, false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return recordSchema.parse({});
      throw error;
    }
    return stored === undefined ? this.renew() : recordSchema.parse(stored);
  }

  /** A new record for a damaged one. The old files count as moved: moving them again would bring back what the
   * user removed since. It is written over the damaged one, of which a copy is kept: with no record at all (a
   * crash or a full disk in between) the next start would move them. */
  private async renew(): Promise<MoveRecord> {
    const record = recordSchema.parse({});
    for (const { file } of await this.storedFiles()) record.moved[file] = { at: this.now(), main: null };
    const aside = `${this.recordFile}.broken-${Date.now()}`;
    await copyFile(this.recordFile, aside);
    await this.write(record);
    console.error("plaza: the record of moved items was damaged and is new; the damaged one is kept as", path.basename(aside));
    return record;
  }

  /** The files older versions left, by part. */
  private async storedFiles(): Promise<{ part: Part; file: string }[]> {
    const files = [];
    for (const part of Object.keys(oldDocs) as Part[])
      for (const name of await readdir(path.join(this.dataDir, part)).catch(() => []))
        if (/^[a-f0-9]{64}\.json$/.test(name)) files.push({ part, file: `${part}/${name}` });
    return files;
  }

  private async write(record: MoveRecord) {
    const temporary = `${this.recordFile}.${randomUUID()}.tmp`;
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.recordFile);
  }

  /** Moves what is still stored per workspace. A workspace Paseo can't answer for is tried again at the next start. */
  move(api: PaseoApi): Promise<void> {
    return this.inTurn(async () => {
      const record = await this.record();
      for (const [workspaceId, { old, files }] of await this.oldFiles(record)) {
        try {
          const main = await this.moveWorkspace(api, workspaceId, old);
          for (const file of files) record.moved[file] = { at: this.now(), main };
          await this.write(record);
        } catch (error) {
          console.error("plaza: could not give a workspace's pins and tasks to its chats", workspaceId, error);
        }
      }
    });
  }

  private async oldFiles(record: MoveRecord) {
    const workspaces = new Map<string, { old: Old; files: string[] }>();
    for (const { part, file } of await this.storedFiles()) {
      if (record.moved[file]) continue;
      try {
        const doc = oldDocs[part].parse(JSON.parse(await readFile(path.join(this.dataDir, file), "utf8")));
        const entry = workspaces.get(doc.workspaceId) ?? { old: {}, files: [] };
        Object.assign(entry.old, { [part]: doc });
        entry.files.push(file);
        workspaces.set(doc.workspaceId, entry);
      } catch (error) {
        console.error("plaza: left an unreadable old file where it is", file, error);
      }
    }
    return workspaces;
  }

  private async moveWorkspace(api: PaseoApi, workspaceId: string, old: Old): Promise<string | null> {
    const tasks = old.tasks?.tasks ?? [];
    const removals = old.tasks?.removals ?? [];
    const questions = old.questions?.questions ?? [];
    const data = new Map<string, number>();
    const count = (id: string | null) => id && data.set(id, (data.get(id) ?? 0) + 1);
    for (const item of [...tasks, ...questions, ...(await this.statuses(workspaceId))]) count(item.agentId);
    const main = mainChat(await chatsOf(api, workspaceId), data);
    // By the chat they go to; what has no chat stays in the old file when the workspace has none left.
    const byChat = <T>(items: readonly T[], owner: (item: T) => string | null) => {
      const out = new Map<string, T[]>();
      for (const item of items) {
        const chat = owner(item) ?? main;
        if (chat) out.set(chat, [...(out.get(chat) ?? []), item]);
      }
      return out;
    };
    const plain = ({ agentId: _chat, ...task }: z.infer<typeof oldTask>) => task;
    const ownTasks = byChat(tasks, (t) => t.agentId);
    const ownRemovals = byChat(removals, (r) => r.task.agentId);
    for (const chat of new Set([...ownTasks.keys(), ...ownRemovals.keys()]))
      await this.parts.tasks.absorb(chat, {
        next: old.tasks!.next,
        tasks: (ownTasks.get(chat) ?? []).map(plain),
        removals: (ownRemovals.get(chat) ?? []).map((r) => ({ ...r, task: plain(r.task) })),
      });
    for (const [chat, list] of byChat(questions, (q) => q.agentId)) await this.parts.questions.absorb(chat, list);
    if (old.pins && main && old.pins.pins.length + old.pins.removals.length + old.pins.sections.length > 0) await this.parts.pins.absorb(main, old.pins);
    return main;
  }

  private async statuses(workspaceId: string) {
    const dir = path.join(this.dataDir, "status");
    for (const name of await readdir(dir).catch(() => [])) {
      const doc = z
        .object({ workspaceId: z.literal(workspaceId), agents: z.array(statusEntrySchema) })
        .safeParse(await readFile(path.join(dir, name), "utf8").then(JSON.parse).catch(() => null));
      if (doc.success) return doc.data.agents;
    }
    return [];
  }

  /** A chat that continues `oldId` opened. It takes that chat's things now if that chat is archived or gone,
   * else when it is: a new chat that fails to start must not leave the old one empty. */
  continues(api: PaseoApi, newId: string, oldId: string): Promise<void> {
    return this.inTurn(async () => {
      if (newId === oldId) return;
      const record = await this.record();
      if (record.taken[newId]) return;
      const old = await api.agents.ref(oldId).refresh();
      if (old && !old.agent.archivedAt) {
        if (record.waiting[newId] === oldId) return;
        record.waiting[newId] = oldId;
        return this.write(record);
      }
      await this.take(record, newId, oldId);
    });
  }

  /** `agentId` was archived: the newest chat waiting to continue it takes its things. */
  archived(agentId: string): Promise<void> {
    return this.inTurn(async () => {
      const record = await this.record();
      const heirs = Object.keys(record.waiting).filter((id) => record.waiting[id] === agentId);
      const waited = record.waiting[agentId] !== undefined;
      if (!heirs.length && !waited) return;
      delete record.waiting[agentId];
      if (!heirs.length) return this.write(record);
      for (const id of heirs) delete record.waiting[id];
      await this.take(record, heirs.at(-1)!, agentId);
    });
  }

  private async take(record: MoveRecord, newId: string, oldId: string) {
    const { pins, tasks, questions } = this.parts;
    // Copied before the old chat's lists are emptied, so a crash in between loses nothing.
    for (const part of [pins, tasks] as const) await part.handOver(oldId, newId);
    await questions.handOver(oldId, newId);
    delete record.waiting[newId];
    record.taken[newId] = oldId;
    await this.write(record);
  }

  async close() {
    await this.queue.catch(() => undefined);
  }
}

async function chatsOf(api: PaseoApi, workspaceId: string): Promise<Chat[]> {
  const chats: Chat[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await api.agents.list({ filter: { workspaceId, includeArchived: true, includeBackground: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    chats.push(...page.entries.map((entry) => entry.agent));
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
  } while (cursor);
  return chats;
}
