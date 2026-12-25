// One JSON document per chat (or, for Status, per workspace): read whole, changed under a queue of its own,
// written atomically (temp file, then rename). A missing file is the empty document.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ZodType } from "zod";

type Key = "agentId" | "workspaceId";

/** Reads a stored file. One that isn't JSON (empty, cut off by a crash) holds nothing any version can read: it
 * reads as undefined, so its chat isn't locked out for good. `change`: the caller is about to change it and has
 * the file to itself, so the damaged one is set aside under another name first. JSON that doesn't fit a schema
 * is not damage: a newer version may have written it. */
export async function readStored(file: string, change: boolean): Promise<unknown> {
  const text = await readFile(file, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    if (!change) return undefined;
    const aside = `${file}.broken-${Date.now()}`;
    await rename(file, aside);
    console.error("plaza: a stored file was damaged and starts empty; the damaged one is kept as", path.basename(aside));
    return undefined;
  }
}

export class DocStore<K extends Key, Doc extends Record<K, string>> {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly key: K,
    private readonly directory: string,
    private readonly schema: ZodType<Doc>,
    private readonly empty: (id: string) => Doc,
    private readonly onSave: (doc: Doc) => void = () => {},
  ) {}

  private file(id: string) {
    return path.join(this.directory, `${createHash("sha256").update(id).digest("hex")}.json`);
  }

  async read(id: string, change = false): Promise<Doc> {
    let stored: unknown;
    try {
      stored = await readStored(this.file(id), change);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return this.empty(id);
      throw error;
    }
    if (stored === undefined) return this.empty(id);
    const doc = this.schema.parse(stored);
    return doc[this.key] === id ? doc : this.empty(id);
  }

  /** Every stored document; unreadable files are skipped. */
  async all(): Promise<Doc[]> {
    let files: string[];
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const docs: Doc[] = [];
    for (const name of files.filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
      try {
        docs.push(this.schema.parse(JSON.parse(await readFile(path.join(this.directory, name), "utf8"))));
      } catch (error) {
        console.error("plaza: skipped an unreadable file", name, error);
      }
    }
    return docs;
  }

  /** Runs `change` on the current document; saves when it returns `save: true`. */
  update<T>(id: string, change: (doc: Doc) => { save: boolean; result: T }): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const doc = await this.read(id, true);
        const { save, result } = change(doc);
        if (save) await this.write(this.schema.parse(doc));
        return result;
      });
    this.queues.set(id, next);
    const finish = () => {
      if (this.queues.get(id) === next) this.queues.delete(id);
    };
    void next.then(finish, finish);
    return next;
  }

  private async write(doc: Doc) {
    const file = this.file(doc[this.key]);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(temporary, `${JSON.stringify(doc, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    this.onSave(doc);
  }

  async close() {
    await Promise.allSettled([...this.queues.values()]);
  }
}
