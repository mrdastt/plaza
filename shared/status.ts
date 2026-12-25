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
  /** Set while a stopped or done chat runs a new turn and hasn't set a status in it yet: the rest is
   * from before. The turn's id (null when the host gave none); only that turn's end puts it back. */
  resumedIn: z.string().nullable().optional(),
  /** When that turn started, for a done chat. Its entry stays "done" in storage, result and time as
   * they were (so nothing can lose them); `shown` turns it into what people see. */
  resumedAt: z.string().optional(),
  /** Set while its turn is over but work it started (a command in the background, another chat) still runs:
   * how many. The state stays "working", so readers that don't know this field show that. */
  waitingOn: z.number().int().positive().optional(),
});
export type StatusEntry = z.infer<typeof statusEntrySchema>;

/** A done chat that runs a new turn without a status of its own yet. */
export const isDoneResumed = (entry: StatusEntry) => entry.state === "done" && entry.resumedIn !== undefined;

/** What a done chat says while a new turn runs and hasn't set a status. */
export const WORKING_TEXT = "Working";

/** The lines a done entry leaves behind: its last step, unless that says the same as the summary. */
const lastStep = (entry: StatusEntry): StatusStep[] => (entry.text === entry.summary ? [] : [{ text: entry.text, at: entry.updatedAt }]);

/** The lines before the one shown as now, newest first. */
export const earlierLines = (entry: StatusEntry): StatusStep[] =>
  (entry.state === "done" ? [...lastStep(entry), ...entry.history] : entry.history).slice(0, STATUS_HISTORY);

/** An entry as clients and metadata get it: a done chat that runs again works, its result the first earlier line. */
export function shown(entry: StatusEntry): StatusEntry {
  if (!isDoneResumed(entry)) return entry;
  const { resumedIn: _, resumedAt, ...old } = entry;
  const result = old.summary ? [{ text: old.summary, at: old.updatedAt }] : [];
  return {
    ...old,
    text: WORKING_TEXT,
    state: "working",
    summary: null,
    updatedAt: resumedAt ?? old.updatedAt,
    history: [...result, ...earlierLines(old)].slice(0, STATUS_HISTORY),
  };
}

/** What sidebars read from workspace (and chat) metadata: small, no history. */
export const statusMetadataSchema = z.object({
  text: z.string(),
  state: statusStateSchema,
  updatedAt: z.string(),
  waitingOn: z.number().int().positive().optional(),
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
  ...(entry.waitingOn ? { waitingOn: entry.waitingOn } : {}),
});

/** In a turn first, then waiting for its own work, then the rest. */
const rank = (entry: StatusEntry) => (entry.state !== "working" ? 0 : entry.waitingOn ? 1 : 2);

/** What a workspace's row, header and metadata show: the chat that still works, the newest of several; when
 * none does, the newest status. */
export const latest = (entries: readonly StatusEntry[]): StatusEntry | null =>
  entries.reduce<StatusEntry | null>((best, e) => (!best || rank(e) > rank(best) || (rank(e) === rank(best) && e.updatedAt > best.updatedAt) ? e : best), null);

/** A chat's own tasks (not the user's ideas, not dropped ones): how many are done of how many. */
export const taskProgressSchema = z.object({ done: z.number().int().nonnegative(), total: z.number().int().positive() });
export type TaskProgress = z.infer<typeof taskProgressSchema>;
