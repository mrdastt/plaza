// Repository pins from `.paseo/pins.json`. Parts are older MIT code, see LICENSE:
// the same file format (version 1), read safely (no symlinks, size cap, no echo of file content).
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Pin, type PinSection, pinKeySchema, pinPathSchema, pinTypeSchema, pinUrlSchema } from "../../shared/pins";

const configPin = z
  .object({
    key: pinKeySchema,
    title: z.string().trim().min(1).max(120),
    url: pinUrlSchema.refine((url) => !/\$\{|%24%7b/i.test(url), "No variables.").optional(),
    path: pinPathSchema.optional(),
    type: pinTypeSchema.default("link"),
    section: pinKeySchema.nullable().default(null),
  })
  .strict()
  .refine((pin) => (pin.url === undefined) !== (pin.path === undefined), "Give url or path.");

const configSchema = z
  .object({
    version: z.literal(1),
    pins: z.array(configPin).max(100),
    sections: z
      .array(z.object({ key: pinKeySchema, title: z.string().trim().min(1).max(80) }).strict())
      .max(100)
      .default([]),
  })
  .strict()
  .refine((value) => new Set(value.pins.map((p) => p.key)).size === value.pins.length, "Duplicate pin key.")
  .refine((value) => new Set(value.sections.map((s) => s.key)).size === value.sections.length, "Duplicate section key.")
  .refine(
    (value) => value.pins.every((p) => p.section === null || value.sections.some((s) => s.key === p.section)),
    "Unknown section.",
  );
type Config = z.infer<typeof configSchema>;

export type RepoRead =
  | { kind: "ready"; value: Config; digest: string }
  | { kind: "missing" }
  | { kind: "error"; message: string };

export interface RepoState {
  digest: string | null;
  error: string | null;
}

const MAX_BYTES = 256 * 1024;

export async function readRepoConfig(directory: string): Promise<RepoRead> {
  try {
    const root = await realpath(directory);
    const folder = path.join(root, ".paseo");
    const file = path.join(folder, "pins.json");
    let before: Awaited<ReturnType<typeof lstat>>;
    try {
      const parent = await lstat(folder);
      if (parent.isSymbolicLink() || !parent.isDirectory()) throw new Error("not a folder");
      before = await lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
      throw error;
    }
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_BYTES) throw new Error("not a file");
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let text: string;
    try {
      const opened = await handle.stat();
      if (opened.ino !== before.ino || opened.dev !== before.dev) throw new Error("file changed");
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_BYTES) throw new Error("too big");
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      return { kind: "error", message: "The file .paseo/pins.json is not valid JSON." };
    }
    const parsed = configSchema.safeParse(input);
    if (!parsed.success)
      return {
        kind: "error",
        message: "The file .paseo/pins.json has a mistake. Check version 1, unique keys, links or paths, and sections.",
      };
    return {
      kind: "ready",
      value: parsed.data,
      digest: createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex"),
    };
  } catch {
    return { kind: "error", message: "Could not read .paseo/pins.json. Use a plain file under 256 KB." };
  }
}

/** Brings the repository pins and sections of a document in line with the file. True when it changed. */
export function reconcileRepo(
  document: { pins: Pin[]; sections: PinSection[]; repo: RepoState },
  read: RepoRead,
  now: string,
): boolean {
  const before = JSON.stringify(document);
  if (read.kind === "error") {
    document.repo.error = read.message;
    return before !== JSON.stringify(document);
  }
  const value: Config = read.kind === "ready" ? read.value : { version: 1, pins: [], sections: [] };
  const digest = read.kind === "ready" ? read.digest : null;
  if (digest !== document.repo.digest) {
    const keys = new Set(value.pins.map((p) => p.key));
    const sectionKeys = new Set(value.sections.map((s) => s.key));
    // A pin key the file takes over from an agent pin becomes the file's.
    document.pins = document.pins.filter((p) => (p.source === "repo" ? keys.has(p.key) : true));
    document.sections = document.sections.filter((s) => s.source !== "repo" || sectionKeys.has(s.key));
    for (const section of value.sections) {
      const index = document.sections.findIndex((s) => s.key === section.key);
      const next = { ...section, source: "repo" as const };
      if (index < 0) document.sections.push(next);
      else document.sections[index] = next;
    }
    for (const entry of value.pins) {
      const index = document.pins.findIndex((p) => p.key === entry.key);
      const old = document.pins[index];
      const url = entry.url ?? null;
      const filePath = entry.path ?? null;
      const same =
        old && old.title === entry.title && old.url === url && old.path === filePath && old.type === entry.type && old.section === entry.section;
      const pin: Pin = {
        key: entry.key,
        title: entry.title,
        url,
        path: filePath,
        type: entry.type,
        section: entry.section,
        source: "repo",
        instanceId: old?.instanceId ?? randomUUID(),
        kept: false,
        createdAt: old?.createdAt ?? now,
        updatedAt: same ? old.updatedAt : now,
        attention: old?.attention ?? null,
        readAttentionToken: old?.readAttentionToken ?? null,
        consumedNotificationIds: old?.consumedNotificationIds ?? [],
      };
      if (index < 0) document.pins.push(pin);
      else document.pins[index] = pin;
    }
    const remaining = new Set(document.sections.map((s) => s.key));
    document.pins = document.pins.map((pin) =>
      pin.section !== null && !remaining.has(pin.section) ? { ...pin, section: null, updatedAt: now } : pin,
    );
  }
  document.repo = { digest, error: null };
  return before !== JSON.stringify(document);
}
