import { describe, expect, it } from "vitest";
import { hasContent, inPill, PILL_MAX, pillFor, PlazaHost, type PlazaPart } from "../client/host";
import { pinLabel, pinsClientModule } from "../client/pins";
import { questionLabel } from "../client/questions";
import { taskLabel } from "../client/tasks";

const part = (id: PlazaPart["id"], count: number, extra: Partial<PlazaPart> = {}): PlazaPart => ({
  id,
  name: id,
  icon: id === "tasks" ? "ListTodo" : "Other",
  pillLabel: id === "tasks" ? taskLabel : questionLabel,
  count: () => count,
  subscribe: () => () => {},
  Section: () => null,
  ...extra,
});

/** The real Pins part, with `count` pins in chat a1. */
function pinsPart(count: number): PlazaPart {
  const host = new PlazaHost();
  let push: (event: unknown) => void = () => {};
  const client = { subscribe: (_rpc: unknown, _input: unknown, on: (event: unknown) => void) => ((push = on), () => {}), rpc: async () => ({}) };
  pinsClientModule(client as never, host).start!();
  push({ chats: { a1: { count, unread: 0, rev: 1 } } });
  const pins = host.list()[0];
  expect(pins.count("a1")).toBe(count);
  return pins;
}

describe("the Plaza pill", () => {
  it("is hidden when nothing has a count", () => {
    expect(pillFor([], "a1")).toBeNull();
    expect(pillFor([part("tasks", 0), part("status", 0)], "a1")).toBeNull();
  });
  it("leaves pins out: no pill when only pins have something", () => {
    expect(pillFor([pinsPart(4)], "a1")).toBeNull();
    expect(pillFor([pinsPart(4), part("tasks", 0)], "a1")).toBeNull();
  });
  it("counts and names only its own parts when pins are there too", () => {
    expect(pillFor([pinsPart(4), part("tasks", 2)], "a1")).toEqual({ part: "tasks", label: "2 tasks", title: "2 tasks", icon: "ListTodo", total: 2, urgent: false });
    const all = pillFor([part("questions", 1, { urgent: true }), pinsPart(3), part("tasks", 1)], "a1");
    expect(all).toMatchObject({ label: "1 question +1", title: "1 question, 1 task", total: 2, urgent: true });
  });
  it("is the part's own pill when only one part has something", () => {
    expect(pillFor([part("tasks", 2)], "a1")?.label).toBe("2 tasks");
    expect(pillFor([part("questions", 1, { urgent: true })], "a1")).toMatchObject({ label: "1 question", title: "1 question", urgent: true });
  });
  it("drops the +N rather than run past the label length", () => {
    const label = pillFor([part("questions", 12, { urgent: true }), part("tasks", 140)], "a1")!.label;
    expect(label).toBe("12 questions");
    expect(label.length).toBeLessThanOrEqual(PILL_MAX);
  });
});

describe("the pill's popover", () => {
  it("lists no Pins section; Pins has a pill of its own", () => {
    const tasks = part("tasks", 1);
    const parts = [part("questions", 1, { urgent: true }), pinsPart(4), tasks];
    expect(inPill(parts).map((p) => p.id)).toEqual(["questions", "tasks"]);
    expect(inPill(parts, "pins").map((p) => p.id)).toEqual(["pins"]);
  });
});

describe("a mistake in the project's pins file", () => {
  it("shows in the panel of a chat without pins, and makes no pill", () => {
    const host = new PlazaHost();
    let push: (event: unknown) => void = () => {};
    const client = { subscribe: (_rpc: unknown, _input: unknown, on: (event: unknown) => void) => ((push = on), () => {}), rpc: async () => ({}) };
    pinsClientModule(client as never, host).start!();
    push({ chats: { a1: { count: 0, unread: 0, error: true, rev: 1 } } });
    expect(hasContent(host.list()[0]!, "a1")).toBe(true);
    expect(pillFor(host.list(), "a1", "pins")).toBeNull();
  });
});

describe("the pins pill", () => {
  it("counts the chat's pins in words, whatever else waits, and is hidden without any", () => {
    expect([pinLabel(1), pinLabel(3)]).toEqual(["1 pin", "3 pins"]);
    const parts = [part("questions", 1, { urgent: true }), pinsPart(3), part("tasks", 2)];
    expect(pillFor(parts, "a1", "pins")).toEqual({ part: "pins", label: "3 pins", title: "3 pins", icon: "Pin", total: 3, urgent: false });
    expect(pillFor(parts, "a2", "pins")).toBeNull();
    expect(pillFor([part("tasks", 2)], "a1", "pins")).toBeNull();
  });
});
