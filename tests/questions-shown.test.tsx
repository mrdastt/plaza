// The pill, its popover and the panel agree, and show only the questions of the chat in view.
import { type ComponentType, createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Question } from "../shared/questions";
import { fakeClient } from "./fake";

const labels: Record<string, Record<string, string>> = {};
vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ status: "loading" }),
  useWorkspace: () => null,
  useAgent: (id: string, select: (agent: unknown) => unknown) => (id in labels ? select({ labels: labels[id] }) : undefined),
  openExternalUrl: vi.fn(),
}));

const { PlazaHost } = await import("../client/host");
const { questionsClientModule } = await import("../client/questions");
const { startShell } = await import("../client/shell");
const { folds } = await import("../client/fold");

const question = (id: string, agentId: string, more: Partial<Question> = {}): Question => ({
  id, agentId, workspaceId: "w1", chat: null, question: `Question ${id}?`, options: ["Yes", "No"], recommended: 0, askedAt: `2026-12-22T10:00:0${id}Z`,
  answer: null, custom: null, skipped: false, discarded: false, told: false, expired: false, activeAt: null, parked: false, answeredAt: null, ...more,
});
const theme = { colors: new Proxy({}, { get: () => "#888888" }), fontSize: { base: 14 } };
const layout = { compact: false };
const words = (root: ReactTestInstance) =>
  root.findAll((node) => (node.type as unknown) === "Text").map((node) => [node.props.children].flat().filter((c) => typeof c === "string" || typeof c === "number").join("")).filter(Boolean);
const button = (root: ReactTestInstance, label: string) => root.findAll((node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === label)[0];

/** Plaza's pill, popover and panel in one app, with these questions waiting. */
function app(questions: Question[]) {
  const fake = fakeClient();
  const open = vi.fn();
  const tabs = { focusedTabId: "c", tabs: [{ id: "c", panelId: "paseo/agent", params: { agentId: "a1" } }] };
  const workspaceLayout = { open, get: () => tabs, subscribe: () => () => {}, close: vi.fn(), explorer: { show: vi.fn(), hide: vi.fn() } };
  const client = { ...fake.client, workspaceLayout: () => workspaceLayout };
  const host = new PlazaHost();
  questionsClientModule(client as never, host).start!();
  fake.emit("questions.open", { questions });
  startShell(client as never, host);
  const first = (mock: { mock: { calls: unknown[][] } }) => (mock.mock.calls[0] as [{ Component: ComponentType<Record<string, unknown>> }])[0].Component;
  const render = (node: ReactElement) => {
    let tree!: ReturnType<typeof create>;
    act(() => void (tree = create(node)));
    return tree.root;
  };
  const Pill = first(fake.client.addComposerPillItem);
  const Panel = first(fake.client.addWorkspacePanel);
  return {
    open,
    client: fake.client,
    workspaceLayout,
    /** The pill's label, and what a press opens. */
    pill(agentId: string) {
      let Popover: ComponentType<Record<string, unknown>> | undefined;
      const root = render(createElement(Pill, { workspaceId: "w1", agentId, theme, layout, openPopover: (c: typeof Popover) => (Popover = c) }));
      const pill = root.findAll((node) => (node.type as unknown) === "ComposerPill")[0];
      return { label: pill?.props.label as string | undefined, press: () => { pill.props.onPress(); return render(createElement(Popover!, { theme, layout, close: vi.fn() })); } };
    },
    panel: (agentId: string | null) => {
      tabs.tabs[0] = agentId ? { id: "c", panelId: "paseo/agent", params: { agentId } } : { id: "c", panelId: "paseo/terminal", params: {} as never };
      return render(createElement(Panel, { workspaceId: "w1", theme, layout, params: {}, revision: 1, tab: { id: "p" } }));
    },
  };
}

beforeEach(() => {
  for (const key of Object.keys(labels)) delete labels[key];
  Object.assign(labels, { a1: {}, a2: {}, quiet: { "plaza.skip": "questions" } });
  folds.set("questions", false);
});

describe("a waiting question", () => {
  it("is in the pill, the popover and the panel of the chat that asked, and nowhere in the other chats of its workspace", () => {
    const plaza = app([question("1", "a1"), question("2", "a2"), question("3", "a1")]);
    const pill = plaza.pill("a1");
    expect(pill.label).toBe("2 questions");
    for (const root of [pill.press(), plaza.panel("a1")]) {
      expect(words(root)).toEqual(expect.arrayContaining(["Question 1?", "Question 3?"]));
      expect(words(root)).not.toContain("Question 2?");
      act(() => button(root, "Answer Yes, the chat's pick").props.onPress());
      expect(plaza.client.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ name: "questions.answer" }), { agentId: "a1", id: "1", choice: 0 });
    }
    expect(plaza.pill("a2").label).toBe("1 question");
    expect(plaza.pill("a3").label).toBeUndefined();
    expect(words(plaza.panel("a3")).join()).not.toMatch(/Question \d/);
  });

  it("opens unfolded from the pill even when Questions was folded, and can still be folded there", () => {
    folds.set("questions", true);
    const plaza = app([question("1", "a1")]);
    const popover = plaza.pill("a1").press();
    expect(words(popover)).toContain("Question 1?");
    act(() => button(popover, "Questions, 1. Hide").props.onPress());
    expect(words(popover)).not.toContain("Question 1?");
    expect(words(plaza.panel("a1"))).not.toContain("Question 1?");
  });

  it("is discarded or skipped from its own button, and says so when that failed", async () => {
    const plaza = app([question("1", "a1")]);
    const root = plaza.panel("a1");
    act(() => button(root, "Skip this question").props.onPress());
    expect(plaza.client.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ name: "questions.skip" }), { agentId: "a1", id: "1" });
    plaza.client.rpc.mockRejectedValueOnce(new Error("offline"));
    const other = plaza.panel("a1");
    await act(async () => void button(other, "Discard this question").props.onPress());
    expect(plaza.client.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ name: "questions.discard" }), { agentId: "a1", id: "1" });
    expect(words(other)).toContain("Couldn't discard it. Try again.");
  });

  it("keeps the words and says so when an answer could not be sent", async () => {
    const plaza = app([question("1", "a1")]);
    plaza.client.rpc.mockRejectedValueOnce(new Error("offline"));
    const root = plaza.panel("a1");
    const field = () => root.findAll((node) => (node.type as unknown) === "TextInput")[0];
    act(() => field().props.onChangeText("Neither"));
    await act(async () => void field().props.onSubmitEditing());
    expect(words(root)).toContain("Couldn't send the answer. Try again.");
    expect(field().props.value).toBe("Neither");
  });
});

it("leaves Questions out of the pill and the panel of a chat that opted out", () => {
  const plaza = app([question("1", "quiet")]);
  expect(plaza.pill("quiet").label).toBeUndefined();
  expect(words(plaza.panel("quiet"))).not.toContain("Questions");
});

it("asks for a chat when none is in view, and lists nothing of the workspace", () => {
  const shown = words(app([question("1", "a1")]).panel(null));
  expect(shown).toContain("Open a chat to see its status, questions, pins and tasks.");
  expect(shown).not.toContain("Questions");
  expect(shown.join()).not.toMatch(/Question \d/);
});
