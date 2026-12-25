// Pins, tasks and questions belong to one chat: the move of what older versions kept per workspace, and a
// chat that continues another one.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import contributeServer from "../index.server";
import type { PinSnapshot } from "../shared/rpc";
import type { Question } from "../shared/questions";
import type { Task } from "../shared/tasks";
import { fakeServer, flush, scratch } from "./fake";

let data: string;
beforeEach(() => {
  process.env.PASEO_HOME = scratch("plaza-home-");
  process.env.PASEO_PINS_DATA_DIR = scratch("plaza-their-pins-");
  data = path.join(process.env.PASEO_HOME, "plugin-data", "plaza");
});

const at = "2026-12-20T10:00:00.000Z";
const file = (part: string, workspaceId: string) => path.join(data, part, `${createHash("sha256").update(workspaceId).digest("hex")}.json`);
const old = (part: string, workspaceId: string, doc: object) => {
  mkdirSync(path.join(data, part), { recursive: true });
  writeFileSync(file(part, workspaceId), JSON.stringify({ workspaceId, ...doc }));
};
const pin = (key: string, more: object = {}) => ({
  key, instanceId: `i-${key}`, title: key, url: `https://${key}.example`, path: null, type: "link", section: null, kept: false, source: "agent",
  createdAt: at, updatedAt: at, attention: null, readAttentionToken: null, consumedNotificationIds: [], ...more,
});
const pinDoc = (pins: object[], more: object = {}) => ({ version: 1, pins, sections: [], removals: [], repo: { digest: null, error: null }, ...more });
const task = (id: string, text: string, agentId: string | null, more: object = {}) => ({
  id, text, state: agentId ? "todo" : "idea", by: agentId ? "agent" : "you", agentId, createdAt: at, updatedAt: at, told: null, edited: null, ...more,
});
const question = (id: string, agentId: string) => ({
  id, agentId, workspaceId: "w1", chat: null, question: `${id}?`, options: ["A", "B"], recommended: 0, askedAt: new Date().toISOString(), answer: null, answeredAt: null,
});

async function start(chats: Record<string, Record<string, unknown> | null>) {
  const fake = fakeServer();
  fake.folders.set("w1", process.env.PASEO_HOME!);
  for (const [id, chat] of Object.entries(chats)) fake.chats.set(id, chat);
  const stop = contributeServer(fake.server as never);
  await flush();
  const questions = fake.subscribe("questions.open").events as { questions: Question[] }[];
  await flush();
  await flush();
  const pins = async (agentId: string) => ((await fake.call("pins.list", { agentId })) as PinSnapshot).pins;
  const tasks = async (agentId: string) => ((await fake.call("tasks.list", { agentId })) as { tasks: Task[] }).tasks;
  return { fake, stop, pins, tasks, keys: async (id: string) => (await pins(id)).map((p) => p.key), texts: async (id: string) => (await tasks(id)).map((t) => t.text), asked: () => questions.at(-1)!.questions.map((q) => [q.id, q.agentId]) };
}

