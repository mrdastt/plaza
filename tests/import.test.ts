import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registryPinsOn } from "../server/clash";
import { importOnce } from "../server/pins/import";
import { scratch } from "./fake";

// The shape the Pins plugin 0.1.3 stores (document version 8), trimmed to what matters here.
const theirs = (workspaceId: string) => ({
  version: 8,
  workspaceId,
  sections: [
    { key: "review", title: "Review", source: "agent" },
    { key: "guides", title: "Guides", source: "repo" },
  ],
  pins: [
    { key: "pr", title: "Pull request", url: "https://github.com/o/r/pull/2", type: "review", section: "review", kept: true, source: "agent", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", instanceId: "x" },
    { key: "docs", title: "Docs", url: "https://docs.example", type: "docs", section: "guides", kept: false, source: "repo" },
    { key: "bad", title: "Bad", url: "javascript:alert(1)", source: "agent" },
  ],
  summaries: [],
  refresh: null,
  removals: [],
  repo: { digest: null, error: null, missingSince: null },
});

describe("first-run import from the registry Pins plugin", () => {
  it("copies each workspace's own pins once and never writes to the plugin's files", async () => {
    const source = scratch("wb-their-");
    mkdirSync(path.join(source, "workspaces"));
    const file = path.join(source, "workspaces", "abc.json");
    writeFileSync(file, JSON.stringify(theirs("w1")));
    writeFileSync(path.join(source, "workspaces", "def.json"), JSON.stringify(theirs("w2")));
    const before = { text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs };

    const data = scratch("wb-data-");
    const pins = path.join(data, "pins");
    const target = (id: string) => path.join(pins, `${createHash("sha256").update(id).digest("hex")}.json`);
    mkdirSync(pins);
    writeFileSync(target("w2"), "already here");
    const marker = path.join(data, "pins-import.json");

    expect(await importOnce(pins, source, marker)).toEqual({ workspaces: 1, pins: 1 });
    const stored = JSON.parse(readFileSync(target("w1"), "utf8")) as { pins: { key: string; kept: boolean; section: string }[]; sections: { key: string }[] };
    expect(stored.pins.map((p) => [p.key, p.kept, p.section])).toEqual([["pr", true, "review"]]);
    expect(stored.sections.map((s) => s.key)).toEqual(["review"]);
    expect(readFileSync(target("w2"), "utf8")).toBe("already here");

    expect(await importOnce(pins, source, marker)).toBeNull();
    expect({ text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs }).toEqual(before);
  });

  it("does nothing when the plugin never stored pins", async () => {
    const data = scratch("wb-data-");
    expect(await importOnce(path.join(data, "pins"), path.join(data, "missing"), path.join(data, "m.json"))).toEqual({ workspaces: 0, pins: 0 });
  });
});

describe("registry Pins plugin check", () => {
  const home = (config: unknown) => {
    const dir = scratch("wb-home-");
    writeFileSync(path.join(dir, "config.json"), JSON.stringify(config));
    return dir;
  };
  it("is on only when that plugin is installed and enabled", () => {
    expect(registryPinsOn(home({ plugins: { "paseo-pins": { enabled: true } } }))).toBe(true);
    expect(registryPinsOn(home({ plugins: { "paseo-pins": { enabled: false } } }))).toBe(false);
    expect(registryPinsOn(home({ plugins: {} }))).toBe(false);
    expect(registryPinsOn(scratch("wb-empty-"))).toBe(false);
  });
  it("finds it under another id by its manifest", () => {
    const folder = scratch("wb-plugin-");
    writeFileSync(path.join(folder, "paseo-plugin.json"), JSON.stringify({ id: "paseo-pins" }));
    expect(registryPinsOn(home({ plugins: { pins: { enabled: true, path: folder } } }))).toBe(true);
  });
});
