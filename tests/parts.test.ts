// Status, Questions and Tasks as a chat and the user use them, through the plugin's server.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import contributeServer from "../index.server";
import { type Question, questionInputSchema } from "../shared/questions";
import { answerQuestion } from "../shared/rpc";
import { type StatusEntry, statusEntrySchema, statusInputSchema } from "../shared/status";
import type { Task } from "../shared/tasks";
import { fakeServer, flush, scratch } from "./fake";

beforeEach(() => {
  process.env.PASEO_HOME = scratch("wb-home-");
  process.env.PASEO_PINS_DATA_DIR = scratch("wb-their-pins-");
});

async function start() {
  const fake = fakeServer();
  const stop = contributeServer(fake.server as never);
  await flush();
  return { fake, stop };
}

describe("Status", () => {
  it("shows one line, keeps the earlier ones, finishes with a summary, and writes the metadata sidebars read", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("status.all").events as { workspaces: Record<string, StatusEntry[]> }[];
    await fake.tool("status_set", { text: "Reading the code" });
    await fake.tool("status_set", { text: "Running tests" });
    await fake.tool("status_set", { text: "Writing the fix" });
    let entry = events.at(-1)!.workspaces.w1[0];
    expect(entry).toMatchObject({ text: "Writing the fix", state: "working", chat: "Fix login" });
    expect(entry).not.toHaveProperty("step");
    expect(entry.history.map((h) => h.text)).toEqual(["Running tests", "Reading the code"]);
    await flush();
    expect(fake.metadata.get("workspace:w1")?.["plaza.status"]).toEqual({ text: "Writing the fix", state: "working", updatedAt: entry.updatedAt });
    expect(fake.metadata.get("agent:a1")?.["plaza.status"]).toMatchObject({ state: "working" });

    const done = await fake.tool("status_set", { done: true, summary: "Login fixed, 42 tests pass" });
    expect(done.isError).toBeFalsy();
    entry = events.at(-1)!.workspaces.w1[0];
    expect(entry).toMatchObject({ state: "done", summary: "Login fixed, 42 tests pass", text: "Writing the fix" });
    await flush();
    expect(fake.metadata.get("workspace:w1")?.["plaza.status"]).toMatchObject({ text: "Login fixed, 42 tests pass", state: "done" });

    // The next job starts with nothing behind it.
    await fake.tool("status_set", { text: "Reading the issue" });
    expect(events.at(-1)!.workspaces.w1[0]).toMatchObject({ text: "Reading the issue", state: "working", summary: null, history: [] });
    await stop();
  });

  it("takes no step counts, and reads a status stored with them as one line", async () => {
    expect(statusInputSchema.safeParse({ text: "Running tests", step: 1, of: 3 }).success).toBe(false);
    const stored = { agentId: "a1", chat: null, text: "Checking plugins", step: 1, of: 3, state: "working", summary: null, updatedAt: "x", history: [{ text: "Reading", step: 1, of: 3, at: "x" }] };
    const entry = statusEntrySchema.parse(stored);
    expect(entry).toEqual({ agentId: "a1", chat: null, text: "Checking plugins", state: "working", summary: null, updatedAt: "x", history: [{ text: "Reading", at: "x" }] });
  });

  it("sends with each status how many of that chat's own tasks are done, without ideas or dropped tasks", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("status.all").events as { tasks?: Record<string, { done: number; total: number }> }[];
    await fake.tool("status_set", { text: "Migrating" });
    expect(events.at(-1)!.tasks).toEqual({});
    await fake.tool("tasks_add", { text: "Write the migration" });
    await fake.tool("tasks_add", { text: "Run it" });
    await fake.tool("tasks_add", { text: "Not needed" });
    await fake.tool("tasks_add", { text: "Another chat's step" }, { id: "a2" });
    await fake.call("tasks.idea", { agentId: "a1", text: "Try a dark logo" });
    await fake.tool("tasks_update", { id: "t1", state: "done" });
    await fake.tool("tasks_update", { id: "t3", state: "dropped" });
    expect(events.at(-1)!.tasks).toEqual({ a1: { done: 1, total: 2 }, a2: { done: 0, total: 1 } });
    const listed = (await fake.call("tasks.list", { agentId: "a2" })) as { tasks: Task[] };
    expect(listed.tasks.map((t) => [t.id, t.text])).toEqual([["t1", "Another chat's step"]]);
    await fake.setSettings({ modules: { tasks: { on: false } } });
    expect(events.at(-1)!.tasks).toBeUndefined();
    await stop();
  });

  it("marks a status stopped when the turn ends while it says working, and drops it when the chat is archived", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("status.all").events as { workspaces: Record<string, StatusEntry[]> }[];
    await fake.tool("status_set", { text: "Running tests" });
    await fake.fire("agent.turn.after", { agent: { id: "a1", workspaceId: "w1" }, turnId: "t", outcome: { kind: "completed" } });
    expect(events.at(-1)!.workspaces.w1[0].state).toBe("stopped");
    await fake.fire("agent.archive.after", { agent: { id: "a1", workspaceId: "w1" }, archivedAt: "now" });
    expect(events.at(-1)!.workspaces.w1).toBeUndefined();
    expect(fake.metadata.get("workspace:w1")?.["plaza.status"]).toBeNull();
    await stop();
  });

  it("clears the metadata when Status is switched off, and keeps its data", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("status.all").events as { workspaces: Record<string, StatusEntry[]> }[];
    await fake.tool("status_set", { text: "Running tests" });
    await flush();
    await fake.setSettings({ modules: { status: { on: false } } });
    await flush();
    expect(fake.metadata.get("workspace:w1")?.["plaza.status"]).toBeNull();
    expect(events.at(-1)!.workspaces).toEqual({});
    await fake.setSettings({ modules: { status: { on: true } } });
    await flush();
    expect(events.at(-1)!.workspaces.w1[0].text).toBe("Running tests");
    expect(fake.metadata.get("workspace:w1")?.["plaza.status"]).toMatchObject({ text: "Running tests" });
    await stop();
  });

  it("needs words for a status unless it is done", async () => {
    expect(statusInputSchema.safeParse({}).success).toBe(false);
    expect(statusInputSchema.safeParse({ done: true, summary: "Fixed" }).success).toBe(true);
  });
});

