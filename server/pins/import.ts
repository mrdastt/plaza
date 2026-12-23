// First run: copy the pins the registry's Pins plugin (`paseo-pins`) stored, once, read only.
// Its files are never written. They are stored per workspace, as Plaza's were before 0.7, so they go to that
// folder and from there to a chat (per-chat.ts). A workspace that already has a file there is left alone.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Pin, type PinSection, pinKeySchema, pinTypeSchema, pinUrlSchema } from "../../shared/pins";

/** Where the Pins plugin keeps its data: `$PASEO_PINS_DATA_DIR`, else `~/.local/share/paseo-pins`. */
export function pinsPluginDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PASEO_PINS_DATA_DIR;
  if (override && path.isAbsolute(override)) return override;
  return path.join(homedir(), ".local", "share", "paseo-pins");
}

// Lenient: every stored version of that plugin has these fields; anything else is ignored.
const theirPin = z.object({
  key: pinKeySchema,
  title: z.string().trim().min(1).max(120),
  url: pinUrlSchema,
  type: pinTypeSchema.catch("link").default("link"),
  section: pinKeySchema.nullable().catch(null).default(null),
  kept: z.boolean().catch(false).default(false),
  source: z.enum(["agent", "repo"]).catch("agent").default("agent"),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
const theirDocument = z.object({
  workspaceId: z.string().min(1).max(256),
  pins: z.array(z.unknown()).default([]),
  sections: z
    .array(z.object({ key: pinKeySchema, title: z.string().min(1).max(80), source: z.enum(["agent", "repo"]).catch("agent").default("agent") }))
    .catch([])
    .default([]),
});

export interface ImportResult {
  workspaces: number;
  pins: number;
}

export async function importOnce(directory: string, sourceDir: string, marker: string, now = () => new Date().toISOString()): Promise<ImportResult | null> {
  try {
    await readFile(marker);
    return null;
  } catch {
    // Not imported yet.
  }
  const result: ImportResult = { workspaces: 0, pins: 0 };
  let files: string[] = [];
  try {
    files = (await readdir(path.join(sourceDir, "workspaces"))).filter((f) => f.endsWith(".json"));
  } catch {
    // The other plugin never stored anything here.
  }
  for (const file of files) {
    try {
      const parsed = theirDocument.parse(JSON.parse(await readFile(path.join(sourceDir, "workspaces", file), "utf8")));
      const target = path.join(directory, `${createHash("sha256").update(parsed.workspaceId).digest("hex")}.json`);
      if (existsSync(target)) continue;
      // Pins from .paseo/pins.json come back by themselves from the file; only the chats' own pins move.
      const sections: PinSection[] = parsed.sections.filter((s) => s.source === "agent").map((s) => ({ key: s.key, title: s.title, source: "agent" }));
      const known = new Set(sections.map((s) => s.key));
      const pins: Pin[] = [];
      for (const raw of parsed.pins) {
        const pin = theirPin.safeParse(raw);
        if (!pin.success || pin.data.source === "repo" || pins.some((p) => p.key === pin.data.key)) continue;
        const at = pin.data.createdAt ?? now();
        pins.push({
          key: pin.data.key,
          instanceId: randomUUID(),
          title: pin.data.title,
          url: pin.data.url,
          path: null,
          type: pin.data.type,
          section: pin.data.section && known.has(pin.data.section) ? pin.data.section : null,
          kept: pin.data.kept,
          source: "agent",
          createdAt: at,
          updatedAt: pin.data.updatedAt ?? at,
          attention: null,
          readAttentionToken: null,
          consumedNotificationIds: [],
        });
      }
      if (!pins.length) continue;
      const used = sections.filter((s) => pins.some((p) => p.section === s.key));
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(target, JSON.stringify({ version: 1, workspaceId: parsed.workspaceId, pins, sections: used, removals: [], repo: { digest: null, error: null } }), { mode: 0o600 });
      result.workspaces++;
      result.pins += pins.length;
    } catch (error) {
      console.error("plaza pins: could not import a file from the Pins plugin", file, error);
    }
  }
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, `${JSON.stringify({ at: now(), from: sourceDir, ...result }, null, 2)}\n`);
  return result;
}
