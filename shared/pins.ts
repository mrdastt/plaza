// Pins data model. Parts are older MIT code, see LICENSE. No refresh
// agent, no turn summaries. Added: a pin can point at a file in the workspace instead of a URL.
import { z } from "zod";

/** A chat's agent id. */
export const chatIdSchema = z.string().min(1).max(256);
export const pinKeySchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const instanceIdSchema = z.string().min(1).max(256);

export const pinUrlSchema = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        /^https?:\/\//i.test(value) &&
        value === value.trim() &&
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters URL parsing would hide
        !/[\u0000- \u007f\\]/.test(value) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }, "Use an absolute HTTP(S) URL without embedded credentials or whitespace.");

/** A file in the workspace: relative to its folder, or absolute. No `..` steps. */
export const pinPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: no control characters in a path
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Use a plain file path.")
  .refine((value) => !value.split(/[\\/]/).includes(".."), "Use a path without '..'.");

export const pinTypeSchema = z.enum(["app", "review", "docs", "example", "artifact", "link"]);
export type PinType = z.infer<typeof pinTypeSchema>;

const notifySchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .describe("What changed and why it matters to the user. Shown beside the pin until read."),
  })
  .strict();

const title = z.string().trim().min(1).max(120);

const upsertShape = z
  .object({
    key: pinKeySchema.describe("Stable purpose, such as dev-preview or review-pr. Reuse it to update."),
    title,
    url: pinUrlSchema.optional().describe("An HTTP(S) link. Give url or path, not both."),
    path: pinPathSchema
      .optional()
      .describe("A file in this workspace, relative to its folder or absolute. Opens in Paseo's file view."),
    type: pinTypeSchema
      .optional()
      .describe(
        "app: a running or deployed app; review: a change to review; docs: reference; example: a demo; artifact: a report or deliverable; link: anything else. Omit to keep the type; new pins default to link (files to artifact).",
      ),
    section: pinKeySchema
      .nullable()
      .optional()
      .describe("Section key, or null to ungroup. Omit to keep. Create sections with pins_apply."),
    notify: notifySchema
      .optional()
      .describe(
        "Flag a meaningful update of an existing pin, with a reason. Reuse the id when retrying one event. Ignored on new pins.",
      ),
  })
  .strict();

const oneTarget = (value: { url?: string; path?: string }, context: z.RefinementCtx) => {
  if ((value.url === undefined) === (value.path === undefined))
    context.addIssue({ code: "custom", message: "Give exactly one of url or path." });
};

export const upsertPinSchema = upsertShape.superRefine(oneTarget);
export type PinInput = z.infer<typeof upsertPinSchema>;

/** The same pin in a batch, without the descriptions: every chat pays for them, and pins_upsert has them. */
const batchPinSchema = z
  .object({
    key: pinKeySchema,
    title,
    url: pinUrlSchema.optional(),
    path: pinPathSchema.optional(),
    type: pinTypeSchema.optional(),
    section: pinKeySchema.nullable().optional(),
    notify: z.object({ id: z.string().trim().min(1).max(128), reason: z.string().trim().min(1).max(240) }).strict().optional(),
  })
  .strict()
  .superRefine(oneTarget);

export const sectionInputSchema = z.object({ key: pinKeySchema, title: z.string().trim().min(1).max(80) }).strict();
export const sectionSchema = sectionInputSchema.extend({ source: z.enum(["agent", "repo"]) });
export type PinSection = z.infer<typeof sectionSchema>;

export const notifyPinSchema = z
  .object({
    key: pinKeySchema,
    instanceId: instanceIdSchema,
    id: z.string().trim().min(1).max(128),
    reason: z.string().trim().min(1).max(240),
    // A guard against a stale list; a file pin passes its path here.
    expectedUrl: z.string().min(1).max(4096),
  })
  .strict();

export const applyPinsSchema = z
  .object({
    notify: z.array(notifyPinSchema).max(100).optional().describe("instanceId from pins_list; expectedUrl: the pin's url or path."),
    sections: z
      .object({
        upsert: z.array(sectionInputSchema).max(100).optional(),
        remove: z.array(pinKeySchema).max(100).optional(),
      })
      .strict()
      .optional(),
    upsert: z.array(batchPinSchema).max(100).optional(),
    remove: z.array(pinKeySchema).max(100).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const total =
      (value.notify?.length ?? 0) +
      (value.upsert?.length ?? 0) +
      (value.remove?.length ?? 0) +
      (value.sections?.upsert?.length ?? 0) +
      (value.sections?.remove?.length ?? 0);
    if (!total) context.addIssue({ code: "custom", message: "Give at least one pin, section or notify change." });
    const pinKeys = [
      ...(value.upsert ?? []).map((p) => p.key),
      ...(value.remove ?? []),
      ...(value.notify ?? []).map((n) => n.key),
    ];
    const sectionKeys = [...(value.sections?.upsert ?? []).map((s) => s.key), ...(value.sections?.remove ?? [])];
    for (const keys of [pinKeys, sectionKeys]) {
      const seen = new Set<string>();
      for (const key of keys) {
        if (seen.has(key))
          context.addIssue({ code: "custom", message: `Key ${key} appears more than once in the batch.` });
        seen.add(key);
      }
    }
  });
export type PinBatchInput = z.infer<typeof applyPinsSchema>;

export const pinSchema = z
  .object({
    key: pinKeySchema,
    instanceId: instanceIdSchema,
    title: z.string().min(1).max(120),
    url: z.string().nullable(),
    path: z.string().nullable(),
    type: pinTypeSchema,
    section: pinKeySchema.nullable(),
    kept: z.boolean(),
    source: z.enum(["agent", "repo"]),
    createdAt: z.string(),
    updatedAt: z.string(),
    attention: z.object({ token: z.string(), notifiedAt: z.string(), reason: z.string().max(240) }).nullable(),
    readAttentionToken: z.string().nullable(),
    consumedNotificationIds: z.array(z.string()),
  })
  .strict();
export type Pin = z.infer<typeof pinSchema>;

export const isUnread = (pin: Pin): boolean => pin.attention !== null && pin.attention.token !== pin.readAttentionToken;

/** How many used notify ids a pin remembers, so a retried one stays quiet. */
export const NOTIFY_IDS_KEPT = 20;

/** A pin as a chat's tools return it: what it can use in its next call, nothing of our own bookkeeping. */
export const pinForChat = ({ key, instanceId, title, url, path, type, section, kept, source }: Pin) => ({
  key,
  instanceId,
  title,
  ...(url === null ? { path } : { url }),
  type,
  section,
  kept,
  source,
});

/** What a pin points at, for the stale-list guard of notify. */
export const pinTarget = (pin: Pick<Pin, "url" | "path">): string => pin.url ?? pin.path ?? "";

/** Unsectioned pins first, then sections in creation order; empty sections are left out. */
export function groupPins(pins: readonly Pin[], sections: readonly PinSection[]) {
  return [null, ...sections]
    .map((section) => ({ section, pins: pins.filter((pin) => pin.section === (section?.key ?? null)) }))
    .filter((group) => group.pins.length > 0);
}

/** The short place a pin points at: a link's host, or a file's name. */
export function pinPlace(pin: Pick<Pin, "url" | "path">): string {
  if (pin.url) {
    try {
      return new URL(pin.url).host;
    } catch {
      return pin.url;
    }
  }
  const parts = (pin.path ?? "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}