describe("Questions", () => {
  it("tells the chat of discarded questions in its next Plaza tool result, once, and sends nothing", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("questions.open").events as { questions: Question[] }[];
    const ask = async (question: string) => {
      await fake.tool("question_ask", { question, options: ["Yes", "No"], recommended: 0 });
      return events.at(-1)!.questions.at(-1)!.id;
    };
    await fake.call("questions.discard", { agentId: "a1", id: await ask("Ship today?") });
    expect(events.at(-1)!.questions).toEqual([]);
    expect((await fake.tool("status_set", { text: "Other chat" }, { id: "a2" })).text).toBe("Status shown.");
    const line = 'The user discarded your question "Ship today?": no answer needed. Don\'t ask it again; carry on.';
    expect((await fake.tool("status_set", { text: "Testing" })).text).toBe(`Status shown.\n${line}`);
    expect((await fake.tool("status_set", { text: "Building" })).text).toBe("Status shown.");

    // Two make one line; a result that is only data keeps it, and carries the line in both forms.
    const [first, second] = [await ask("Ship today?"), await ask("Use SQLite?")];
    await fake.call("questions.discard", { agentId: "a1", id: first });
    await fake.call("questions.discard", { agentId: "a1", id: second });
    const both = 'The user discarded your questions "Ship today?", "Use SQLite?": no answers needed. Don\'t ask them again; carry on.';
    const pins = await fake.tool("pins_list", {});
    const [data, ...rest] = pins.text!.split("\n");
    expect(JSON.parse(data)).toMatchObject({ pins: [] });
    expect(rest).toEqual([both]);
    expect(pins.structuredContent).toMatchObject({ pins: [], note: both });
    expect((await fake.tool("pins_list", {})).text).toBeUndefined();
    expect(fake.sent).toEqual([]);
    await stop();
  });

  it("keeps the news of a discard for the next call when a tool fails", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("questions.open").events as { questions: Question[] }[];
    await fake.tool("question_ask", { question: "Ship today?", options: ["Yes", "No"], recommended: 0 });
    await fake.call("questions.discard", { agentId: "a1", id: events.at(-1)!.questions[0].id });
    await expect(fake.tool("status_set", { text: "Testing" }, { workspaceId: null })).rejects.toThrow("needs a Paseo workspace");
    expect((await fake.tool("status_set", { text: "Testing" })).text).toContain("The user discarded");
    await stop();
  });

  it("lets the chat go on, and sends the user's answer as a queued message", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("questions.open").events as { questions: Question[] }[];
    const asked = await fake.tool("question_ask", { question: "Postgres or SQLite?", options: ["Postgres", "SQLite"], recommended: 1 });
    expect(asked.text).toContain('Go on with "SQLite"');
    const question = events.at(-1)!.questions[0];
    expect(question).toMatchObject({ question: "Postgres or SQLite?", recommended: 1, agentId: "a1", chat: "Fix login" });

    await fake.call("questions.answer", { agentId: "a1", id: question.id, choice: 0 });
    expect(fake.sent).toEqual([{ agentId: "a1", text: 'Answer to your question "Postgres or SQLite?": Postgres', options: { activeTurnBehavior: "queue" } }]);
    await flush();
    expect(events.at(-1)!.questions).toEqual([]);
    // Another answer sends nothing more, and says so.
    await expect(fake.call("questions.answer", { agentId: "a1", id: question.id, choice: 1 })).rejects.toThrow("This question was already closed.");
    expect(fake.sent).toHaveLength(1);
    await stop();
  });

  it("sends the user's own words, and a skip, which the chat must not take as an answer", async () => {
    const { fake, stop } = await start();
    const events = fake.subscribe("questions.open").events as { questions: Question[] }[];
    await fake.tool("question_ask", { question: "Postgres or SQLite?", options: ["Postgres", "SQLite"], recommended: 1 });
    await fake.tool("question_ask", { question: "Ship today?", options: ["Yes", "No"], recommended: 0 });
    const [db, ship] = events.at(-1)!.questions;

    await fake.call("questions.answer", { agentId: "a1", id: db.id, text: "Neither: keep the JSON files" });
    expect(fake.sent.at(-1)!.text).toBe('Answer to your question "Postgres or SQLite?", in the user\'s own words (none of your options): Neither: keep the JSON files');

    await fake.call("questions.skip", { agentId: "a1", id: ship.id });
    const skipped = fake.sent.at(-1)!.text;
    expect(skipped).toContain('The user skipped your question "Ship today?" without answering');
    expect(skipped).toContain('go on with the option you said you\'d pick ("Yes")');
    expect(skipped).not.toMatch(/^Answer to your question/);
    await flush();
    expect(events.at(-1)!.questions).toEqual([]);
    // Skipped, not answered: a late tap sends nothing.
    await expect(fake.call("questions.answer", { agentId: "a1", id: ship.id, choice: 1 })).rejects.toThrow("This question was already closed.");
    expect(fake.sent).toHaveLength(2);
    const stored = readdirSync(path.join(process.env.PASEO_HOME!, "plugin-data/plaza/chats/questions")).map((f) =>
      JSON.parse(readFileSync(path.join(process.env.PASEO_HOME!, "plugin-data/plaza/chats/questions", f), "utf8")),
    )[0].questions as Question[];
    expect(stored.map((q) => [q.answer, q.custom, q.skipped])).toEqual([[null, "Neither: keep the JSON files", false], [null, null, true]]);
    await stop();
  });

  it("takes an option or the user's words, never both or neither", () => {
    const base = { agentId: "a1", id: "q1" };
    expect(answerQuestion.input.safeParse({ ...base, choice: 0 }).success).toBe(true);
    expect(answerQuestion.input.safeParse({ ...base, text: "Mine" }).success).toBe(true);
    expect(answerQuestion.input.safeParse({ ...base, text: "  " }).success).toBe(false);
    expect(answerQuestion.input.safeParse({ ...base, choice: 0, text: "Mine" }).success).toBe(false);
    expect(answerQuestion.input.safeParse(base).success).toBe(false);
  });

  it("needs 2 to 4 options and a pick that is not one of the options", async () => {
    expect(questionInputSchema.safeParse({ question: "A or B?", options: ["A", "B"], recommended: 2 }).success).toBe(false);
    expect(questionInputSchema.safeParse({ question: "A?", options: ["A"], recommended: 0 }).success).toBe(false);
  });
});

