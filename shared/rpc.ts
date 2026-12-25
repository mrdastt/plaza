import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { instanceIdSchema, pinKeySchema, pinSchema, sectionSchema, chatIdSchema } from "./pins";
import { questionSchema, replySchema } from "./questions";
import { STATUS_PLACES } from "./settings";
import { statusEntrySchema, taskProgressSchema } from "./status";
import { taskEditSchema, taskSchema, taskTextSchema } from "./tasks";

/** Each module's state on this host: switched on in settings, actually running, and why not. */
export const moduleStateSchema = z.object({
  on: z.boolean(),
  active: z.boolean(),
  /** Plain words shown under the switch when the module is on but cannot run. */
  reason: z.string().nullable(),
});
export const plazaStateSchema = z.object({
  modules: z.object({
    status: moduleStateSchema,
    questions: moduleStateSchema,
    pins: moduleStateSchema,
    tasks: moduleStateSchema,
    guide: moduleStateSchema,
  }),
  /** Where Status shows besides the panel (the placement switches). */
  statusPlaces: z.array(z.enum(STATUS_PLACES)),
  /** Providers seen on this host that don't take extra instructions, by name. */
  guideUnsupported: z.array(z.string()),
  /** Open the Plaza panel when a chat asks a question (Settings, under Questions). */
  openOnQuestion: z.boolean().default(true),
  /** Add Plaza's tab to a workspace's right panel once (Settings, under Right panel). */
  keepTab: z.boolean().default(true),
});
export type PlazaState = z.infer<typeof plazaStateSchema>;

export const plazaState = defineSubscription({
  name: "plaza.state",
  input: z.object({}),
  event: plazaStateSchema,
});

export const pinSnapshotSchema = z.object({
  /** False when the Pins module is off; the lists are then empty. */
  on: z.boolean(),
  pins: z.array(pinSchema),
  sections: z.array(sectionSchema),
  unreadCount: z.number().int().nonnegative(),
  /** Problem with the project's .paseo/pins.json, in plain words. */
  repoError: z.string().nullable(),
});
export type PinSnapshot = z.infer<typeof pinSnapshotSchema>;

export const listPins = defineRpc({
  name: "pins.list",
  input: z.object({ agentId: chatIdSchema }),
  output: pinSnapshotSchema,
});

export const keepPin = defineRpc({
  name: "pins.keep",
  input: z.object({ agentId: chatIdSchema, key: pinKeySchema, instanceId: instanceIdSchema, kept: z.boolean() }),
  output: pinSnapshotSchema,
});

export const removePin = defineRpc({
  name: "pins.remove",
  input: z.object({ agentId: chatIdSchema, key: pinKeySchema, instanceId: instanceIdSchema, requestId: z.string().min(1).max(64) }),
  output: pinSnapshotSchema.extend({ removal: z.object({ id: z.string(), title: z.string() }).nullable() }),
});

export const undoRemovePin = defineRpc({
  name: "pins.undo",
  input: z.object({ agentId: chatIdSchema, removalId: z.string().min(1).max(64) }),
  output: pinSnapshotSchema,
});

export const readPins = defineRpc({
  name: "pins.read",
  input: z.object({
    agentId: chatIdSchema,
    entries: z.array(z.object({ key: pinKeySchema, token: z.string() })).min(1).max(100),
  }),
  output: pinSnapshotSchema,
});

/** Pin counts by chat on this host; one event on subscribe and one after every change. `rev`
 * goes up on every saved change, so an open list knows to read again. `error`: the project's pins file
 * has a mistake. */
export const pinCounts = defineSubscription({
  name: "pins.counts",
  input: z.object({}),
  event: z.object({
    chats: z.record(z.string(), z.object({ count: z.number(), unread: z.number(), error: z.boolean().optional(), rev: z.number() })),
  }),
});

/** Every chat's status on this host, by workspace; one event on subscribe and one per change.
 * `tasks`: each chat's own tasks by agent id, done of total (absent while Tasks is off). */
export const statusAll = defineSubscription({
  name: "status.all",
  input: z.object({}),
  event: z.object({
    workspaces: z.record(z.string(), z.array(statusEntrySchema)),
    tasks: z.record(z.string(), taskProgressSchema).optional(),
  }),
});

/** The questions waiting for an answer on this host. */
export const questionsOpen = defineSubscription({
  name: "questions.open",
  input: z.object({}),
  event: z.object({ questions: z.array(questionSchema) }),
});

export const answerQuestion = defineRpc({
  name: "questions.answer",
  input: z.object({ agentId: chatIdSchema, id: z.string().min(1).max(64), choice: z.number().int().min(0).max(3).optional(), text: z.string().trim().min(1).max(500).optional() })
    .refine((input) => (input.choice === undefined) !== (input.text === undefined), { message: "Give an option or your own words." }),
  output: z.object({ ok: z.literal(true) }),
});

/** The user skips a question: it closes unanswered and the chat is told to go on with its pick. */
export const skipQuestion = defineRpc({
  name: "questions.skip",
  input: z.object({ agentId: chatIdSchema, id: z.string().min(1).max(64) }),
  output: z.object({ ok: z.literal(true) }),
});

/** The user discards a question: it closes unanswered, and the chat hears so only in its next Plaza tool result. */
export const discardQuestion = defineRpc({
  name: "questions.discard",
  input: z.object({ agentId: chatIdSchema, id: z.string().min(1).max(64) }),
  output: z.object({ ok: z.literal(true) }),
});

/** Open (and all) tasks by chat; `rev` goes up on every saved change so an open list reads again. */
export const taskCounts = defineSubscription({
  name: "tasks.counts",
  input: z.object({}),
  event: z.object({ chats: z.record(z.string(), z.object({ open: z.number(), all: z.number().optional(), rev: z.number() })) }),
});

export const listTasks = defineRpc({
  name: "tasks.list",
  input: z.object({ agentId: chatIdSchema }),
  output: z.object({ on: z.boolean(), tasks: z.array(taskSchema) }),
});

export const addIdea = defineRpc({
  name: "tasks.idea",
  input: z.object({ agentId: chatIdSchema, text: taskTextSchema }),
  output: z.object({ task: taskSchema }),
});

/** Sends the idea to the chat once, after its current turn. */
export const tellAgent = defineRpc({
  name: "tasks.tell",
  input: z.object({ agentId: chatIdSchema, id: z.string().min(1).max(64) }),
  output: z.object({ task: taskSchema }),
});

const taskIdSchema = z.string().min(1).max(64);

/** The user renames a task or idea, or moves it (to do, done, not done, dropped). */
export const editTask = defineRpc({
  name: "tasks.edit",
  input: taskEditSchema.extend({ agentId: chatIdSchema, id: taskIdSchema }),
  output: z.object({ task: taskSchema }),
});

/** The user removes a task or idea; `removal.id` brings it back with tasks.undo. */
export const removeTask = defineRpc({
  name: "tasks.remove",
  input: z.object({ agentId: chatIdSchema, id: taskIdSchema }),
  output: z.object({ removal: z.object({ id: z.string(), text: z.string() }) }),
});

export const undoRemoveTask = defineRpc({
  name: "tasks.undo",
  input: z.object({ agentId: chatIdSchema, removalId: z.string().min(1).max(80) }),
  output: z.object({ task: taskSchema }),
});
