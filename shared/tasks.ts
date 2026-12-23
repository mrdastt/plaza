// Tasks: a chat's own list, with the user's ideas. Five states, nothing more.
import { z } from "zod";

export const TASK_STATES = ["idea", "todo", "doing", "done", "dropped"] as const;
export const taskStateSchema = z.enum(TASK_STATES);
export type TaskState = z.infer<typeof taskStateSchema>;
export const OPEN_STATES: readonly TaskState[] = ["doing", "todo", "idea"];
export const STATE_LABEL: Record<TaskState, string> = { idea: "Ideas", todo: "To do", doing: "Doing", done: "Done", dropped: "Dropped" };

export const taskTextSchema = z.string().trim().min(1).max(300);

export const taskSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: taskStateSchema,
  /** Who added it: the user (an idea) or a chat. */
  by: z.enum(["you", "agent"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** When the user pressed Tell agent, and which chat was told. */
  told: z.object({ agentId: z.string(), at: z.string() }).nullable(),
  /** The user renamed or moved a chat's task. Until a chat has seen it (`tasks_list`, or a
   * `tasks_update` that was turned back), a chat's `tasks_update` doesn't overwrite it. */
  edited: z.object({ at: z.string(), seen: z.boolean() }).nullable().default(null),
});
export type Task = z.infer<typeof taskSchema>;

/** What the user can set from the list: rename, or move to one of these states. */
export const taskEditSchema = z.object({ text: taskTextSchema.optional(), state: taskStateSchema.optional() });
export type TaskEdit = z.infer<typeof taskEditSchema>;

export const isOpen = (task: Task) => OPEN_STATES.includes(task.state);

export const tellMessage = (task: Task): string =>
  `New idea in this chat's Plaza task list: ${task.text}. Look at it when your current work allows (tasks_list, tasks_update).`;