describe("Tasks", () => {
  it("keeps the chat's tasks and the user's ideas, and tells a chat about an idea once", async () => {
    const { fake, stop } = await start();
    const counts = fake.subscribe("tasks.counts").events as { chats: Record<string, { open: number }> }[];
    await fake.tool("tasks_add", { text: "Write the migration" });
    await fake.tool("tasks_add", { text: "Update the docs", state: "doing" });
    const idea = (await fake.call("tasks.idea", { agentId: "a1", text: "Try a dark logo" })) as { task: Task };
    expect(counts.at(-1)!.chats.a1.open).toBe(3);

    const listed = await fake.tool("tasks_list", {});
    expect(listed.text).toBe("t1 [todo] Write the migration\nt2 [doing] Update the docs\nt3 [idea] Try a dark logo (from the user)");

    await fake.tool("tasks_update", { id: "t2", state: "done" });
    expect(counts.at(-1)!.chats.a1.open).toBe(2);
    const missing = fake.tool("tasks_update", { id: "t9", state: "done" });
    await expect(missing).rejects.toThrow("No task t9");

    const told = (await fake.call("tasks.tell", { agentId: "a1", id: idea.task.id })) as { task: Task };
    expect(told.task.told?.agentId).toBe("a1");
    await fake.call("tasks.tell", { agentId: "a1", id: idea.task.id });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ agentId: "a1", options: { activeTurnBehavior: "queue" } });
    expect(fake.sent[0].text).toContain("Try a dark logo");
    await stop();
  });

  it("tells a chat about an idea once when two devices press at the same moment", async () => {
    const { fake, stop } = await start();
    const { task } = (await fake.call("tasks.idea", { agentId: "a1", text: "Try a dark logo" })) as { task: Task };
    await Promise.all([1, 2].map(() => fake.call("tasks.tell", { agentId: "a1", id: task.id })));
    expect(fake.sent).toHaveLength(1);
    await stop();
  });

  it("lets the user rename an idea, turn it into a task, tick tasks off and take them back", async () => {
    const { fake, stop } = await start();
    const idea = (await fake.call("tasks.idea", { agentId: "a1", text: "Dark logo" })) as { task: Task };
    let edited = (await fake.call("tasks.edit", { agentId: "a1", id: idea.task.id, text: "Try a dark logo" })) as { task: Task };
    expect(edited.task).toMatchObject({ text: "Try a dark logo", state: "idea", edited: null });
    edited = (await fake.call("tasks.edit", { agentId: "a1", id: idea.task.id, state: "todo" })) as { task: Task };
    expect(edited.task.state).toBe("todo");
    for (const state of ["done", "todo", "dropped"] as const) {
      edited = (await fake.call("tasks.edit", { agentId: "a1", id: idea.task.id, state })) as { task: Task };
      expect(edited.task.state).toBe(state);
    }
    const listed = (await fake.call("tasks.list", { agentId: "a1" })) as { tasks: Task[] };
    expect(listed.tasks.map((t) => [t.text, t.state])).toEqual([["Try a dark logo", "dropped"]]);
    await stop();
  });

  it("removes a task and brings it back in its place with Undo, once", async () => {
    const { fake, stop } = await start();
    const counts = fake.subscribe("tasks.counts").events as { chats: Record<string, { open: number }> }[];
    await fake.tool("tasks_add", { text: "First" });
    await fake.tool("tasks_add", { text: "Second" });
    await fake.tool("tasks_add", { text: "Third" });
    const { removal } = (await fake.call("tasks.remove", { agentId: "a1", id: "t2" })) as { removal: { id: string; text: string } };
    expect(removal.text).toBe("Second");
    expect(counts.at(-1)!.chats.a1.open).toBe(2);
    // A chat that still has the id hears that the user removed it.
    await expect(fake.tool("tasks_update", { id: "t2", state: "done" })).rejects.toThrow("The user removed task t2");
    await fake.call("tasks.undo", { agentId: "a1", removalId: removal.id });
    const listed = (await fake.call("tasks.list", { agentId: "a1" })) as { tasks: Task[] };
    expect(listed.tasks.map((t) => t.text)).toEqual(["First", "Second", "Third"]);
    await expect(fake.call("tasks.undo", { agentId: "a1", removalId: removal.id }) as Promise<unknown>).rejects.toThrow("can't be brought back");
    await stop();
  });

  it("keeps the user's edit of a chat's task until the chat has seen it", async () => {
    const { fake, stop } = await start();
    await fake.tool("tasks_add", { text: "Write the migration", state: "doing" });
    const { task } = (await fake.call("tasks.edit", { agentId: "a1", id: "t1", text: "Write the migration for both tables", state: "todo" })) as { task: Task };
    expect(task.edited).toMatchObject({ seen: false });

    // The chat's next update doesn't overwrite it: the result says what the user changed.
    const refused = await fake.tool("tasks_update", { id: "t1", state: "done", text: "Write the migration" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("the user changed this task");
    expect(refused.text).toContain("t1 [todo] Write the migration for both tables");
    let listed = (await fake.call("tasks.list", { agentId: "a1" })) as { tasks: Task[] };
    expect(listed.tasks[0]).toMatchObject({ text: "Write the migration for both tables", state: "todo", edited: { seen: true } });

    // Seen now: the chat's next call goes through and the mark goes.
    const done = await fake.tool("tasks_update", { id: "t1", state: "done" });
    expect(done.isError).toBeFalsy();
    listed = (await fake.call("tasks.list", { agentId: "a1" })) as { tasks: Task[] };
    expect(listed.tasks[0]).toMatchObject({ state: "done", edited: null });

    // tasks_list also counts as seeing it, and names the change.
    await fake.call("tasks.edit", { agentId: "a1", id: "t1", state: "todo" });
    expect((await fake.tool("tasks_list", {})).text).toBe("t1 [todo] Write the migration for both tables (changed by the user)");
    expect((await fake.tool("tasks_update", { id: "t1", state: "doing" })).isError).toBeFalsy();
    await stop();
  });

  it("lists nothing and refuses ideas while Tasks is off", async () => {
    const { fake, stop } = await start();
    await fake.setSettings({ modules: { tasks: { on: false } } });
    expect(await fake.call("tasks.list", { agentId: "a1" })).toEqual({ on: false, tasks: [] });
    await expect(fake.call("tasks.idea", { agentId: "a1", text: "x" }) as Promise<unknown>).rejects.toThrow("Tasks is off");
    await stop();
  });
});