describe("two chats in one workspace", () => {
  it("each have their own pins, tasks and ideas, also under the same key and id", async () => {
    const { fake, stop, pins, texts } = await start({});
    for (const id of ["a1", "a2"]) {
      await fake.tool("pins_upsert", { key: "preview", title: `Preview ${id}`, url: `https://${id}.example` }, { id });
      await fake.tool("tasks_add", { text: `Step of ${id}` }, { id });
      await fake.call("tasks.idea", { agentId: id, text: `Idea for ${id}` });
    }
    for (const id of ["a1", "a2"]) {
      expect((await pins(id)).map((p) => p.title)).toEqual([`Preview ${id}`]);
      expect(await texts(id)).toEqual([`Step of ${id}`, `Idea for ${id}`]);
      expect((await fake.tool("tasks_list", {}, { id })).text).toBe(`t1 [todo] Step of ${id}\nt2 [idea] Idea for ${id} (from the user)`);
    }
    await fake.tool("tasks_update", { id: "t1", state: "done" }, { id: "a2" });
    await fake.tool("pins_remove", { key: "preview" }, { id: "a2" });
    expect(await pins("a1")).toHaveLength(1);
    expect((fake.subscribe("tasks.counts").events.at(-1) as { chats: Record<string, { open: number }> }).chats).toMatchObject({ a1: { open: 2 }, a2: { open: 1 } });
    await stop();
  });

  it("both show the pins of the project's own file", async () => {
    const root = scratch("plaza-repo-");
    mkdirSync(path.join(root, ".paseo"));
    writeFileSync(path.join(root, ".paseo", "pins.json"), JSON.stringify({ version: 1, pins: [{ key: "docs", title: "Docs", url: "https://docs.example" }] }));
    const { fake, stop, pins } = await start({ a1: { workspaceId: "w1" }, a2: { workspaceId: "w1" } });
    fake.folders.set("w1", root);
    await fake.tool("pins_upsert", { key: "own", title: "Own", url: "https://own.example" });
    expect((await pins("a1")).map((p) => [p.key, p.source])).toEqual([["docs", "repo"], ["own", "agent"]]);
    expect((await pins("a2")).map((p) => [p.key, p.source])).toEqual([["docs", "repo"]]);
    await stop();
  });
});

