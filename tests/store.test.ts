import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import contributeServer from "../index.server";
import { PinStore } from "../server/pins/store";
import { createPinTools } from "../server/pins/tools";
import { TaskService } from "../server/tasks/service";
import { fakeServer, flush, scratch } from "./fake";

function store(options: { root?: string; repoPins?: boolean } = {}) {
  const changes: { agentId: string; count: number }[] = [];
  let repo = options.repoPins ?? true;
  const s = new PinStore({
    directory: scratch("wb-store-"),
    workspaceRoot: options.root ? async () => options.root! : undefined,
    repoPins: () => repo,
    onChange: (agentId, counts) => changes.push({ agentId, count: counts.count }),
  });
  return { s, changes, setRepo: (v: boolean) => (repo = v) };
}

describe("pins store", () => {
  it("keeps links and files, groups them in sections and reports counts", async () => {
    const { s, changes } = store();
    await s.apply("a1", {
      sections: { upsert: [{ key: "review", title: "To review" }] },
      upsert: [
        { key: "preview", title: "Preview", url: "https://example.com/preview" },
        { key: "pr", title: "Pull request", url: "https://github.com/o/r/pull/1", type: "review", section: "review" },
        { key: "report", title: "Report", path: "docs/report.md" },
      ],
    });
    const view = await s.snapshot("a1");
    expect(view.pins.map((p) => [p.key, p.type, p.section])).toEqual([
      ["preview", "link", null],
      ["pr", "review", "review"],
      ["report", "artifact", null],
    ]);
    expect(changes.at(-1)).toEqual({ agentId: "a1", count: 3 });
    expect((await s.upsert("a1", { key: "preview", title: "Preview", url: "https://example.com/preview" })).status).toBe("unchanged");
  });

  it("refuses a pin with both or neither of url and path", async () => {
    const { s } = store();
    await expect(s.upsert("a1", { key: "x", title: "X" } as never)).rejects.toThrow();
    await expect(s.upsert("a1", { key: "x", title: "X", url: "https://a.b", path: "a" } as never)).rejects.toThrow();
    await expect(s.upsert("a1", { key: "x", title: "X", path: "../secret" } as never)).rejects.toThrow();
  });

  it("protects kept pins from chats, and lets the user remove and bring back the others", async () => {
    const { s } = store();
    const created = await s.upsert("a1", { key: "a", title: "A", url: "https://a.example" });
    await s.upsert("a1", { key: "b", title: "B", url: "https://b.example" });
    await s.setKept("a1", "a", created.pin.instanceId, true);
    await expect(s.apply("a1", { remove: ["a", "b"] })).rejects.toThrow(/kept/);
    expect((await s.snapshot("a1")).pins).toHaveLength(2);

    const b = (await s.snapshot("a1")).pins.find((p) => p.key === "b")!;
    const removed = await s.removeByUser("a1", "b", b.instanceId, "req-1");
    expect(removed.pins.map((p) => p.key)).toEqual(["a"]);
    const back = await s.undoRemove("a1", removed.removal!.id);
    expect(back.pins.map((p) => p.key)).toEqual(["a", "b"]);
    await expect(s.undoRemove("a1", removed.removal!.id)).rejects.toThrow();
  });

  it("flags an update with its reason only on existing pins, once per id", async () => {
    const { s } = store();
    await s.upsert("a1", { key: "a", title: "A", url: "https://a.example", notify: { id: "n1", reason: "new" } });
    expect((await s.snapshot("a1")).unreadCount).toBe(0);
    await s.upsert("a1", { key: "a", title: "A", url: "https://a.example/v2", notify: { id: "n2", reason: "Version 2 is up" } });
    const view = await s.snapshot("a1");
    expect(view.unreadCount).toBe(1);
    expect(view.pins[0].attention?.reason).toBe("Version 2 is up");
    const read = await s.markRead("a1", [{ key: "a", token: view.pins[0].attention!.token }]);
    expect(read.unreadCount).toBe(0);
  });

  it("shows pins from the project's .paseo/pins.json, read only, and hides them when that setting is off", async () => {
    const root = scratch("wb-repo-");
    mkdirSync(path.join(root, ".paseo"));
    writeFileSync(
      path.join(root, ".paseo", "pins.json"),
      JSON.stringify({ version: 1, sections: [{ key: "guides", title: "Guides" }], pins: [{ key: "docs", title: "Docs", url: "https://docs.example", type: "docs", section: "guides" }] }),
    );
    const { s, setRepo } = store({ root });
    const view = await s.snapshot("a1");
    expect(view.pins.map((p) => [p.key, p.source])).toEqual([["docs", "repo"]]);
    await expect(s.remove("a1", "docs")).rejects.toThrow(/pins\.json/);
    setRepo(false);
    expect((await s.snapshot("a1")).pins).toEqual([]);
  });

  it("saves the chat's own pin while the project's folder is unknown, and keeps the project's pins", async () => {
    let root: string | null = scratch("wb-repo-");
    mkdirSync(path.join(root, ".paseo"));
    writeFileSync(path.join(root, ".paseo", "pins.json"), JSON.stringify({ version: 1, pins: [{ key: "docs", title: "Docs", url: "https://docs.example" }] }));
    const s = new PinStore({ directory: scratch("wb-store-"), workspaceRoot: async () => root });
    await s.snapshot("a1");
    root = null;
    await s.upsert("a1", { key: "preview", title: "Preview", url: "https://example.com/preview" });
    const view = await s.snapshot("a1");
    expect(view.pins.map((p) => p.key).sort()).toEqual(["docs", "preview"]);
    expect(view.repoError).toBeNull();
  });

  it("pauses changes and says why when .paseo/pins.json is broken", async () => {
    const root = scratch("wb-repo-");
    mkdirSync(path.join(root, ".paseo"));
    writeFileSync(path.join(root, ".paseo", "pins.json"), "{ nope");
    const { s } = store({ root });
    expect((await s.snapshot("a1")).repoError).toMatch(/not valid JSON/);
    await expect(s.upsert("a1", { key: "a", title: "A", url: "https://a.example" })).rejects.toThrow(/wait/);
  });
});

