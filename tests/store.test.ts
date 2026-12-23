import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PinStore } from "../server/pins/store";
import { scratch } from "./fake";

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

  it("pauses changes and says why when .paseo/pins.json is broken", async () => {
    const root = scratch("wb-repo-");
    mkdirSync(path.join(root, ".paseo"));
    writeFileSync(path.join(root, ".paseo", "pins.json"), "{ nope");
    const { s } = store({ root });
    expect((await s.snapshot("a1")).repoError).toMatch(/not valid JSON/);
    await expect(s.upsert("a1", { key: "a", title: "A", url: "https://a.example" })).rejects.toThrow(/wait/);
  });
});
