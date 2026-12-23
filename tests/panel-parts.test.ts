// The side panel's parts: what folds and stays folded, which parts a chat hides, and the
// order of the Tasks part.
import { describe, expect, it } from "vitest";
import { FoldState } from "../client/fold";
import { hasContent, partsForChat, PlazaHost } from "../client/host";
import { statusClientModule } from "../client/status";
import { questionsClientModule } from "../client/questions";
import { taskGroups } from "../client/tasks/groups";
import type { Task } from "../shared/tasks";

const memory = () => {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
};

describe("folding a part", () => {
  it("is open by default, folds on a press and stays folded on this device", () => {
    const storage = memory();
    const folds = new FoldState(storage);
    expect(folds.isFolded("pins", false)).toBe(false);
    folds.toggle("pins");
    expect(folds.isFolded("pins", false)).toBe(true);
    // The app restarts: the fold comes back from the device's storage.
    const again = new FoldState(storage);
    expect(again.isFolded("pins", false)).toBe(true);
    expect(again.isFolded("tasks", false)).toBe(false);
    again.toggle("pins");
    expect(new FoldState(storage).isFolded("pins", false)).toBe(false);
  });

  it("keeps an empty part folded, whatever was chosen, and works without storage", () => {
    const folds = new FoldState(null);
    expect(folds.isFolded("questions", true)).toBe(true);
    folds.set("questions", false);
    expect(folds.isFolded("questions", true)).toBe(true);
    expect(folds.isFolded("questions", false)).toBe(false);
  });
});

describe("the Status header", () => {
  it("counts nothing, since a chat has one status, but unfolds while a chat has one", () => {
    const host = new PlazaHost();
    let push: (event: unknown) => void = () => {};
    const client = { subscribe: (_rpc: unknown, _input: unknown, on: (event: unknown) => void) => ((push = on), () => {}) };
    statusClientModule(client as never, host).start!();
    const status = host.list()[0];
    expect(hasContent(status, "a1")).toBe(false);
    const entry = { agentId: "a1", chat: null, text: "Running tests", state: "working", summary: null, updatedAt: "x", history: [] };
    push({ workspaces: { w1: [entry] }, tasks: {} });
    expect(status.count("a1")).toBe(0);
    expect(hasContent(status, "a1")).toBe(true);
    expect(hasContent(status, "a2")).toBe(false);
  });
});

describe("the parts a chat shows", () => {
  const host = new PlazaHost();
  const client = { subscribe: () => () => {}, addChatFooterItem: () => () => {} };
  questionsClientModule(client as never, host).start!();
  host.add({ id: "tasks", name: "Tasks", empty: "", icon: "ListTodo", pillLabel: String, count: () => 0, subscribe: () => () => {}, Section: () => null });
  const names = (labels: Record<string, string> | null) => partsForChat(host.list(), labels).map((p) => p.id);

  it("hides the parts a chat's plaza.skip label names, all of them with \"all\"", () => {
    expect(names({ "plaza.skip": "questions" })).toEqual(["tasks"]);
    expect(names({ "plaza.skip": "pins,tasks" })).toEqual(["questions"]);
    expect(names({ "plaza.skip": "all" })).toEqual([]);
    // An empty value skips nothing: Paseo can't delete a label, so that is how one is taken off.
    expect(names({ "plaza.skip": "" })).toEqual(["questions", "tasks"]);
    expect(names({ "other.label": "x" })).toEqual(["questions", "tasks"]);
  });

  it("shows Questions again for a normal chat, and while the chat is unknown", () => {
    expect(names({})).toEqual(["questions", "tasks"]);
    expect(names({ "other.label": "x" })).toEqual(["questions", "tasks"]);
    expect(names(null)).toEqual(["questions", "tasks"]);
  });
});

describe("the Tasks part's order", () => {
  let n = 0;
  const task = (text: string, state: Task["state"], by: Task["by"] = "agent"): Task => {
    const at = `2026-12-14T10:00:${String(n++).padStart(2, "0")}Z`;
    return { id: `t${n}`, text, state, by, createdAt: at, updatedAt: at, told: null, edited: null };
  };

  it("puts doing before to do, then the user's ideas, then what is finished, newest first", () => {
    const g = taskGroups([task("Dark logo", "idea", "you"), task("Run tests", "todo"), task("Old step", "done"), task("Fix login", "doing"), task("Skipped", "dropped")]);
    const texts = (list: Task[]) => list.map((t) => t.text);
    expect(texts(g.open)).toEqual(["Fix login", "Run tests"]);
    expect(texts(g.ideas)).toEqual(["Dark logo"]);
    expect(texts(g.closed)).toEqual(["Skipped", "Old step"]);
  });
});

describe("a new question opens the panel", () => {
  const q = (id: string, agentId = "a1") => ({ id, workspaceId: "w1", agentId, chat: null, question: "?", options: ["A", "B"], recommended: 0, askedAt: id, answer: null, custom: null, skipped: false, answeredAt: null });
  function setup() {
    let push!: (event: { questions: ReturnType<typeof q>[] }) => void;
    const client = { subscribe: (_c: unknown, _i: unknown, onEvent: typeof push) => ((push = onEvent), () => {}), addChatFooterItem: () => () => {} };
    const opened: string[] = [];
    const module = questionsClientModule(client as never, new PlazaHost(), (workspaceId, agentId) => opened.push(`${workspaceId}/${agentId}`));
    module.start();
    return { push: (...ids: string[]) => push({ questions: ids.map((id) => q(id, `chat-${id}`)) }), opened, module };
  }

  it("on the chat that just asked, not for questions already waiting when Plaza starts", () => {
    const { push, opened } = setup();
    push("q1");
    expect(opened).toEqual([]);
    push("q1", "q2");
    expect(opened).toEqual(["w1/chat-q2"]);
    push("q2");
    expect(opened).toEqual(["w1/chat-q2"]);
  });

  it("not while the setting is off", () => {
    const { push, opened, module } = setup();
    module.configure!({ openOnQuestion: false } as never);
    push("q1");
    push("q1", "q2");
    expect(opened).toEqual([]);
  });
});