describe("a damaged file", () => {
  it.each(["", '{"version": 2, "pins": ['])("holding %j doesn't lock a chat out, and is kept", async (text) => {
    const directory = scratch("plaza-damaged-");
    const pins = new PinStore({ directory: path.join(directory, "pins") });
    const tasks = new TaskService(path.join(directory, "tasks"), () => {});
    await pins.upsert("a1", { key: "old", title: "Old", url: "https://example.com/old" });
    await tasks.add("a1", "Old", "todo", "agent");
    const files = (part: string) => readdirSync(path.join(directory, part));
    for (const part of ["pins", "tasks"]) writeFileSync(path.join(directory, part, files(part)[0]!), text);

    expect(await tasks.list("a1")).toEqual([]);
    expect(files("tasks")).toHaveLength(1);
    await pins.upsert("a1", { key: "new", title: "New", url: "https://example.com/new" });
    await tasks.add("a1", "New", "todo", "agent");
    expect((await pins.snapshot("a1")).pins.map((p) => p.key)).toEqual(["new"]);
    expect((await tasks.list("a1")).map((t) => t.text)).toEqual(["New"]);
    for (const part of ["pins", "tasks"]) expect(files(part).filter((f) => f.includes(".broken-"))).toHaveLength(1);
  });

  it("is not one that a newer version wrote: that stays as it is", async () => {
    const directory = scratch("plaza-newer-");
    const pins = new PinStore({ directory });
    await pins.upsert("a1", { key: "old", title: "Old", url: "https://example.com/old" });
    writeFileSync(path.join(directory, readdirSync(directory)[0]!), '{"version": 3}');
    await expect(pins.upsert("a1", { key: "new", title: "New", url: "https://example.com/new" })).rejects.toThrow();
    expect(readdirSync(directory)).toHaveLength(1);
  });
});

it("counts a task that is added while the stored lists are read", async () => {
  const directory = scratch("plaza-counts-");
  const before = new TaskService(directory, () => {});
  await before.add("a1", "First", "todo", "agent");
  const tasks = new TaskService(directory, () => {});
  // The read is held open until the second task is saved.
  const store = (tasks as unknown as { store: { all(): Promise<unknown[]> } }).store;
  const all = store.all.bind(store);
  store.all = async () => {
    const docs = await all();
    await tasks.add("a1", "Second", "todo", "agent");
    return docs;
  };
  await tasks.load();
  expect(tasks.allCounts().a1?.open).toBe(2);
});

it("counts a pin that is saved while the stored ones are counted", async () => {
  process.env.PASEO_HOME = scratch("plaza-home-");
  process.env.PASEO_PINS_DATA_DIR = scratch("plaza-their-pins-");
  const fake = fakeServer();
  fake.folders.set("w1", scratch("plaza-folder-"));
  const stop = contributeServer(fake.server as never);
  await flush();
  const pin = (key: string) => fake.tool("pins_upsert", { key, title: key, url: `https://example.com/${key}` });
  await pin("first");
  const events = fake.subscribe("pins.counts").events as { chats: Record<string, { count: number }> }[];
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  const allCounts = PinStore.prototype.allCounts;
  const spy = vi.spyOn(PinStore.prototype, "allCounts").mockImplementationOnce(async function (this: PinStore) {
    const read = await allCounts.call(this);
    await held;
    return read;
  });
  await fake.setSettings({ modules: { pins: { repoPins: false } } });
  await pin("second");
  go();
  await flush();
  expect(spy).toHaveBeenCalled();
  expect(events.at(-1)!.chats.a1?.count).toBe(2);
  spy.mockRestore();
  await stop();
});

describe("what the pin tools return to a chat", () => {
  it("is the pin it changed, or the list, with what the next call needs and nothing else", async () => {
    const { s } = store();
    const tools = Object.fromEntries(createPinTools(s, () => true).map((tool) => [tool.name, tool]));
    const run = async (name: string, input: unknown) => (await tools[name]!.execute(input as never, { agent: { id: "a1" } } as never)) as { structuredContent: Record<string, never> };
    const pin = (key: string) => ({ key, title: key, url: `https://example.com/${key}` });
    await run("pins_upsert", pin("first"));
    const one = (await run("pins_upsert", { ...pin("second"), section: null })).structuredContent;
    expect(one).toEqual({ status: "created", notified: false, pin: { ...pin("second"), instanceId: expect.any(String), type: "link", section: null, kept: false, source: "agent" } });
    const { instanceId } = one.pin as { instanceId: string };
    // A pin remembers only its last used notify ids, and those still stay quiet.
    for (let i = 1; i <= 25; i++) await run("pins_apply", { notify: [{ key: "second", instanceId, id: `round-${i}`, reason: "Changed", expectedUrl: "https://example.com/second" }] });
    expect((await s.document("a1")).pins[1]!.consumedNotificationIds).toHaveLength(20);
    expect((await run("pins_upsert", { ...pin("second"), notify: { id: "round-25", reason: "Changed" } })).structuredContent).toMatchObject({ status: "unchanged" });
    const list = (await run("pins_list", {})).structuredContent as unknown as { pins: object[] };
    expect(list.pins.map((p) => Object.keys(p).join())).toEqual(Array(2).fill("key,instanceId,title,url,type,section,kept,source"));
    expect((await run("pins_remove", { key: "first" })).structuredContent).toEqual({ status: "removed", key: "first" });
  });
});
