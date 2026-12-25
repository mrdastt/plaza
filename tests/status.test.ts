import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { StatusService } from "../server/status/service";
import { earlierLines, latest, type StatusEntry, statusEntrySchema } from "../shared/status";
import { scratch } from "./fake";

type Chat = { status?: string; archivedAt?: string; waitingOn?: number; backgroundWork?: { count: number; runningCount?: number } };

// Fake host: keeps the metadata Plaza writes, the `plaza.status` other plugins read, and counts the writes.
function service() {
  const chatMeta = new Map<string, Record<string, unknown>>();
  const workspaceMeta = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  /** Each chat as Paseo has it: idle when not here, null when it is gone, "down" when Paseo can't say. */
  const chats = new Map<string, Chat | null | "down">();
  /** Runs while Paseo is asked about a chat. */
  const during: { refresh?: (id: string) => Promise<void> | void; write?: () => Promise<void> } = {};
  const setIn = (all: Map<string, Record<string, unknown>>, id: string) => async (patch: Record<string, unknown>) => {
    await during.write?.();
    writes.push(id);
    all.set(id, { ...all.get(id), ...patch });
  };
  const api = {
    workspaces: { ref: (id: string) => ({ setMetadata: setIn(workspaceMeta, id), refresh: async () => ({ metadata: workspaceMeta.get(id) }) }) },
    agents: {
      ref: (id: string) => ({
        setMetadata: setIn(chatMeta, id),
        refresh: async () => {
          await during.refresh?.(id);
          const chat = chats.get(id);
          if (chat === "down") throw new Error("not connected");
          return chat === null ? null : { agent: { status: "idle", archivedAt: null, metadata: chatMeta.get(id), ...chat } };
        },
      }),
    },
  };
  let tick = 0;
  const directory = scratch("plaza-status-");
  /** A new service on the same files, as after a reload. */
  const restart = () => new StatusService(directory, () => api as never, () => {}, () => `2026-12-18T10:00:${String(tick++).padStart(2, "0")}Z`);
  const s = restart();
  const chat = { id: "a1", workspaceId: "w1", title: "Lead" };
  const entry = () => s.all().w1?.find((e) => e.agentId === "a1");
  const meta = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return (chatMeta.get("a1")?.["plaza.status"] as { state: string; text: string } | undefined) ?? null;
  };
  /** What metadata says of a chat or a workspace. */
  const state = (id: string) => ((chatMeta.get(id) ?? workspaceMeta.get(id))?.["plaza.status"] as { state: string } | null | undefined)?.state ?? null;
  return { s, chat, entry, meta, chats, directory, restart, writes, during, state };
}

