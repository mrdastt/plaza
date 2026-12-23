import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// One document per host. Each module has `on` plus its own few options. `prefault` parses the
// empty object, so a missing module gets its defaults (Zod 4's `default` would skip them).
export const settingsSchema = z.object({
  modules: z
    .object({
      pins: z.object({ on: z.boolean().default(true), repoPins: z.boolean().default(true) }).prefault({}),
      status: z
        .object({
          on: z.boolean().default(true),
          // Where the status shows besides the Plaza panel.
          row: z.boolean().default(true),
          composer: z.boolean().default(false),
          // Above the message box of a chat whose workspace has no sidebar row to show it on.
          composerNoRow: z.boolean().default(true),
          header: z.boolean().default(false),
          footer: z.boolean().default(false),
        })
        .prefault({}),
      // openPanel: a new question opens the Plaza panel on the chat that asked.
      questions: z.object({ on: z.boolean().default(true), openPanel: z.boolean().default(true) }).prefault({}),
      tasks: z.object({ on: z.boolean().default(true) }).prefault({}),
      guide: z.object({ on: z.boolean().default(true) }).prefault({}),
    })
    .prefault({}),
  // Plaza's tab is added once to the right panel of each workspace, beside Files and Changes.
  keepTab: z.boolean().default(true),
});
export type PlazaSettings = z.infer<typeof settingsSchema>;

export const STATUS_PLACES = ["row", "composer", "composerNoRow", "header", "footer"] as const;
export type StatusPlace = (typeof STATUS_PLACES)[number];

export const plazaSettings = defineSettings({
  id: "plaza",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});

export const defaultSettings = (): PlazaSettings => settingsSchema.parse({});
