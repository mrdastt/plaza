// Status: each chat's live one-line status and a short summary when it ends. No step counts: the
// agent guessed them. Older stored entries with `step`/`of` parse fine; zod drops the extra keys.
import { z } from "zod";

export const STATUS_METADATA_KEY = "plaza.status";
export const STATUS_HISTORY = 6;

export const statusStateSchema = z.enum(["working", "done", "stopped"]);
export type StatusState = z.infer<typeof statusStateSchema>;

export const statusStepSchema = z.object({
  text: z.string(),
  at: z.string(),
});
export type StatusStep = z.infer<typeof statusStepSchema>;

export const statusEntrySchema = z.object({
  agentId: z.string(),
  /** The chat's title when it set the status. */
  chat: z.string().nullable(),
  text: z.string(),
  state: statusStateSchema,
  summary: z.string().nullable(),
  updatedAt: z.string(),
  /** Earlier steps, newest first, without the current one. */
  history: z.array(statusStepSchema),
  /** Set while a stopped chat runs a new turn and hasn't set a status in it yet: `text` is from
   * before. The turn's id (null when the host gave none); only that turn's end stops it again. */
  resumedIn: z.string().nullable().optional(),
});
export type StatusEntry = z.infer<typeof statusEntrySchema>;

/** What sidebars read from workspace (and chat) metadata: small, no history. */
export const statusMetadataSchema = z.object({
  text: z.string(),
  state: statusStateSchema,
  updatedAt: z.string(),
});
export type StatusMetadata = z.infer<typeof statusMetadataSchema>;

export const statusInputSchema = z
  .object({
    text: z.string().trim().min(1).max(80).optional().describe("What you are doing now, a few words (under 40 characters): 'Running the tests'. Needed unless done."),
    done: z.boolean().optional().describe("True when the job is finished; give `summary`."),
    summary: z.string().trim().min(1).max(160).optional().describe("With done: the result in a few words, under 60 characters; it shows on the sidebar row."),
  })
  .strict()
  .refine((input) => input.text || input.done, { message: "Give `text`, or `done` with a `summary`.", path: ["text"] });
export type StatusInput = z.infer<typeof statusInputSchema>;

export const toMetadata = (entry: StatusEntry): StatusMetadata => ({
  text: entry.state === "done" && entry.summary ? entry.summary : entry.text,
  state: entry.state,
  updatedAt: entry.updatedAt,
});

/** The newest entry of a workspace: what its row, header and metadata show. */
export const latest = (entries: readonly StatusEntry[]): StatusEntry | null =>
  entries.reduce<StatusEntry | null>((best, e) => (!best || e.updatedAt > best.updatedAt ? e : best), null);

/** A chat's own tasks (not the user's ideas, not dropped ones): how many are done of how many. */
export const taskProgressSchema = z.object({ done: z.number().int().nonnegative(), total: z.number().int().positive() });
export type TaskProgress = z.infer<typeof taskProgressSchema>;