describe("status across turns", () => {
  it("shows a stopped status as working during the next turn, and stops it again if that turn ends without a status", async () => {
    const { s, chat, entry, meta } = service();
    await s.set(chat, { text: "Fixing the login" });
    await s.turnEnded("a1", "w1", "t1");
    expect(entry()?.state).toBe("stopped");

    await s.turnStarted("a1", "w1", "t2");
    expect(entry()).toMatchObject({ state: "working", text: "Fixing the login", resumedIn: "t2" });
    expect(await meta()).toMatchObject({ state: "working", text: "Fixing the login" });

    await s.turnEnded("a1", "w1", "t2");
    expect(entry()?.state).toBe("stopped");
    expect(entry()?.resumedIn).toBeUndefined();
    expect(await meta()).toMatchObject({ state: "stopped" });
  });

  it("ignores the end of an older turn that arrives after the next one started", async () => {
    const { s, chat, entry } = service();
    await s.set(chat, { text: "Fixing the login" });
    await s.turnEnded("a1", "w1", "t1");
    await s.turnStarted("a1", "w1", "t2");
    await s.turnEnded("a1", "w1", "t1");
    expect(entry()?.state).toBe("working");
  });

  it("a new status in the resumed turn replaces the old line and starts afresh", async () => {
    const { s, chat, entry } = service();
    await s.set(chat, { text: "Fixing the login" });
    await s.turnEnded("a1", "w1", "t1");
    await s.turnStarted("a1", "w1", "t2");
    await s.set(chat, { text: "Running the tests" });
    expect(entry()).toMatchObject({ state: "working", text: "Running the tests", history: [] });
    expect(entry()?.resumedIn).toBeUndefined();
    await s.turnEnded("a1", "w1", "t2");
    expect(entry()?.state).toBe("stopped");
  });

  /** A chat that is done, with a step behind it. */
  async function finished() {
    const f = service();
    await f.s.set(f.chat, { text: "Reading the code" });
    await f.s.set(f.chat, { text: "Fixing the login" });
    await f.s.set(f.chat, { done: true, summary: "Login fixed" });
    await f.s.turnEnded("a1", "w1", "t1");
    return { ...f, old: structuredClone(f.entry()!) };
  }

  it("shows a done chat as working while a new turn runs, its result the first earlier line, and has it back as it was after", async () => {
    const { s, entry, meta, old } = await finished();
    await s.turnStarted("a1", "w1", "t2");
    expect(entry()).toMatchObject({ state: "working", text: "Working", summary: null });
    expect(entry()!.history.map((h) => h.text)).toEqual(["Login fixed", "Fixing the login", "Reading the code"]);
    expect(entry()!.updatedAt > old.updatedAt).toBe(true);
    // The panel's "from before it stopped" hint goes by this field.
    expect(entry()).not.toHaveProperty("resumedIn");
    expect(await meta()).toEqual({ state: "working", text: "Working", updatedAt: entry()!.updatedAt });

    await s.turnEnded("a1", "w1", "t2");
    expect(entry()).toEqual(old);
    expect(await meta()).toEqual({ state: "done", text: "Login fixed", updatedAt: old.updatedAt });
  });

  it("starts a fresh job with the first status after a reply, working or done at once", async () => {
    const working = await finished();
    await working.s.turnStarted("a1", "w1", "t2");
    await working.s.set(working.chat, { text: "Running the tests" });
    expect(working.entry()).toMatchObject({ state: "working", text: "Running the tests", history: [] });
    await working.s.turnEnded("a1", "w1", "t2");
    expect(working.entry()?.state).toBe("stopped");

    const done = await finished();
    await done.s.turnStarted("a1", "w1", "t2");
    await done.s.set(done.chat, { done: true, summary: "Tests pass" });
    await done.s.turnEnded("a1", "w1", "t2");
    expect(done.entry()).toMatchObject({ state: "done", summary: "Tests pass", history: [] });
    expect(earlierLines(done.entry()!)).toEqual([]);
  });

  it("keeps a done chat working when an older turn ends late, and takes turns without an id", async () => {
    const { s, entry, old } = await finished();
    await s.turnStarted("a1", "w1", "t2");
    await s.turnEnded("a1", "w1", "t1");
    expect(entry()?.state).toBe("working");
    await s.turnEnded("a1", "w1", "t2");
    await s.turnStarted("a1", "w1", null);
    expect(entry()?.state).toBe("working");
    await s.turnEnded("a1", "w1", null);
    expect(entry()).toEqual(old);
  });

  it("keeps the old result over a reload in the middle of a turn", async () => {
    const { s, entry, old, restart, chats } = await finished();
    await s.turnStarted("a1", "w1", "t2");
    chats.set("a1", { status: "running" });
    const after = restart();
    await after.load();
    expect(after.all().w1?.[0]).toEqual(entry());
    await after.turnEnded("a1", "w1", "t2");
    expect(after.all().w1?.[0]).toEqual(old);
  });

  it("puts the old status back when the turn died with the daemon, but not under a turn that just started", async () => {
    const { s, old, restart } = await finished();
    await s.turnStarted("a1", "w1", "t2");
    const after = restart();
    await after.load();
    expect(after.all().w1?.[0]).toEqual(old);

    await after.turnStarted("a1", "w1", "t3");
    const again = restart();
    const loading = again.load();
    await again.turnStarted("a1", "w1", "t4");
    await loading;
    expect(again.all().w1?.[0]?.state).toBe("working");
    await again.turnEnded("a1", "w1", "t4");
    expect(again.all().w1?.[0]).toEqual(old);
  });

  it("stores a resumed chat as done, so a version that doesn't know the turn mark still reads the result", async () => {
    const { s, directory, old } = await finished();
    await s.turnStarted("a1", "w1", "t2");
    const [file] = readdirSync(directory);
    const { agents } = JSON.parse(readFileSync(path.join(directory, file!), "utf8"));
    expect(agents[0]).toMatchObject(old);
    // An entry stored before the mark existed.
    expect(statusEntrySchema.parse(old)).toEqual(old);
  });
});