describe("what was stored per workspace", () => {
  it("goes to its chat, and to the chat with the most Plaza data when it has none", async () => {
    old("pins", "w1", pinDoc([pin("pr", { section: "review", kept: true }), pin("preview")], {
      sections: [{ key: "review", title: "To review", source: "agent" }],
      removals: [{ id: "r1", pin: pin("gone"), index: 0, used: false }],
    }));
    old("tasks", "w1", {
      next: 6,
      tasks: [task("t1", "Lead 1", "a1"), task("t2", "Worker 1", "a2"), task("t3", "Worker 2", "a2", { state: "done" }), task("t5", "Dark logo", null)],
      removals: [{ id: "t4-1", task: task("t4", "Removed", "a1"), index: 1, used: false }],
    });
    old("questions", "w1", { questions: [question("q1", "a1"), question("q2", "a2")] });
    const before = Object.fromEntries(["pins", "tasks", "questions"].map((part) => [part, readFileSync(file(part, "w1"), "utf8")]));
    const chats = { a1: { workspaceId: "w1" }, a2: { workspaceId: "w1", labels: { "paseo.parent-agent-id": "a1" } } };
    let plaza = await start(chats);
    await vi.waitFor(async () => {
      expect(await plaza.keys("a2")).toEqual(["pr", "preview"]);
      expect(await plaza.texts("a1")).toEqual(["Lead 1"]);
      expect(plaza.asked()).toHaveLength(2);
    });
    expect(await plaza.keys("a1")).toEqual([]);
    expect((await plaza.pins("a2"))[0]).toMatchObject({ kept: true, section: "review" });
    expect((await plaza.tasks("a1")).map((t) => [t.id, t.text])).toEqual([["t1", "Lead 1"]]);
    expect((await plaza.tasks("a2")).map((t) => [t.id, t.text])).toEqual([["t2", "Worker 1"], ["t3", "Worker 2"], ["t5", "Dark logo"]]);
    expect(plaza.asked()).toEqual([["q1", "a1"], ["q2", "a2"]]);
    // A removal can still be undone, and the next id is a new one.
    await plaza.fake.call("tasks.undo", { agentId: "a1", removalId: "t4-1" });
    expect(await plaza.texts("a1")).toEqual(["Lead 1", "Removed"]);
    expect((await plaza.fake.call("pins.undo", { agentId: "a2", removalId: "r1" }) as PinSnapshot).pins.map((p) => p.key)).toContain("gone");
    expect((await plaza.fake.tool("tasks_add", { text: "New" })).text).toContain("t6 ");
    await plaza.fake.tool("pins_remove", { key: "preview" }, { id: "a2" });
    await plaza.stop();

    // The old files are the backup, and a restart moves nothing again.
    for (const part of ["pins", "tasks", "questions"]) expect(readFileSync(file(part, "w1"), "utf8")).toBe(before[part]);
    plaza = await start(chats);
    expect(await plaza.keys("a2")).toEqual(["gone", "pr"]);
    expect(await plaza.texts("a1")).toEqual(["Lead 1", "Removed", "New"]);
    await plaza.stop();
  });

  it("goes to the oldest chat no other chat started when none has data, and to an archived one when no other is left", async () => {
    old("pins", "w1", pinDoc([pin("a")]));
    old("pins", "w2", pinDoc([pin("b")]));
    const { stop, keys } = await start({
      child: { workspaceId: "w1", createdAt: "2026-01-01T00:00:00Z", labels: { "paseo.parent-agent-id": "x" } },
      archived: { workspaceId: "w1", createdAt: "2026-01-01T00:00:00Z", archivedAt: at },
      newer: { workspaceId: "w1", createdAt: "2026-03-01T00:00:00Z" },
      older: { workspaceId: "w1", createdAt: "2026-02-01T00:00:00Z" },
      last: { workspaceId: "w2", archivedAt: at },
    });
    await vi.waitFor(async () => expect([await keys("older"), await keys("newer"), await keys("child"), await keys("archived"), await keys("last")]).toEqual([["a"], [], [], [], ["b"]]));
    await stop();
  });

  it("stays in the old file when the workspace has no chat left, and an unreadable file stops nothing", async () => {
    old("pins", "w1", pinDoc([pin("a")]));
    old("tasks", "w1", { next: 3, tasks: [task("t1", "Its own", "gone"), task("t2", "Idea", null)] });
    old("pins", "w2", pinDoc([pin("b")]));
    old("pins", "w3", { nonsense: true });
    const { stop, keys, texts } = await start({ a2: { workspaceId: "w2" } });
    await vi.waitFor(async () => {
      expect(await keys("a2")).toEqual(["b"]);
      expect(await texts("gone")).toEqual(["Its own"]);
    });
    const read = () => JSON.parse(readFileSync(path.join(data, "per-chat.json"), "utf8")) as { moved: Record<string, { main: string | null }> };
    await vi.waitFor(() => expect(read().moved[`pins/${path.basename(file("pins", "w1"))}`]?.main).toBeNull());
    const record = read();
    expect(record.moved[`pins/${path.basename(file("pins", "w3"))}`]).toBeUndefined();
    expect(readdirSync(path.join(data, "pins"))).toHaveLength(3);
    await stop();
  });

  it("is tried again when Paseo couldn't list the chats, and joins what the chat made meanwhile", async () => {
    old("pins", "w1", pinDoc([pin("preview")]));
    old("tasks", "w1", { next: 2, tasks: [task("t1", "Before", "a1")] });
    const fake = fakeServer();
    fake.folders.set("w1", process.env.PASEO_HOME!);
    fake.paseo.agents.list = async () => {
      throw new Error("not ready");
    };
    let stop = contributeServer(fake.server as never);
    await flush();
    await fake.tool("pins_upsert", { key: "preview", title: "Newer", url: "https://new.example" });
    await fake.tool("tasks_add", { text: "After" });
    await stop();
    const again = await start({ a1: { workspaceId: "w1" } });
    await vi.waitFor(async () => {
      expect((await again.pins("a1")).map((p) => [p.key, p.title])).toEqual([["preview", "Newer"], ["preview-2", "preview"]]);
      expect((await again.tasks("a1")).map((t) => [t.id, t.text])).toEqual([["t1", "After"], ["t2", "Before"]]);
    });
    await again.stop();
  });
});

