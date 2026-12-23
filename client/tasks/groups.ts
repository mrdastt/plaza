// How the Tasks part orders a chat's list: its open tasks (doing, then to do), the user's ideas no one
// took on yet, then what is done or dropped in one folded group.
import { isOpen, type Task, type TaskState } from "../../shared/tasks";

export interface TaskGroups {
  /** Open tasks, doing before to do. */
  open: Task[];
  /** The user's ideas the chat hasn't taken on yet. */
  ideas: Task[];
  /** Done and dropped, newest first. */
  closed: Task[];
}

const ORDER: Partial<Record<TaskState, number>> = { doing: 0, todo: 1 };

export function taskGroups(tasks: readonly Task[]): TaskGroups {
  return {
    open: tasks.filter((t) => isOpen(t) && t.state !== "idea").sort((a, b) => (ORDER[a.state] ?? 2) - (ORDER[b.state] ?? 2)),
    ideas: tasks.filter((t) => t.state === "idea"),
    closed: tasks.filter((t) => !isOpen(t)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}

export interface TaskAction {
  id: "rename" | "task" | "done" | "notDone" | "drop" | "remove";
  label: string;
  icon: string;
  /** The state the action moves the task to. */
  state?: TaskState;
}

/** What the user can do with a task or idea, in menu order: Remove last. */
export function taskActions(task: Task): TaskAction[] {
  const rename: TaskAction = { id: "rename", label: "Rename", icon: "Pencil" };
  const remove: TaskAction = { id: "remove", label: "Remove", icon: "Trash2" };
  if (task.state === "idea") return [rename, { id: "task", label: "Make it a task", icon: "ListTodo", state: "todo" }, remove];
  return [
    rename,
    task.state === "done"
      ? { id: "notDone", label: "Mark not done", icon: "Circle", state: "todo" }
      : { id: "done", label: "Mark done", icon: "CircleCheck", state: "done" },
    ...(task.state === "dropped" ? [{ id: "notDone", label: "Back to to do", icon: "Undo2", state: "todo" } as TaskAction] : task.state === "done" ? [] : [{ id: "drop", label: "Drop", icon: "CircleSlash", state: "dropped" } as TaskAction]),
    remove,
  ];
}

/** A row's second line: the user's mark on a chat's task, or where it came from. */
export function rowMeta(task: Task): string | null {
  if (task.edited) return "Edited by you";
  if (task.told) return "Told the chat";
  return task.by === "you" && task.state !== "idea" ? "Your idea" : null;
}
