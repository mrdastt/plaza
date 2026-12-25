// Pins per chat: one JSON document each, written atomically, one queue per chat.
// Parts are older MIT code, see LICENSE. No turn summaries and no
// refresh agent; pins may point at a file as well as a link.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { PinSnapshot } from "../../shared/rpc";
import {
  applyPinsSchema,
  isUnread,
  NOTIFY_IDS_KEPT,
  type Pin,
  type PinBatchInput,
  type PinInput,
  type PinSection,
  pinSchema,
  pinTarget,
  sectionSchema,
  chatIdSchema,
} from "../../shared/pins";
import { readStored } from "../doc-store";
import { readRepoConfig, reconcileRepo } from "./repo-config";

export const removalSchema = z.object({ id: z.string(), pin: pinSchema, index: z.number().int().nonnegative(), used: z.boolean() });
type Removal = z.infer<typeof removalSchema>;

export const documentSchema = z.object({
  version: z.literal(2),
  agentId: chatIdSchema,
  pins: z.array(pinSchema),
  sections: z.array(sectionSchema),
  removals: z.array(removalSchema).max(100),
  repo: z.object({ digest: z.string().nullable(), error: z.string().nullable() }),
});
export type PinDocument = z.infer<typeof documentSchema>;

export const emptyDocument = (agentId: string): PinDocument => ({
  version: 2,
  agentId,
  pins: [],
  sections: [],
  removals: [],
  repo: { digest: null, error: null },
});

export type PinItems = Pick<PinDocument, "pins" | "sections" | "removals">;

/** `preview`, or `preview-2` when that is taken. */
function freeKey(key: string, pins: readonly Pin[]): string {
  let free = key;
  for (let n = 2; pins.some((p) => p.key === free); n++) free = `${key.slice(0, 60)}-${n}`;
  return free;
}

type UpsertResult = { status: "created" | "updated" | "unchanged"; pin: Pin; notified: boolean };
type RemoveResult = { status: "removed"; pin: Pin } | { status: "absent"; key: string };

/** A chat's pins in numbers; `error`: the project's pins file has a mistake. */
type PinCounts = { count: number; unread: number; error?: boolean };

export interface StoreOptions {
  directory: string;
  now?: () => string;
  /** The folder of the chat's workspace, for `.paseo/pins.json`. */
  workspaceRoot?: (agentId: string) => Promise<string | null>;
  /** Whether repository pins are shown (the Pins setting). */
  repoPins?: () => boolean;
  /** Called after every saved change, with the chat's new counts. */
  onChange?: (agentId: string, counts: PinCounts) => void;
}

