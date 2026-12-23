import { describe, expect, it } from "vitest";
import { StatusService } from "../server/status/service";
import { scratch } from "./fake";

// Fake host: records the chat metadata Plaza writes, the `plaza.status` other plugins read.
function service() {
  const chatMeta = new Map<string, unknown>();
  const api = {
    workspaces: { ref: () => ({ setMetadata: async () => {} }) },
    agents: { ref: (id: string) => ({ setMetadata: async (m: Record<string, unknown>) => void chatMeta.set(id, m["plaza.status"]) }) },
  };
  let tick = 0;
  const s = new StatusService(scratch("plaza-status-"), () => api as never, () => {}, () => `2026-12-18T10:00:${String(tick++).padStart(2, "0")}Z`);
  const chat = { id: "a1", workspaceId: "w1", title: "Lead" };
  const entry = () => s.all().w1?.find((e) => e.agentId === "a1");
  const meta = async () => {
    await new Promise((r) => setTimeout(r, 0));
    return (chatMeta.get("a1") as { state: string; text: string } | undefined) ?? null;
  };
  return { s, chat, entry, meta };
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

  it("keeps done as done when a new turn starts", async () => {
    const { s, chat, entry, meta } = service();
    await s.set(chat, { text: "Fixing the login" });
    await s.set(chat, { done: true, summary: "Login fixed" });
    await s.turnEnded("a1", "w1", "t1");
    await s.turnStarted("a1", "w1", "t2");
    expect(entry()?.state).toBe("done");
    await s.turnEnded("a1", "w1", "t2");
    expect(entry()?.state).toBe("done");
    expect(await meta()).toMatchObject({ state: "done", text: "Login fixed" });
  });
});