describe("status after Plaza was away", () => {
  const at = (s: { all(): Record<string, { agentId: string; state: string }[]> }) => Object.fromEntries((s.all().w1 ?? []).map((e) => [e.agentId, e.state]));
  const add = (s: StatusService, id: string) => s.set({ id, workspaceId: "w1", title: id }, { text: `Job of ${id}` });

  it("stops a chat whose turn died, forgets one that is archived or gone, and leaves one Paseo can't speak for", async () => {
    const { s, chats, restart, state } = service();
    for (const id of ["crashed", "running", "gone", "archived", "unknown"]) await add(s, id);
    await s.set({ id: "done", workspaceId: "w1", title: null }, { done: true, summary: "Fixed" });
    await s.close();
    chats.set("crashed", { status: "closed" });
    chats.set("running", { status: "running" });
    chats.set("gone", null);
    chats.set("archived", { archivedAt: "2026-12-18T10:00:00Z" });
    chats.set("unknown", "down");

    const after = restart();
    await after.load();
    expect(at(after)).toEqual({ crashed: "stopped", running: "working", unknown: "working", done: "done" });
    expect(state("crashed")).toBe("stopped");

    // A delete sends no hook: the hourly look finds it.
    chats.set("done", null);
    await after.settle();
    expect(at(after)).not.toHaveProperty("done");
  });

  it("an archived chat's own metadata is cleared too, so it isn't shown as working once it is restored", async () => {
    const { s, chats, restart, state } = service();
    for (const id of ["now", "away"]) {
      await add(s, id);
      chats.set(id, { waitingOn: 1 });
      await s.turnEnded(id, "w1");
    }
    await s.close();
    expect([state("now"), state("away")]).toEqual(["working", "working"]);

    await s.forget("now", "w1");
    await s.close();
    expect([state("now"), state("away")]).toEqual([null, "working"]);
    // Archived while Plaza was off: its start finds it.
    chats.set("away", { archivedAt: "2026-12-18T10:00:00Z" });
    const after = restart();
    await after.load();
    await after.close();
    expect([state("away"), state("w1")]).toEqual([null, null]);
  });

  it("keeps a chat working whose turn starts while Paseo is asked about it", async () => {
    const { s, entry, restart, during } = service();
    await add(s, "a1");
    const after = restart();
    during.refresh = () => void after.running.set("a1", null);
    await after.settle();
    await after.load();
    expect(after.all().w1?.[0]?.state).toBe("working");
    expect(entry()?.state).toBe("working");
  });

  it("ends with the same status in metadata as in storage when writing it is slow", async () => {
    const { s, restart, during, state } = service();
    for (const id of ["a1", "a2", "a3"]) await add(s, id);
    await s.close();
    during.write = () => new Promise((r) => setTimeout(r, 3));
    const after = restart();
    const loading = after.load();
    await after.turnStarted("a2", "w1", "t2");
    await loading;
    await after.close();
    expect(at(after)).toEqual({ a1: "stopped", a2: "working", a3: "stopped" });
    expect(["a1", "a2", "a3", "w1"].map(state)).toEqual(["stopped", "working", "stopped", "working"]);
  });

  it("a reload leaves chats whose job is over untouched and takes back only a working line; switching off clears all", async () => {
    const { s, chats, restart, state, writes } = service();
    await s.set({ id: "done", workspaceId: "w1", title: null }, { done: true, summary: "Fixed" });
    await add(s, "busy");
    chats.set("busy", { status: "running" });
    await s.close();
    writes.length = 0;

    await s.clearMetadata(true);
    expect([state("done"), state("busy"), state("w1")]).toEqual(["done", null, null]);
    const after = restart();
    await after.load();
    expect([state("done"), state("busy"), state("w1")]).toEqual(["done", "working", "working"]);
    expect(writes).not.toContain("done");

    await after.clearMetadata(false);
    expect([state("done"), state("busy"), state("w1")]).toEqual([null, null, null]);
  });

  it("doesn't lose a status that is set while the stored ones are read", async () => {
    const { s, restart } = service();
    await add(s, "a1");
    const after = restart();
    const loading = after.load();
    after.running.set("a1", null);
    await after.set({ id: "a1", workspaceId: "w1", title: null }, { text: "The next step" });
    await loading;
    expect(after.all().w1?.[0]?.text).toBe("The next step");
  });
});

