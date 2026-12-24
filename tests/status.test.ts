import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { StatusService } from "../server/status/service";
import { earlierLines, statusEntrySchema } from "../shared/status";
import { scratch } from "./fake";

// Fake host: records the chat metadata Plaza writes, the `plaza.status` other plugins read.
function service() {
  const chatMeta = new Map<string, unknown>();
  /** Each chat's own state in Paseo; idle when not here. */
  const chats = new Map<string, string>();
  const api = {
    workspaces: { ref: () => ({ setMetadata: async () => {} }) },
    agents: { ref: (id: string) => ({ setMetadata: async (m: Record<string, unknown>) => void chatMeta.set(id, m["plaza.status"]), refresh: async () => ({ agent: { status: chats.get(id) ?? "idle" } }) }) },
  };
  let tick = 0;
  const directory = scratch("plaza-status-");
  /** A new service on the same files, as after a reload. */
  const restart = () => new StatusService(directory, () => api as never, () => {}, () => `2026-12-18T10:00:${String(tick++).padStart(2, "0")}Z`);
  const s = restart();
  const chat = { id: "a1", workspaceId: "w1", title: "Lead" };
  const entry = () => s.all().w1?.find((e) => e.agentId === "a1");
  const meta = async () => {
    await new Promise((r) => setTimeout(r, 0));
    return (chatMeta.get("a1") as { state: string; text: string } | undefined) ?? null;
  };
  return { s, chat, entry, meta, chats, directory, restart };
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
    chats.set("a1", "running");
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
