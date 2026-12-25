// The Tasks part on screen: the user's own changes, in the chat they were made in.
import { type ComponentType, createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import { PlazaHost } from "../client/host";
import { tasksClientModule } from "../client/tasks";
import type { Task } from "../shared/tasks";
import { fakeClient } from "./fake";

const theme = { colors: new Proxy({}, { get: () => "#888888" }), fontSize: { base: 14 } };
const task = (n: number, more: Partial<Task> = {}): Task => ({ id: `t${n}`, text: `Task ${n}`, state: "todo", by: "agent", createdAt: "x", updatedAt: "x", told: null, edited: null, ...more });
const of = (root: ReactTestInstance, type: string) => root.findAll((node) => (node.type as unknown) === type);
const words = (root: ReactTestInstance) => of(root, "Text").map((node) => [node.props.children].flat().join(""));
const press = (root: ReactTestInstance, label: string) => act(async () => void of(root, "Pressable").find((node) => node.props.accessibilityLabel === label)!.props.onPress());

function app(lists: Record<string, Task[]>) {
  const fake = fakeClient();
  const refuse = new Set<string>();
  let rev = 0;
  /** The server's own counts, as it sends them after every save. */
  const count = () => {
    rev++;
    fake.emit("tasks.counts", { chats: Object.fromEntries(Object.entries(lists).map(([id, list]) => [id, { open: list.filter((t) => t.state !== "done" && t.state !== "dropped").length, all: list.length, rev }])) });
  };
  fake.client.rpc.mockImplementation((async (contract: { name: string }, input: { agentId: string; id: string; text: string }) => {
    if (refuse.has(contract.name)) throw new Error("refused");
    const list = lists[input.agentId]!;
    if (contract.name === "tasks.list") return { on: true, tasks: [...list] };
    if (contract.name === "tasks.idea") {
      list.push(task(list.length + 1, { text: input.text, state: "idea", by: "you" }));
      count();
      return { task: list.at(-1) };
    }
    if (contract.name === "tasks.remove") {
      const [gone] = list.splice(list.findIndex((t) => t.id === input.id), 1);
      count();
      return { removal: { id: `${gone!.id}-1`, text: gone!.text } };
    }
    return { task: list[0] };
  }) as never);
  const host = new PlazaHost();
  tasksClientModule(fake.client as never, host, () => {}).start!();
  const part = host.list()[0]!;
  count();
  /** The part's header action and list, as the panel draws them for a chat. */
  const show = async (agentId: string, more: object = {}) => {
    const props = { agentId, workspaceId: "w1", place: "panel", theme, layout: { compact: false }, ...more };
    let tree!: ReturnType<typeof create>;
    await act(async () => void (tree = create(createElement("div", null, createElement(part.HeaderAction as ComponentType<object>, props), createElement(part.Section as ComponentType<object>, props)))));
    return tree.root;
  };
  return { part, show, refuse };
}

describe("adding an idea", () => {
  it("counts it once", async () => {
    const { part, show } = app({ a1: [task(1), task(2)] });
    const root = await show("a1");
    await press(root, "Add an idea to this chat's tasks");
    const field = () => of(root, "TextInput")[0]!;
    act(() => field().props.onChangeText("Try a dark logo"));
    await act(async () => void field().props.onSubmitEditing());
    expect(words(root)).toContain("Try a dark logo");
    expect(part.count("a1")).toBe(3);
  });

  it("keeps the field and what is typed with its chat, and opens it once per request", async () => {
    const { part, show } = app({ a1: [], a2: [] });
    const root = await show("a1", { focus: "idea:1" });
    act(() => of(root, "TextInput")[0]!.props.onChangeText("Half an id"));
    expect(of(await show("a2"), "TextInput")).toHaveLength(0);
    expect(part.hasContent!("a2")).toBe(false);
    const back = await show("a1", { focus: "idea:1" });
    expect(of(back, "TextInput")[0]!.props.value).toBe("Half an id");
    await press(back, "Close the Add idea field");
    expect(of(await show("a1", { focus: "idea:1" }), "TextInput")).toHaveLength(0);
    expect(of(await show("a1", { focus: "idea:2" }), "TextInput")).toHaveLength(1);
  });
});

it("offers Undo again after one that failed, and for the next task that is removed", async () => {
  const { show, refuse } = app({ a1: [task(1), task(2)] });
  const root = await show("a1");
  const remove = async (n: number) => {
    await press(root, `Task ${n}`);
    await act(async () => void of(root, "Pressable").find((node) => node.props.accessibilityRole === "menuitem" && words(node).includes("Remove"))!.props.onPress());
  };
  await remove(1);
  refuse.add("tasks.undo");
  await press(root, "Undo: bring back Task 1");
  expect(words(root)).toContain("Couldn't bring it back. Try again.");
  await remove(2);
  expect(words(root)).toContain("Removed “Task 2”");
  refuse.clear();
  await press(root, "Undo: bring back Task 2");
  expect(words(root).join()).not.toMatch(/Removed|bring it back/);
});

it("opens the actions of one task at a time, and closes them with Escape", async () => {
  const { show } = app({ a1: [task(1), task(2)] });
  const root = await show("a1");
  const open = () => of(root, "Pressable").filter((node) => /^Task/.test(node.props.accessibilityLabel) && node.props.accessibilityState?.expanded).map((node) => node.props.accessibilityLabel);
  await press(root, "Task 1");
  await press(root, "Task 2");
  expect(open()).toEqual(["Task 2"]);
  const row = of(root, "View").find((node) => node.props.onKeyDown && words(node).includes("Task 2"))!;
  act(() => row.props.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }));
  expect(open()).toEqual([]);
});