describe("a chat that waits for work it started", () => {
  /** A chat whose turn ended with one command still running in the background. */
  async function waiting(chat: Chat | "down" = { waitingOn: 1 }) {
    const f = service();
    await f.s.turnStarted("a1", "w1", "t1");
    await f.s.set(f.chat, { text: "Building the app" });
    f.chats.set("a1", chat);
    await f.s.turnEnded("a1", "w1", "t1");
    return f;
  }

  it("waits instead of stopping, and says so to other plugins", async () => {
    const { entry, meta } = await waiting();
    expect(entry()).toMatchObject({ state: "working", waitingOn: 1, text: "Building the app" });
    expect(await meta()).toMatchObject({ state: "working", waitingOn: 1 });
    // A host that doesn't send waitingOn yet: only work that runs counts.
    expect((await waiting({ backgroundWork: { count: 2, runningCount: 1 } })).entry()?.waitingOn).toBe(1);
    expect((await waiting({ backgroundWork: { count: 1, runningCount: 0 } })).entry()?.state).toBe("stopped");
  });

  it("is looked up again when Paseo couldn't say at the turn's end what still runs", async () => {
    const { s, chats, entry } = await waiting("down");
    await s.recheck();
    expect(entry()?.state).toBe("working");
    chats.set("a1", { waitingOn: 1 });
    await s.recheck();
    expect(entry()).toMatchObject({ state: "working", waitingOn: 1 });

    const other = await waiting("down");
    other.chats.set("a1", {});
    await other.s.recheck();
    expect(other.entry()?.state).toBe("stopped");
  });

  it("stops at the second look without work when no turn follows", async () => {
    const { s, chats, entry } = await waiting();
    await s.recheck();
    chats.set("a1", {});
    await s.recheck();
    expect(entry()?.waitingOn).toBe(1);
    await s.recheck();
    expect(entry()?.state).toBe("stopped");
    expect(entry()).not.toHaveProperty("waitingOn");
  });

  it("goes on working when the end of the work, or the user, starts a turn", async () => {
    const { s, chat, chats, entry } = await waiting();
    chats.set("a1", {});
    await s.recheck();
    await s.turnStarted("a1", "w1", "t2");
    await s.recheck();
    expect(entry()).toMatchObject({ state: "working", text: "Building the app" });
    expect(entry()).not.toHaveProperty("waitingOn");
    // The same job: the line before stays among the earlier ones.
    await s.set(chat, { text: "Testing the app" });
    expect(entry()?.history.map((h) => h.text)).toEqual(["Building the app"]);
    await s.turnEnded("a1", "w1", "t1");
    expect(entry()?.state).toBe("working");
    await s.turnEnded("a1", "w1", "t2");
    expect(entry()?.state).toBe("stopped");
  });

  it("still waits after a reload, and stops when the work died with the daemon", async () => {
    const { restart, chats } = await waiting();
    const after = restart();
    await after.load();
    expect(after.all().w1?.[0]?.waitingOn).toBe(1);
    chats.set("a1", {});
    const again = restart();
    await again.load();
    expect(again.all().w1?.[0]?.state).toBe("stopped");
  });

  it("leaves a done chat done", async () => {
    const { s, chat, chats, entry } = await waiting();
    await s.turnStarted("a1", "w1", "t2");
    await s.set(chat, { done: true, summary: "App built" });
    chats.set("a1", { waitingOn: 1 });
    await s.turnEnded("a1", "w1", "t2");
    expect(entry()).toMatchObject({ state: "done", summary: "App built" });
    expect(entry()).not.toHaveProperty("waitingOn");
  });

  it("a workspace shows the chat in a turn, then one that waits, then the newest", () => {
    const e = (agentId: string, state: StatusEntry["state"], minute: number, waitingOn?: number) =>
      ({ agentId, chat: null, text: agentId, state, summary: null, updatedAt: `2026-12-18T10:0${minute}:00Z`, history: [], waitingOn }) as StatusEntry;
    const [older, busy, waits, stopped, done] = [e("older", "working", 0), e("busy", "working", 1), e("waits", "working", 2, 1), e("stopped", "stopped", 3), e("done", "done", 4)];
    expect(latest([done, waits, older, busy, stopped])?.agentId).toBe("busy");
    expect(latest([done, waits, stopped])?.agentId).toBe("waits");
    expect(latest([stopped, done])?.agentId).toBe("done");
  });
});