export class PinStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly now: () => string;

  constructor(private readonly options: StoreOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  filePath(agentId: string): string {
    chatIdSchema.parse(agentId);
    const name = createHash("sha256").update(agentId).digest("hex");
    return path.join(this.options.directory, `${name}.json`);
  }

  private showRepo(): boolean {
    return this.options.repoPins?.() ?? true;
  }

  /** What the user and agents see: repository pins hidden when that setting is off. */
  view(document: PinDocument): Omit<PinSnapshot, "on"> {
    const repo = this.showRepo();
    const pins = repo ? document.pins : document.pins.filter((p) => p.source !== "repo");
    const used = new Set(pins.map((p) => p.section));
    const sections = repo ? document.sections : document.sections.filter((s) => s.source !== "repo" || used.has(s.key));
    return { pins, sections, unreadCount: pins.filter(isUnread).length, repoError: repo ? document.repo.error : null };
  }

  counts(document: PinDocument): PinCounts {
    const view = this.view(document);
    return { count: view.pins.length, unread: view.unreadCount, ...(view.repoError ? { error: true } : {}) };
  }

  snapshot(agentId: string) {
    return this.access(agentId, async (document) => this.view(document));
  }

  /** Counts for every chat with a stored document, for the panel on first paint. */
  async allCounts(): Promise<Record<string, PinCounts>> {
    let files: string[];
    try {
      files = await readdir(this.options.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    const out: Record<string, PinCounts> = {};
    for (const file of files.filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
      try {
        const document = documentSchema.parse(JSON.parse(await readFile(path.join(this.options.directory, file), "utf8")));
        out[document.agentId] = this.counts(document);
      } catch (error) {
        console.error("plaza pins: skipped an unreadable file", file, error);
      }
    }
    return out;
  }

  async document(agentId: string, change = false): Promise<PinDocument> {
    let stored: unknown;
    try {
      stored = await readStored(this.filePath(agentId), change);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDocument(agentId);
      throw new Error("Could not read this chat's pins.", { cause: error });
    }
    if (stored === undefined) return emptyDocument(agentId);
    const document = documentSchema.parse(stored);
    if (document.agentId !== agentId) throw new Error("Stored pins belong to another chat.");
    return document;
  }

  /** Takes over pins of another chat, or ones stored before pins had a chat. Doing it again adds nothing;
   * a key that is taken gets a number. Project pins come from their file instead. */
  absorb(agentId: string, from: PinItems): Promise<void> {
    return this.mutate(agentId, async () => {
      const document = await this.document(agentId, true);
      document.sections.push(...from.sections.filter((s) => s.source === "agent" && !document.sections.some((o) => o.key === s.key)));
      const known = new Set(document.sections.map((s) => s.key));
      for (const pin of from.pins) {
        if (pin.source !== "agent" || document.pins.some((p) => p.instanceId === pin.instanceId)) continue;
        document.pins.push({ ...pin, key: freeKey(pin.key, document.pins), section: pin.section && known.has(pin.section) ? pin.section : null });
      }
      document.removals = [...from.removals.filter((r) => !document.removals.some((o) => o.id === r.id)), ...document.removals].slice(-100);
      await this.save(document);
    });
  }

  /** Gives all of a chat's own pins to another chat. */
  async handOver(from: string, to: string): Promise<void> {
    const old = await this.document(from);
    if (!old.pins.length && !old.sections.length && !old.removals.length) return;
    await this.absorb(to, old);
    await this.mutate(from, () => this.save(emptyDocument(from)));
  }

  private access<T>(agentId: string, operation: (document: PinDocument) => Promise<T>) {
    chatIdSchema.parse(agentId);
    const root = this.options.workspaceRoot?.(agentId).catch(() => null);
    return this.mutate(agentId, async () => {
      const document = await this.document(agentId, true);
      if (this.options.workspaceRoot && this.showRepo()) {
        const folder = await root;
        // Without a folder (Paseo couldn't say, or the chat has none) the project's pins stay as they were.
        if (folder && reconcileRepo(document, await readRepoConfig(folder), this.now())) await this.save(document);
      }
      return operation(document);
    });
  }

  upsert(agentId: string, input: PinInput) {
    return this.apply(agentId, { upsert: [input] }).then((result) => ({ ...result.upsert[0], ...this.withoutResults(result) }));
  }

  remove(agentId: string, key: string) {
    return this.apply(agentId, { remove: [key] }).then((result) => ({ ...result.remove[0], ...this.withoutResults(result) }));
  }

  private withoutResults<T extends { upsert: unknown; remove: unknown; notify: unknown; sectionResults: unknown }>(result: T) {
    const { upsert: _u, remove: _r, notify: _n, sectionResults: _s, ...rest } = result;
    return rest;
  }

  async apply(agentId: string, input: PinBatchInput) {
    const value = applyPinsSchema.parse(input);
    return this.access(agentId, async (document) => {
      const { changed, result } = this.applyDocument(document, value);
      if (changed) await this.save(document);
      return result;
    });
  }

  private applyDocument(document: PinDocument, value: PinBatchInput) {
    if (document.repo.error && this.showRepo())
      throw new Error(`${document.repo.error} Pin changes wait until the file is fixed.`);
    for (const key of [...(value.upsert ?? []).map((p) => p.key), ...(value.remove ?? [])]) {
      if (document.pins.some((pin) => pin.key === key && pin.source === "repo"))
        throw new Error(`Pin ${key} comes from .paseo/pins.json. Edit that file, or use notify. Nothing was changed.`);
    }
    for (const key of [...(value.sections?.upsert ?? []).map((s) => s.key), ...(value.sections?.remove ?? [])]) {
      if (document.sections.some((section) => section.key === key && section.source === "repo"))
        throw new Error(`Section ${key} comes from .paseo/pins.json. Nothing was changed.`);
    }
    const previous = document.pins;
    const remove: RemoveResult[] = (value.remove ?? []).map((key) => {
      const pin = previous.find((entry) => entry.key === key);
      if (pin?.kept) throw new Error(`Pin ${key} is kept by the user and cannot be removed. Nothing was changed.`);
      return pin ? { status: "removed", pin } : { status: "absent", key };
    });
    const sections = structuredClone(document.sections);
    const sectionResults = applySections(sections, value);
    const sectionKeys = new Set(sections.map((s) => s.key));
    const removed = new Set(value.remove);
    let ungrouped = false;
    const pins = previous
      .filter((pin) => !removed.has(pin.key))
      .map((pin) => {
        if (pin.section === null || sectionKeys.has(pin.section)) return pin;
        ungrouped = true;
        return { ...pin, section: null, updatedAt: this.now() };
      });
    const upsert: UpsertResult[] = [];
    for (const entry of value.upsert ?? []) {
      const index = pins.findIndex((pin) => pin.key === entry.key);
      const old = pins[index];
      const section = entry.section === undefined ? (old?.section ?? null) : entry.section;
      if (section !== null && !sectionKeys.has(section)) throw new Error(`Unknown section: ${section}. Create it with pins_apply.`);
      const url = entry.url ?? null;
      const filePath = entry.path ?? null;
      const type = entry.type ?? old?.type ?? (filePath ? "artifact" : "link");
      const notified = Boolean(old && entry.notify && !old.consumedNotificationIds.includes(entry.notify.id));
      if (!notified && old && old.title === entry.title && old.url === url && old.path === filePath && old.type === type && old.section === section) {
        upsert.push({ status: "unchanged", pin: old, notified: false });
        continue;
      }
      const at = this.now();
      const pin: Pin = {
        key: entry.key,
        instanceId: old?.instanceId ?? randomUUID(),
        kept: old?.kept ?? false,
        source: "agent",
        title: entry.title,
        url,
        path: filePath,
        type,
        section,
        createdAt: old?.createdAt ?? at,
        updatedAt: at,
        attention:
          notified && entry.notify ? { token: randomUUID(), notifiedAt: at, reason: entry.notify.reason } : (old?.attention ?? null),
        readAttentionToken: old?.readAttentionToken ?? null,
        // A notify on a new pin is used up without flagging it, so a retried create stays quiet.
        consumedNotificationIds: [...(old?.consumedNotificationIds ?? []), ...((!old || notified) && entry.notify ? [entry.notify.id] : [])].slice(-NOTIFY_IDS_KEPT),
      };
      if (index < 0) pins.push(pin);
      else pins[index] = pin;
      upsert.push({ status: old ? "updated" : "created", pin, notified });
    }
    const notify: UpsertResult[] = [];
    for (const entry of value.notify ?? []) {
      const index = pins.findIndex((pin) => pin.key === entry.key && pin.instanceId === entry.instanceId);
      const old = pins[index];
      if (!old) throw new Error(`Pin ${entry.key} was removed or replaced. Call pins_list again.`);
      if (old.consumedNotificationIds.includes(entry.id)) {
        notify.push({ status: "unchanged", pin: old, notified: false });
        continue;
      }
      if (pinTarget(old) !== entry.expectedUrl) throw new Error(`Pin ${entry.key} points somewhere else now. Call pins_list again.`);
      const at = this.now();
      const pin = {
        ...old,
        updatedAt: at,
        attention: { token: randomUUID(), notifiedAt: at, reason: entry.reason },
        consumedNotificationIds: [...old.consumedNotificationIds, entry.id].slice(-NOTIFY_IDS_KEPT),
      };
      pins[index] = pin;
      notify.push({ status: "updated", pin, notified: true });
    }
    const changed =
      ungrouped ||
      notify.some((r) => r.notified) ||
      sectionResults.upsert.some((r) => r.status !== "unchanged") ||
      sectionResults.remove.some((r) => r.status === "removed") ||
      upsert.some((r) => r.status !== "unchanged") ||
      remove.some((r) => r.status === "removed");
    document.pins = pins;
    document.sections = sections;
    return { changed, result: { upsert, remove, notify, sectionResults, ...this.view(document) } };
  }

  setKept(agentId: string, key: string, instanceId: string, kept: boolean) {
    return this.access(agentId, async (document) => {
      const pin = document.pins.find((p) => p.key === key && p.instanceId === instanceId);
      if (!pin) throw new Error("This pin was removed or replaced. Close the list and open it again.");
      if (pin.source === "repo") throw new Error("Pins from .paseo/pins.json stay until the file changes.");
      if (pin.kept !== kept) {
        pin.kept = kept;
        await this.save(document);
      }
      return this.view(document);
    });
  }

  /** The user removes a pin; the removal can be undone until the key is used again. */
  removeByUser(agentId: string, key: string, instanceId: string, requestId: string) {
    return this.access(agentId, async (document) => {
      const done = document.removals.find((r) => r.id === requestId);
      if (done) return { ...this.view(document), removal: done.used ? null : { id: done.id, title: done.pin.title } };
      const index = document.pins.findIndex((p) => p.key === key && p.instanceId === instanceId);
      if (index < 0) throw new Error("This pin was removed or replaced. Close the list and open it again.");
      const pin = document.pins[index];
      if (pin.source === "repo") throw new Error("Pins from .paseo/pins.json are removed by editing that file.");
      const receipt: Removal = { id: requestId, pin: structuredClone(pin), index, used: false };
      document.pins.splice(index, 1);
      document.removals = [...document.removals.slice(-99), receipt];
      await this.save(document);
      return { ...this.view(document), removal: { id: receipt.id, title: pin.title } };
    });
  }

  undoRemove(agentId: string, removalId: string) {
    return this.access(agentId, async (document) => {
      const receipt = document.removals.find((r) => r.id === removalId);
      if (!receipt || receipt.used) throw new Error("This pin can't be brought back any more.");
      if (document.pins.some((p) => p.key === receipt.pin.key))
        throw new Error("A newer pin took this one's place, so it was not brought back.");
      const pin = { ...receipt.pin, instanceId: randomUUID() };
      if (pin.section && !document.sections.some((s) => s.key === pin.section)) pin.section = null;
      document.pins.splice(Math.min(receipt.index, document.pins.length), 0, pin);
      receipt.used = true;
      await this.save(document);
      return this.view(document);
    });
  }

  markRead(agentId: string, entries: readonly { key: string; token: string }[]) {
    return this.access(agentId, async (document) => {
      let changed = false;
      for (const { key, token } of entries) {
        const pin = document.pins.find((p) => p.key === key);
        if (pin?.attention?.token === token && pin.readAttentionToken !== token) {
          pin.readAttentionToken = token;
          changed = true;
        }
      }
      if (changed) await this.save(document);
      return this.view(document);
    });
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.queues.values()]);
  }

  private mutate<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(agentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.queues.set(agentId, next);
    const finish = () => {
      if (this.queues.get(agentId) === next) this.queues.delete(agentId);
    };
    void next.then(finish, finish);
    return next;
  }

  private async save(document: PinDocument): Promise<void> {
    // A removal receipt whose key is in use again can no longer be undone.
    for (const receipt of document.removals) if (!receipt.used && document.pins.some((p) => p.key === receipt.pin.key)) receipt.used = true;
    const file = this.filePath(document.agentId);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(temporary, `${JSON.stringify(documentSchema.parse(document), null, 2)}\n`, { flag: "wx", mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      throw new Error("Could not save the pins. The previous list was kept.", { cause: error });
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    this.options.onChange?.(document.agentId, this.counts(document));
  }
}

function applySections(sections: PinSection[], input: PinBatchInput) {
  const upsert: { status: "created" | "updated" | "unchanged"; key: string }[] = [];
  const remove: { status: "removed" | "absent"; key: string }[] = [];
  for (const section of input.sections?.upsert ?? []) {
    const index = sections.findIndex((s) => s.key === section.key);
    const old = sections[index];
    if (index < 0) sections.push({ ...section, source: "agent" });
    else sections[index] = { ...section, source: "agent" };
    upsert.push({ status: !old ? "created" : old.title === section.title ? "unchanged" : "updated", key: section.key });
  }
  for (const key of input.sections?.remove ?? []) {
    const index = sections.findIndex((s) => s.key === key);
    remove.push({ status: index < 0 ? "absent" : "removed", key });
    if (index >= 0) sections.splice(index, 1);
  }
  return { upsert, remove };
}
