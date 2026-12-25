// The pins pill on screen: it loads its own count, follows the chat's opt-out,
// and its popover is the chat's pin list, where the last pin can still be brought back.
import { type ComponentType, createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import type { Pin } from "../shared/pins";
import { fakeClient } from "./fake";

const labels: Record<string, Record<string, string>> = { a1: {}, a2: {}, quiet: { "plaza.skip": "pins" } };
vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ status: "loading" }),
  useWorkspace: () => null,
  useAgent: (id: string, select: (agent: unknown) => unknown) => (id in labels ? select({ labels: labels[id] }) : undefined),
  openExternalUrl: vi.fn(),
}));

const { PlazaHost } = await import("../client/host");
const { pinsClientModule } = await import("../client/pins");
const { startShell } = await import("../client/shell");
const { folds } = await import("../client/fold");

const report = { key: "report", instanceId: "i1", title: "Test report", url: "https://example.com/report", type: "artifact", source: "agent", kept: false, section: null, path: null, attention: null } as unknown as Pin;
const theme = { colors: new Proxy({}, { get: () => "#888888" }), fontSize: { base: 14 } };
const words = (root: ReactTestInstance) =>
  root.findAll((node) => (node.type as unknown) === "Text").map((node) => [node.props.children].flat().filter((c) => typeof c === "string" || typeof c === "number").join(""));
const button = (root: ReactTestInstance, label: string) => root.findAll((node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === label)[0];
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

/** Only one pill in a chat, the pins pill by default; the other is not mounted. */
function app(id = "pins") {
  const fake = fakeClient();
  const pins: Pin[] = [report];
  const counts = () => act(() => fake.emit("pins.counts", { chats: { a1: { count: pins.length, unread: 0, rev: pins.length }, quiet: { count: 2, unread: 0, rev: 1 } } }));
  const snapshot = () => ({ on: true, pins: [...pins], sections: [], unreadCount: 0, repoError: null });
  fake.client.rpc.mockImplementation((async (contract: { name: string }) => {
    if (contract.name === "pins.remove") {
      pins.pop();
      counts(); // the count can arrive before the answer
      return { ...snapshot(), removal: { id: "r1", title: report.title } };
    }
    if (contract.name === "pins.undo") pins.push(report);
    return snapshot();
  }) as never);
  const open = vi.fn();
  const client = { ...fake.client, workspaceLayout: () => ({ open, explorer: { show: vi.fn() } }) };
  const host = new PlazaHost();
  pinsClientModule(client as never, host).start!();
  // A chat with a status (content, no count) and a task.
  const other = { icon: "Other", subscribe: () => () => {}, Section: () => null };
  host.add({ ...other, id: "status", name: "Status", pillLabel: () => "", count: () => 0, hasContent: () => true });
  host.add({ ...other, id: "tasks", name: "Tasks", pillLabel: () => "1 task", count: () => 1 });
  startShell(client as never, host);
  const items = fake.client.addComposerPillItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; title: string; Component: ComponentType<Record<string, unknown>> });
  const item = items.find((i) => i.id === id)!;
  const render = (node: ReactElement) => {
    let tree!: ReturnType<typeof create>;
    act(() => void (tree = create(node)));
    return tree.root;
  };
  return {
    fake, item, counts, open,
    pill(agentId: string) {
      let Popover: ComponentType<Record<string, unknown>> | undefined;
      const root = render(createElement(item.Component, { workspaceId: "w1", agentId, theme, layout: { compact: false }, openPopover: (c: typeof Popover) => (Popover = c) }));
      const pill = () => root.findAll((node) => (node.type as unknown) === "ComposerPill")[0]?.props as { label: string; icon: string; onPress(): void } | undefined;
      return { pill, press: (compact = false) => { pill()!.onPress(); return render(createElement(Popover!, { theme, layout: { compact }, close: vi.fn() })); } };
    },
  };
}

beforeEach(() => folds.set("pins", false));

it("asks for the chat's pins by itself, then shows their number", () => {
  const { fake, item, counts, pill } = app();
  expect(item.title).toBe("Pins");
  const shown = pill("a1");
  expect(fake.client.rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "pins.list" }), { agentId: "a1" });
  expect(shown.pill()).toBeUndefined();
  counts();
  expect(shown.pill()).toMatchObject({ label: "1 pin", icon: "Pin" });
});

it("stays out of chats without pins and chats that opted out", () => {
  const { counts, pill } = app();
  counts();
  expect(pill("a2").pill()).toBeUndefined();
  expect(pill("quiet").pill()).toBeUndefined();
});

it("opens the pin list, unfolded even when Pins was folded, with the panel one press away", async () => {
  folds.set("pins", true);
  const { counts, pill, open } = app();
  counts();
  for (const compact of [false, true]) {
    const popover = pill("a1").press(compact);
    await settle();
    expect(words(popover)).toEqual(expect.arrayContaining(["Pins", "Test report", "Open in side panel"]));
    const row = popover.findAll((node) => (node.type as unknown) === "Pressable" && node.props.accessibilityRole === "button").at(-1)!;
    act(() => row.props.onPress());
    expect(open).toHaveBeenLastCalledWith({ panelId: "plaza", params: { agentId: "a1" } }, { placement: { type: "explorer" } });
  }
});

it("opens the part the Plaza pill names unfolded, whatever fold was remembered", () => {
  folds.set("tasks", true);
  const popover = app("plaza").pill("a1").press();
  expect(popover.findAll((node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === "Tasks, 1. Hide")).toHaveLength(1);
  folds.set("tasks", false);
});

it("lists only pins, and the Plaza pill's popover only what that pill counts", async () => {
  for (const [id, parts] of [["pins", ["Pins"]], ["plaza", ["Tasks"]]] as const) {
    const { counts, pill } = app(id);
    counts();
    const popover = pill("a1").press();
    await settle();
    expect(words(popover).filter((word) => ["Status", "Questions", "Pins", "Tasks"].includes(word))).toEqual(parts);
  }
});

it("keeps Undo after the last pin is removed, and brings the pin back", async () => {
  const { counts, pill } = app();
  counts();
  const popover = pill("a1").press();
  await settle();
  act(() => button(popover, "Remove Test report").props.onPress());
  await settle();
  expect(words(popover)).toContain("Undo");
  const undo = popover.findAll((node) => (node.type as unknown) === "Pressable" && words(node).includes("Undo") && node.props.accessibilityRole === "button").at(-1)!;
  act(() => undo.props.onPress());
  counts();
  await settle();
  expect(words(popover)).toContain("Test report");
  expect(words(popover)).not.toContain("Undo");
});