describe("a chat that continues another one", () => {
  const fill = async (fake: ReturnType<typeof fakeServer>) => {
    await fake.tool("pins_upsert", { key: "preview", title: "Preview", url: "https://p.example" });
    await fake.tool("tasks_add", { text: "Step" });
    await fake.tool("question_ask", { question: "A or B?", options: ["A", "B"], recommended: 0 });
  };
  const archive = (fake: ReturnType<typeof fakeServer>, id: string) => {
    fake.chats.set(id, { workspaceId: "w1", archivedAt: at });
    return fake.fire("agent.archive.after", { agent: { id, workspaceId: "w1" } });
  };
  const open = async (fake: ReturnType<typeof fakeServer>, id: string, from?: string) => {
    await fake.open({ agentId: id, labels: from ? { "plaza.continues": from } : {} });
    await flush();
  };

  it("takes its pins, tasks and open questions once the old chat is archived, not before", async () => {
    const { fake, stop, keys, texts, asked } = await start({});
    await fill(fake);
    await open(fake, "b1", "a1");
    expect([await keys("a1"), await keys("b1")]).toEqual([["preview"], []]);
    await archive(fake, "a1");
    await vi.waitFor(async () => {
      expect([await keys("a1"), await keys("b1"), await texts("b1")]).toEqual([[], ["preview"], ["Step"]]);
      expect(asked()).toEqual([[expect.any(String), "b1"]]);
    });
    await fake.call("questions.answer", { agentId: "b1", id: asked()[0][0], choice: 1 });
    expect(fake.sent.at(-1)).toMatchObject({ agentId: "b1", text: 'Answer to your question "A or B?": B' });
    await stop();
  });

  it("takes them when the old chat was archived first", async () => {
    const { fake, stop, keys, asked } = await start({});
    await fill(fake);
    await archive(fake, "a1");
    expect(asked()).toEqual([]);
    await open(fake, "b1", "a1");
    await vi.waitFor(async () => {
      expect(await keys("b1")).toEqual(["preview"]);
      expect(asked()).toEqual([[expect.any(String), "b1"]]);
    });
    await stop();
  });

  it("takes them when the record of who took what is damaged, and nothing removed since the old move comes back", async () => {
    old("pins", "w1", pinDoc([pin("a"), pin("b")]));
    old("tasks", "w1", { next: 3, tasks: [task("t1", "One", "a1"), task("t2", "Two", "a1")] });
    let plaza = await start({ a1: { workspaceId: "w1" } });
    await vi.waitFor(async () => expect([await plaza.keys("a1"), await plaza.texts("a1")]).toEqual([["a", "b"], ["One", "Two"]]));
    await plaza.fake.tool("pins_remove", { key: "a" });
    await plaza.fake.call("tasks.remove", { agentId: "a1", id: "t1" });
    await plaza.stop();
    const record = path.join(data, "per-chat.json");
    writeFileSync(record, "");

    plaza = await start({ a1: { workspaceId: "w1" } });
    await vi.waitFor(() => expect(Object.keys(JSON.parse(readFileSync(record, "utf8")).moved)).toHaveLength(2));
    expect([await plaza.keys("a1"), await plaza.texts("a1")]).toEqual([["b"], ["Two"]]);
    expect(readdirSync(data).filter((f) => f.startsWith("per-chat.json.broken-"))).toHaveLength(1);
    await archive(plaza.fake, "a1");
    await open(plaza.fake, "b1", "a1");
    await vi.waitFor(async () => expect([await plaza.keys("b1"), await plaza.texts("b1")]).toEqual([["b"], ["Two"]]));
    await plaza.stop();
    // Nor at the start after that.
    plaza = await start({ a1: { workspaceId: "w1", archivedAt: at }, b1: { workspaceId: "w1" } });
    expect([await plaza.keys("a1"), await plaza.keys("b1")]).toEqual([[], ["b"]]);
    await plaza.stop();
  });

  it("leaves the old chat its things when the new one was set aside, and gives them to the next", async () => {
    const { fake, stop, keys } = await start({});
    await fill(fake);
    await open(fake, "b1", "a1");
    await archive(fake, "b1");
    expect(await keys("a1")).toEqual(["preview"]);
    await open(fake, "b2", "a1");
    await archive(fake, "a1");
    expect([await keys("b1"), await keys("b2")]).toEqual([[], ["preview"]]);
    await stop();
  });

  it("is the only way a new chat gets anything: one the user starts is empty", async () => {
    const { fake, stop, keys, texts } = await start({});
    await fill(fake);
    await open(fake, "b1");
    await archive(fake, "a1");
    expect([await keys("b1"), await texts("b1")]).toEqual([[], []]);
    await stop();
  });
});
