// How a question ends without an answer, and answers in awkward moments.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { QuestionService } from "../server/questions/service";
import contributeServer from "../index.server";
import { fakeServer, flush, scratch } from "./fake";

const HOUR = 60 * 60 * 1000;
const input = { question: "Postgres or SQLite?", options: ["Postgres", "SQLite"], recommended: 1 };
const chat = { id: "a1", workspaceId: "w1", title: "Fix login" };

function setup() {
  const fake = fakeServer();
  const directory = scratch("plaza-questions-");
  let at = Date.parse("2026-12-20T10:00:00Z");
  const open = () => new QuestionService(directory, () => {}, () => new Date(at).toISOString());
  const stored = () => JSON.parse(readFileSync(path.join(directory, readdirSync(directory)[0]), "utf8")).questions;
  return { fake, api: fake.paseo as never, directory, open, stored, later: (hours: number) => (at += hours * HOUR) };
}

describe("a question nobody answers", () => {
  it("closes as gone on with its pick after a day without a turn, and sends the chat nothing", async () => {
    const { fake, api, open, stored, later } = setup();
    const s = open();
    await s.ask(chat, input);
    later(23);
    await s.sweep(api);
    expect(s.waiting()).toHaveLength(1);
    // A turn starts the day again.
    await s.touch("a1");
    later(23);
    await s.sweep(api);
    expect(s.waiting()).toHaveLength(1);
    later(1);
    await s.sweep(api);
    expect(s.waiting()).toEqual([]);
    expect(stored()[0]).toMatchObject({ expired: true, skipped: false, answer: null });
    expect(fake.sent).toEqual([]);
    // A late tap from a screen that still shows it sends nothing, and says so.
    await expect(s.answer(api, "a1", stored()[0].id, { choice: 0 })).rejects.toThrow("This question was already closed.");
    expect(fake.sent).toEqual([]);
  });

  it("stays while its chat runs, was written to in the last day, or can't be read", async () => {
    const { fake, api, open, later } = setup();
    const s = open();
    await s.ask(chat, input);
    later(48);
    fake.chats.set("a1", { status: "running" });
    await s.sweep(api);
    fake.chats.set("a1", { lastUserMessageAt: "2026-12-22T09:00:00Z" });
    await s.sweep(api);
    await s.sweep({ agents: { ref: () => ({ refresh: async () => { throw new Error("offline"); } }) } } as never);
    expect(s.waiting()).toHaveLength(1);
  });

  it("goes at once when its chat was deleted or archived while Plaza was off", async () => {
    const { fake, api, open } = setup();
    const s = open();
    await s.ask(chat, input);
    await s.ask({ ...chat, id: "a2" }, input);
    await s.ask({ ...chat, id: "a3" }, input);
    fake.chats.set("a1", null);
    fake.chats.set("a2", { archivedAt: "2026-12-20T10:00:00Z" });
    await s.sweep(api);
    expect(s.waiting().map((q) => q.agentId)).toEqual(["a3"]);
  });

  it("loads files from before these fields, and clears an old one by itself after a restart", async () => {
    const { api, directory, open, stored, later } = setup();
    await open().ask(chat, input);
    const file = path.join(directory, readdirSync(directory)[0]);
    const { skipped, discarded, told, expired, activeAt, custom, ...old } = stored()[0];
    writeFileSync(file, JSON.stringify({ agentId: "a1", questions: [old] }));
    const s = open();
    await s.load();
    expect(s.waiting()).toMatchObject([{ id: old.id, skipped: false, discarded: false, expired: false }]);
    later(48);
    const stop = s.start(() => api);
    await expect.poll(() => s.waiting()).toEqual([]);
    stop();
  });
});

describe("a question of an archived chat", () => {
  it("waits again once the chat runs again, unless a day went by without activity", async () => {
    const { fake, api, open, later } = setup();
    const s = open();
    await s.ask(chat, { ...input, question: "An old one?" });
    later(47);
    const { id } = await s.ask(chat, input);
    later(1);
    await s.forget("a1");
    expect(s.waiting()).toEqual([]);
    await s.reopen("a1");
    expect(s.waiting().map((q) => q.id)).toEqual([id]);
    await s.answer(api, "a1", id, { choice: 0 });
    expect(fake.sent).toHaveLength(1);
  });

  it("comes back with the first turn after it, through the plugin", async () => {
    process.env.PASEO_HOME = scratch("plaza-home-");
    process.env.PASEO_PINS_DATA_DIR = scratch("plaza-their-pins-");
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const events = fake.subscribe("questions.open").events as { questions: unknown[] }[];
    await fake.tool("question_ask", input);
    const agent = { id: "a1", workspaceId: "w1" };
    await fake.fire("agent.archive.after", { agent });
    expect(events.at(-1)!.questions).toHaveLength(0);
    await fake.fire("agent.turn.before", { agent, turnId: "t2" });
    expect(events.at(-1)!.questions).toHaveLength(1);
    await stop();
  });
});

