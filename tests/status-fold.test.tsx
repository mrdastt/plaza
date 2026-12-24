// Folding the Status card keeps what the chat is doing now; only the earlier lines go.
import { type ComponentType, createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { shown, type StatusEntry } from "../shared/status";
import { fakeClient } from "./fake";

vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ status: "loading" }),
  useWorkspace: () => null,
  useAgent: () => undefined,
}));

const { PlazaHost } = await import("../client/host");
const { statusClientModule } = await import("../client/status");
const { statusSentence } = await import("../client/status/views");
const { startShell } = await import("../client/shell");
const { folds } = await import("../client/fold");

const theme = { colors: new Proxy({}, { get: () => "#888888" }), fontSize: { base: 14 } };
const words = (root: ReactTestInstance) =>
  root.findAll((node) => (node.type as unknown) === "Text").map((node) => [node.props.children].flat().filter((c) => typeof c === "string").join("")).filter(Boolean);
const header = (root: ReactTestInstance) => root.findAll((node) => (node.type as unknown) === "Pressable" && /^Status/.test(node.props.accessibilityLabel))[0];
const chevrons = (root: ReactTestInstance) => root.findAll((node) => /^Chevron/.test(String(node.props.name))).length;

function panel(entry: Partial<StatusEntry>) {
  const fake = fakeClient();
  const tabs = { focusedTabId: "c", tabs: [{ id: "c", panelId: "paseo/agent", params: { agentId: "a1" } }] };
  const client = { ...fake.client, workspaceLayout: () => ({ get: () => tabs, subscribe: () => () => {}, open: vi.fn(), close: vi.fn(), explorer: { show: vi.fn(), hide: vi.fn() } }) };
  const host = new PlazaHost();
  statusClientModule(client as never, host).start!();
  fake.emit("status.all", {
    workspaces: { w1: [{ agentId: "a1", chat: null, text: "Running the tests", state: "stopped", summary: null, updatedAt: "2026-12-22T10:00:00Z", history: [], ...entry }] },
    tasks: { a1: { done: 20, total: 26 } },
  });
  startShell(client as never, host);
  const Panel = (fake.client.addWorkspacePanel.mock.calls[0] as unknown as [{ Component: ComponentType<Record<string, unknown>> }])[0].Component;
  let tree!: ReturnType<typeof create>;
  act(() => void (tree = create(createElement(Panel, { workspaceId: "w1", theme, layout: { compact: false }, params: {}, revision: 1, tab: { id: "p" } }))));
  return tree.root;
}

beforeEach(() => folds.set("status", false));

it("keeps the state, the words, the note and the task bar, and hides the earlier lines", () => {
  const root = panel({ history: [{ text: "Reading the code", at: "2026-12-22T09:00:00Z" }] });
  const top = ["Stopped", "Running the tests", "20 of 26 tasks done", "The chat stopped here without finishing."];
  expect(words(root)).toEqual(expect.arrayContaining([...top, "Earlier", "Reading the code"]));
  act(() => header(root).props.onPress());
  expect(words(root)).toEqual(expect.arrayContaining(top));
  expect(words(root)).not.toContain("Earlier");
  expect(words(root)).not.toContain("Reading the code");
  expect(header(root).props.accessibilityLabel).toBe("Status. Show earlier");
  act(() => header(root).props.onPress());
  expect(words(root)).toContain("Reading the code");
  expect(header(root).props.accessibilityLabel).toBe("Status. Hide earlier");
});

it("has nothing to fold without earlier lines: no chevron, no press", () => {
  const folded = panel({ history: [{ text: "Reading the code", at: "2026-12-22T09:00:00Z" }] });
  const root = panel({});
  expect(header(root).props).toMatchObject({ disabled: true, accessibilityLabel: "Status" });
  expect(chevrons(folded) - chevrons(root)).toBe(1);
  expect(words(root)).toContain("Running the tests");
});

it("says Working once for a done chat that runs again: no second line, no stopped note, screen readers too", () => {
  const entry = shown({
    agentId: "a1", chat: null, text: "Fixing the login", state: "done", summary: "Login fixed", updatedAt: "2026-12-22T10:00:00Z",
    history: [], resumedIn: "t2", resumedAt: "2026-12-22T11:00:00Z",
  });
  const all = words(panel(entry));
  expect(all.filter((w) => w === "Working")).toHaveLength(1);
  expect(all.filter((w) => w === "Login fixed")).toHaveLength(1);
  expect(all.indexOf("Login fixed")).toBe(all.indexOf("Earlier") + 1);
  expect(all.join(" ")).not.toContain("before it stopped");
  expect(statusSentence(entry)).toBe("Working");
  expect(statusSentence({ state: "working", text: "Running the tests" })).toBe("Working: Running the tests");
});
