import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { STATE_LABEL, type Task, TASK_STATES, taskStateSchema, taskTextSchema } from "../../shared/tasks";
import type { ServerModule } from "../runner";
import { chatOf } from "../status/module";
import { OwnerEditedError, type TaskService } from "./service";

const OFF = { text: "Tasks is off in Plaza settings, so nothing was changed.", isError: true };
const STATES = `States: ${TASK_STATES.join(", ")} (todo is "to do"). Ids are for these tools only: name a task by its words when you write to the user.`;
const line = (t: Task) => `${t.id} [${t.state}] ${t.text}${t.by === "you" ? " (from the user)" : ""}${t.edited ? " (changed by the user)" : ""}`;

export function tasksModule(deps: { service: TaskService; isOn: () => boolean }): ServerModule {
  const listText = (tasks: Task[]) => (tasks.length ? tasks.map(line).join("\n") : "No tasks yet.");
  return {
    id: "tasks",
    guideLine: "- Tasks: this chat's task list with the user's ideas (tasks_list, tasks_add, tasks_update). For a job of several steps, add them as tasks and tick them off.",
    tools: [
      defineAgentTool({
        name: "tasks_list",
        description: `List this chat's tasks: the work you planned and the user's ideas, with ids. ${STATES}`,
        input: z.object({}).strict(),
        async execute(_input, context) {
          if (!deps.isOn()) return OFF;
          // The chat now sees the user's changes: its next tasks_update on them goes through.
          const tasks = await deps.service.seen(context.agent.id);
          return { text: listText(tasks), structuredContent: { tasks } };
        },
      }),
      defineAgentTool({
        name: "tasks_add",
        description: `Add a task to this chat's list, one short line each. ${STATES} Default todo.`,
        input: z.object({ text: taskTextSchema, state: taskStateSchema.optional() }).strict(),
        async execute(input, context) {
          if (!deps.isOn()) return OFF;
          const chat = chatOf(context, "Tasks");
          const task = await deps.service.add(chat.id, input.text, input.state ?? "todo", "agent");
          return { text: `Added ${line(task)}`, structuredContent: { task } };
        },
      }),
      defineAgentTool({
        name: "tasks_update",
        description: `Move a task on (doing when you start, done when finished, dropped when it won't be done) or reword it, by id. The user can rename, move or remove tasks too: a change of theirs you haven't seen is kept, and the result says what it is. ${STATES}`,
        input: z.object({ id: z.string().min(1).max(16), state: taskStateSchema.optional(), text: taskTextSchema.optional() }).strict(),
        async execute(input, context) {
          if (!deps.isOn()) return OFF;
          let task: Task;
          try {
            task = await deps.service.update(context.agent.id, input.id, input);
          } catch (error) {
            if (!(error instanceof OwnerEditedError)) throw error;
            return {
              text: `Not changed: the user changed this task since you last listed it. It is now ${line(error.task)}. Follow their change; call tasks_update again only if you still need to.`,
              isError: true,
              structuredContent: { task: error.task },
            };
          }
          return { text: `${STATE_LABEL[task.state]}: ${line(task)}`, structuredContent: { task } };
        },
      }),
    ],
    start() {
      void deps.service.load().catch((error) => console.error("plaza tasks: loading failed", error));
      return () => {};
    },
  };
}