describe("an answer", () => {
  it("is sent once when two devices answer at the same moment: the first one counts", async () => {
    const { fake, api, open, stored } = setup();
    const s = open();
    const { id } = await s.ask(chat, input);
    const replies = await Promise.allSettled([s.answer(api, "a1", id, { choice: 0 }), s.answer(api, "a1", id, { choice: 0 }), s.answer(api, "a1", id, { choice: 1 }), s.skip(api, "a1", id)]);
    // The same answer again is fine; another one is told that it didn't count.
    expect(replies.map((r) => (r.status === "rejected" ? r.reason.message : "ok"))).toEqual(["ok", "ok", "This question was already closed.", "This question was already closed."]);
    expect(fake.sent.map((m) => m.text)).toEqual(['Answer to your question "Postgres or SQLite?": Postgres']);
    expect(stored()[0]).toMatchObject({ answer: 0, skipped: false });
  });

  it("leaves the question open when sending fails, so it can be sent again", async () => {
    const { fake, api, open } = setup();
    const s = open();
    const { id } = await s.ask(chat, input);
    const broken = { agents: { ref: () => ({ refresh: async () => ({ agent: { status: "closed" } }), send: async () => { throw new Error("no"); } }) } } as never;
    await expect(s.answer(broken, "a1", id, { choice: 0 })).rejects.toThrow("no");
    expect(s.waiting()).toHaveLength(1);
    await s.answer(api, "a1", id, { choice: 0 });
    expect(fake.sent).toHaveLength(1);
  });

  it("reaches a closed chat, also after a restart, and says so when the chat is archived or gone", async () => {
    const { fake, api, open } = setup();
    const { id } = await open().ask(chat, input);
    const other = await open().ask({ ...chat, id: "a2" }, input);
    const s = open();
    await s.load();
    fake.chats.set("a1", { status: "closed" });
    await s.answer(api, "a1", id, { choice: 0 });
    expect(fake.sent).toHaveLength(1);
    fake.chats.set("a2", { archivedAt: "2026-12-20T10:00:00Z" });
    await expect(s.answer(api, "a2", other.id, { choice: 0 })).rejects.toThrow("The chat that asked is gone.");
    expect(fake.sent).toHaveLength(1);
    expect(s.waiting()).toEqual([]);
  });

  it("closes only its own question when a chat asked several", async () => {
    const { api, open } = setup();
    const s = open();
    const first = await s.ask(chat, input);
    const second = await s.ask(chat, { ...input, question: "Ship today?" });
    await s.answer(api, "a1", first.id, { choice: 0 });
    expect(s.waiting().map((q) => q.id)).toEqual([second.id]);
  });
});

describe("a discard", () => {
  const LINE = 'The user discarded your question "Postgres or SQLite?": no answer needed. Don\'t ask it again; carry on.';

  it("closes the question and sends nothing, also when Paseo can't reach the chat, and is still told after a restart", async () => {
    const { fake, open, stored } = setup();
    const { id } = await open().ask(chat, input);
    const s = open();
    await s.load();
    await s.discard("a1", id);
    expect(s.waiting()).toEqual([]);
    expect(stored()[0]).toMatchObject({ discarded: true, skipped: false, answer: null, answeredAt: expect.any(String) });
    const next = open();
    await next.load();
    expect(next.waiting()).toEqual([]);
    expect(await next.news("a1")).toBe(LINE);
    expect(await next.news("a1")).toBeNull();
    expect(fake.sent).toEqual([]);
  });

  it("settles once while another device answers: the first one counts", async () => {
    const { fake, api, open, stored } = setup();
    const s = open();
    const first = await s.ask(chat, input);
    await Promise.allSettled([s.discard("a1", first.id), s.answer(api, "a1", first.id, { choice: 0 })]);
    expect(fake.sent).toEqual([]);
    expect(stored()[0]).toMatchObject({ discarded: true, answer: null });
    const second = await s.ask(chat, input);
    await Promise.allSettled([s.answer(api, "a1", second.id, { choice: 0 }), s.discard("a1", second.id)]);
    expect(fake.sent).toHaveLength(1);
    expect(stored()[1]).toMatchObject({ discarded: false, answer: 0 });
  });

  it("goes along to the chat that continues this one, unless it was told", async () => {
    const { open } = setup();
    const s = open();
    const told = await s.ask(chat, { ...input, question: "Ship today?" });
    await s.discard("a1", told.id);
    await s.news("a1");
    const { id } = await s.ask(chat, input);
    await s.discard("a1", id);
    await s.handOver("a1", "b1");
    expect(s.waiting()).toEqual([]);
    expect(await s.news("a1")).toBeNull();
    expect(await s.news("b1")).toBe(LINE);
  });

  it("is kept until the chat heard of it, however many questions close after it", async () => {
    const { api, open } = setup();
    const s = open();
    await s.discard("a1", (await s.ask(chat, input)).id);
    for (let i = 0; i < 21; i++) await s.skip(api, "a1", (await s.ask(chat, { ...input, question: `Question ${i}?` })).id);
    expect(await s.news("a1")).toBe(LINE);
  });
});
