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
    ask: (next: Question[]) => fake.emit("questions.open", { questions: next }),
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
    const again = app([question("1", "a1")]);
    again.client.rpc.mockRejectedValueOnce(new Error("offline"));
    const other = again.panel("a1");
    await act(async () => void button(other, "Discard this question").props.onPress());
    expect(again.client.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ name: "questions.discard" }), { agentId: "a1", id: "1" });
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

  const field = (root: ReactTestInstance) => root.findAll((node) => (node.type as unknown) === "TextInput")[0];
  const say = (root: ReactTestInstance, text: string) => act(() => field(root).props.onChangeText(text));

  it("has one draft and one reply for all its cards", async () => {
    vi.useFakeTimers();
    const plaza = app([question("1", "a1")]);
    const [panel, popover] = [plaza.panel("a1"), plaza.pill("a1").press()];
    say(panel, "Neither");
    expect(field(popover).props.value).toBe("Neither");
    plaza.client.rpc.mockReturnValueOnce(new Promise(() => {}) as never);
    act(() => field(popover).props.onSubmitEditing());
    act(() => button(panel, "Answer No").props.onPress());
    expect(plaza.client.rpc).toHaveBeenCalledTimes(1);
    for (const card of [panel, popover]) {
      expect(words(card)).toContain("Sending…");
      expect(words(card).join()).not.toContain("until you answer");
    }
    act(() => void vi.advanceTimersByTime(5000));
    for (const card of [panel, popover]) expect(words(card)).toContain("Not sent yet. It goes out once Paseo is connected again.");
    vi.useRealTimers();
  });

  it("closed elsewhere, leaves the words that weren't sent in its place", async () => {
    const plaza = app([question("1", "a1"), question("2", "a1")]);
    const root = plaza.panel("a1");
    const unsent = () => words(root).filter((text) => text.startsWith("Your answer wasn't sent"));
    say(root, "Neither");
    // Another device discarded it while this one was typing.
    act(() => plaza.ask([question("2", "a1")]));
    expect(words(root)).toContain("This question was already closed.");
    expect(unsent()).toEqual(["Your answer wasn't sent: Neither"]);
    act(() => button(root, "Close this notice").props.onPress());
    expect(unsent()).toEqual([]);

    plaza.client.rpc.mockRejectedValueOnce(new Error("This question was already closed."));
    await act(async () => void button(root, "Answer No").props.onPress());
    act(() => plaza.ask([]));
    expect(unsent()).toEqual(["Your answer wasn't sent: No"]);
  });

  it("has the typed words back in its field when it comes back, but not a tapped answer", async () => {
    const plaza = app([question("1", "a1"), question("2", "a2")]);
    const root = plaza.panel("a1");
    const notice = () => words(root).filter((text) => text.startsWith("Your answer wasn't sent"));
    say(root, "My long answer");
    // Its chat is archived, then written to.
    act(() => plaza.ask([question("2", "a2")]));
    expect(notice()).toHaveLength(1);
    act(() => plaza.ask([question("1", "a1"), question("2", "a2")]));
    expect([field(root).props.value, notice()]).toEqual(["My long answer", []]);

    say(root, "");
    plaza.client.rpc.mockRejectedValueOnce(new Error("That question is gone."));
    act(() => plaza.ask([question("1", "a1")]));
    await act(async () => {
      button(root, "Answer No").props.onPress();
      plaza.ask([]);
    });
    expect(notice()).toEqual(["Your answer wasn't sent: No"]);
    act(() => plaza.ask([question("1", "a1")]));
    expect([field(root).props.value, notice()]).toEqual(["", []]);
  });

  it("answered from here, goes without a notice", async () => {
    const plaza = app([question("1", "a1")]);
    const root = plaza.panel("a1");
    say(root, "Neither");
    await act(async () => void field(root).props.onSubmitEditing());
    act(() => plaza.ask([]));
    expect(words(root).join()).not.toContain("Your answer wasn't sent");
  });
});

it("leaves Questions out of the pill and the panel of a chat that opted out", () => {
  const plaza = app([question("1", "quiet")]);
  expect(plaza.pill("quiet").label).toBeUndefined();
  expect(words(plaza.panel("quiet"))).not.toContain("Questions");
});

it("draws no empty part, and one line when the chat has nothing at all", () => {
  const plaza = app([question("1", "a1")]);
  const empty = words(plaza.panel("a2"));
  expect(empty).toContain("Nothing here yet. It fills in while the chat works.");
  expect(empty).not.toContain("Questions");
  expect(words(plaza.panel("a1")).join()).not.toContain("Nothing here yet");
});

it("asks for a chat when none is in view, and lists nothing of the workspace", () => {
  const shown = words(app([question("1", "a1")]).panel(null));
  expect(shown).toContain("Open a chat to see its status, questions, pins and tasks.");
  expect(shown).not.toContain("Questions");
  expect(shown.join()).not.toMatch(/Question \d/);
});
