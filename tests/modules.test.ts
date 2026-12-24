// Switching a module off removes its UI, tools and guide lines without a plugin reload, and
// switching it on adds them back exactly once.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type ComponentType, createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import contributeClient from "../index.client";
import contributeServer from "../index.server";
import { PINS_BLOCKED } from "../server/pins/module";
import { MODULE_IDS, type ModuleId } from "../shared/modules";
import type { PlazaState } from "../shared/rpc";
import type { StatusPlace } from "../shared/settings";
import { fakeClient, fakeServer, flush, scratch } from "./fake";
import { workspaces } from "./workspaces";

const PIN_TOOLS = ["pins_list", "pins_upsert", "pins_apply", "pins_remove"];
const TOOLS: Record<string, string[]> = {
  status: ["status_set"],
  questions: ["question_ask"],
  pins: PIN_TOOLS,
  tasks: ["tasks_list", "tasks_add", "tasks_update"],
};
const ALL_TOOLS = Object.values(TOOLS).flat();
const settings = (off: ModuleId[] = []) => ({ modules: Object.fromEntries(MODULE_IDS.map((id) => [id, { on: !off.includes(id) }])) });

let home: string;
beforeEach(() => {
  home = scratch("wb-home-");
  process.env.PASEO_HOME = home;
  process.env.PASEO_PINS_DATA_DIR = scratch("wb-their-pins-");
});

describe("server modules", () => {
  it("hands every part's tools and one guide line each to a new chat, five lines at most", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const chat = await fake.open();
    expect(chat.tools).toEqual(ALL_TOOLS);
    const lines = chat.prompt.split("\n");
    expect(lines.length).toBeLessThanOrEqual(5);
    for (const part of ["Status:", "Questions:", "Pins:", "Tasks:"]) expect(chat.prompt).toContain(part);
    await stop();
  });

  for (const id of ["status", "questions", "pins", "tasks"] as const) {
    it(`takes ${id}'s tools and guide line away and back with its switch`, async () => {
      const fake = fakeServer();
      const stop = contributeServer(fake.server as never);
      await flush();
      const state = fake.subscribe("plaza.state");
      await fake.setSettings(settings([id]));
      let chat = await fake.open();
      expect(chat.tools).toEqual(ALL_TOOLS.filter((t) => !TOOLS[id].includes(t)));
      expect(chat.prompt).not.toContain(`- ${id[0].toUpperCase()}${id.slice(1)}:`);
      expect((state.events.at(-1) as PlazaState).modules[id]).toEqual({ on: false, active: false, reason: null });

      await fake.setSettings(settings());
      chat = await fake.open();
      expect(chat.tools).toEqual(ALL_TOOLS);
      await stop();
    });
  }

  it("gives no guide lines with the guide off, and keeps the tools", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    await fake.setSettings(settings(["guide"]));
    const chat = await fake.open();
    expect(chat.tools).toEqual(ALL_TOOLS);
    expect(chat.prompt).toBe("");
    await stop();
  });

  it("answers 'off' from a tool a chat still holds after its part was switched off", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const hook = fake.hooks.get("agent.open.before")!;
    const result = (await hook({ request: { purpose: "interactive", workspaceId: "w1", provider: "claude", labels: {}, tools: [] } }, {})) as {
      tools: { name: string; execute(input: unknown, context: unknown): Promise<{ isError?: boolean; text?: string }> }[];
    };
    await fake.setSettings(settings(["pins", "status", "questions", "tasks"]));
    const context = { agent: { id: "a1", workspaceId: "w1", title: null }, paseo: fake.paseo, signal: new AbortController().signal };
    for (const [name, input, words] of [
      ["pins_list", {}, "Pins is off"],
      ["status_set", { text: "Testing" }, "Status is off"],
      ["question_ask", { question: "A or B?", options: ["A", "B"], recommended: 0 }, "Questions is off"],
      ["tasks_list", {}, "Tasks is off"],
    ] as const) {
      const answer = await result.tools.find((t) => t.name === name)!.execute(input, context);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain(words);
    }
    await stop();
  });

  it("keeps Pins off, with the reason, while the registry Pins plugin is on", async () => {
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ pluginsEnabled: true, plugins: { "paseo-pins": { enabled: true, path: "/nowhere" } } }));
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const state = fake.subscribe("plaza.state");
    const chat = await fake.open();
    expect(chat.tools).toEqual(ALL_TOOLS.filter((t) => !PIN_TOOLS.includes(t)));
    expect((state.events.at(-1) as PlazaState).modules.pins).toEqual({ on: true, active: false, reason: PINS_BLOCKED });
    await stop();
  });

  it("gives history opens nothing, and no lines to a provider that ignores them", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    expect(await fake.open({ purpose: "history" })).toEqual({ tools: [], prompt: "" });
    const state = fake.subscribe("plaza.state");
    expect((await fake.open({ provider: "codex", capabilities: { appendSystemPrompt: false } })).prompt).toBe("");
    expect((state.events.at(-1) as PlazaState).guideUnsupported).toEqual(["codex"]);
    await stop();
  });

  it("gives a chat labelled plaza.skip nothing of the parts it names, or of any part with \"all\"", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const some = await fake.open({ labels: { "plaza.skip": "questions, pins" } });
    expect(some.tools).toEqual(ALL_TOOLS.filter((t) => t !== "question_ask" && !PIN_TOOLS.includes(t)));
    expect(some.prompt).toMatch(/- Status:/);
    expect(some.prompt).not.toMatch(/- (Questions|Pins):/);
    expect(await fake.open({ labels: { "plaza.skip": "all" } })).toEqual({ tools: [], prompt: "" });
    const noGuide = await fake.open({ labels: { "plaza.skip": "guide" } });
    expect([noGuide.tools, noGuide.prompt]).toEqual([ALL_TOOLS, ""]);
    await stop();
  });

  it("gives a chat another chat started no question_ask: nobody watches it", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const child = await fake.open({ labels: { "paseo.parent-agent-id": "a9" } });
    expect(child.tools).toEqual(ALL_TOOLS.filter((t) => t !== "question_ask"));
    expect(child.prompt).not.toContain("question_ask");
    expect(child.prompt).toContain("- Pins:");
    await stop();
  });

  it("sends the status placements the user switched on", async () => {
    const fake = fakeServer();
    const stop = contributeServer(fake.server as never);
    await flush();
    const state = fake.subscribe("plaza.state");
    expect((state.events.at(-1) as PlazaState).statusPlaces).toEqual(["row", "composerNoRow"]);
    await fake.setSettings({ modules: { status: { on: true, row: false, composer: true, composerNoRow: false, header: true, footer: true } } });
    expect((state.events.at(-1) as PlazaState).statusPlaces).toEqual(["composer", "header", "footer"]);
    await stop();
  });
});

describe("client modules", () => {
  const state = (on: Partial<Record<ModuleId, boolean>>, statusPlaces: StatusPlace[] = ["row"]): PlazaState => ({
    modules: Object.fromEntries(MODULE_IDS.map((id) => [id, { on: on[id] ?? false, active: on[id] ?? false, reason: null }])) as PlazaState["modules"],
    statusPlaces,
    guideUnsupported: [],
    openOnQuestion: true,
    keepTab: true,
  });
  const kinds = ["pill", "command", "panel", "row", "composer", "footer", "header", "chat-footer", "slash"];
  const snapshot = (fake: ReturnType<typeof fakeClient>) => Object.fromEntries(kinds.map((k) => [k, fake.count(k)]));

  it("adds the Plaza pill, the pins pill, the Command Center entry and Pins counts when Pins is on, removes them when off, and adds them back once", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    // The shared panel and the settings page stay while Plaza runs; the panel says why it's empty.
    expect([fake.count("settings"), fake.count("panel")]).toEqual([1, 1]);
    expect(fake.count("pill")).toBe(0);

    fake.emit("plaza.state", state({ pins: true }));
    expect([fake.count("pill"), fake.count("command"), fake.count("panel")]).toEqual([2, 1, 1]);
    expect(fake.isSubscribed("pins.counts")).toBe(true);

    fake.emit("plaza.state", state({}));
    expect([fake.count("pill"), fake.count("command"), fake.count("panel")]).toEqual([0, 0, 1]);
    expect(fake.isSubscribed("pins.counts")).toBe(false);

    fake.emit("plaza.state", state({ pins: true }));
    fake.emit("plaza.state", state({ pins: true }));
    expect([fake.count("pill"), fake.count("command"), fake.count("panel")]).toEqual([2, 1, 1]);

    stop();
    expect([fake.count("pill"), fake.count("panel"), fake.count("settings")]).toEqual([0, 0, 0]);
  });

  it("takes the pins pill off the screen with the Pins switch, or while the registry Pins plugin is on, and brings it back", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    act(() => fake.emit("plaza.state", state({ pins: true, tasks: true })));
    const item = fake.client.addComposerPillItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; Component: ComponentType<Record<string, unknown>> }).find((c) => c.id === "pins")!;
    let tree!: ReactTestRenderer;
    act(() => void (tree = create(createElement(item.Component, { workspaceId: "w1", agentId: "a1", theme, openPopover: () => {} }))));
    const counts = () => act(() => fake.emit("pins.counts", { chats: { a1: { count: 2, unread: 0, rev: 1 } } }));
    counts();
    expect(JSON.stringify(tree.toJSON())).toContain("2 pins");
    const blocked = state({ tasks: true });
    blocked.modules.pins = { on: true, active: false, reason: PINS_BLOCKED };
    for (const off of [state({ tasks: true }), blocked]) {
      act(() => fake.emit("plaza.state", off));
      expect(tree.toJSON()).toBeNull();
      act(() => fake.emit("plaza.state", state({ pins: true, tasks: true })));
      counts();
      expect(JSON.stringify(tree.toJSON())).toContain("2 pins");
    }
    act(() => tree.unmount());
    stop();
  });

  it("opens Plaza in the right sidebar (the explorer) and shows it, from both Command Center entries", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    const [panel] = fake.client.addWorkspacePanel.mock.calls.at(-1) as unknown as [{ locations: string[]; params: { safeParse(v: unknown): { success: boolean } } }];
    expect(panel.locations).toContain("explorer");
    // Paseo's "+" menu offers only panels that open without params.
    expect(panel.params.safeParse({}).success).toBe(true);
    fake.emit("plaza.state", state({ pins: true, tasks: true }));
    const items = fake.client.addCommandCenterItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; onSelect: (ctx: unknown) => void });
    for (const id of ["open-panel", "add-idea"]) {
      const workspaceLayout = { open: vi.fn(), explorer: { show: vi.fn() } };
      items.find((item) => item.id === id)!.onSelect({ agent: { id: "a1" }, workspaceLayout });
      expect(workspaceLayout.open).toHaveBeenCalledWith(expect.objectContaining({ panelId: "plaza" }), { placement: { type: "explorer" } });
      expect(workspaceLayout.explorer.show).toHaveBeenCalledOnce();
    }
    stop();
  });

  it("registers each part's own UI while it is on, and nothing after it is switched off", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    const empty = snapshot(fake);

    fake.emit("plaza.state", state({ questions: true }));
    expect(fake.count("chat-footer")).toBe(1);
    expect(fake.isSubscribed("questions.open")).toBe(true);

    fake.emit("plaza.state", state({ tasks: true }));
    expect([fake.count("chat-footer"), fake.count("slash"), fake.count("command")]).toEqual([0, 1, 2]);
    expect([fake.isSubscribed("questions.open"), fake.isSubscribed("tasks.counts")]).toEqual([false, true]);

    fake.emit("plaza.state", state({ status: true }));
    expect([fake.count("slash"), fake.count("row"), fake.count("pill")]).toEqual([0, 1, 2]);
    expect(fake.isSubscribed("status.all")).toBe(true);

    fake.emit("plaza.state", state({}));
    expect(snapshot(fake)).toEqual(empty);
    expect(fake.isSubscribed("status.all")).toBe(false);
    stop();
  });

  it("follows the status placement switches without restarting Status", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    // The Plaza and pins pills are two pill items; the status above the message box is a third, after them.
    fake.emit("plaza.state", state({ status: true }, ["row"]));
    expect([fake.count("row"), fake.count("pill"), fake.count("footer")]).toEqual([1, 2, 0]);
    fake.emit("plaza.state", state({ status: true }, ["composer", "footer", "header"]));
    expect([fake.count("row"), fake.count("pill"), fake.count("footer")]).toEqual([0, 3, 1]);
    expect(fake.client.addComposerPillItem.mock.calls.map((call) => ((call as unknown[])[0] as { id: string }).id)).toEqual(["plaza", "pins", "status"]);
    // A header button per workspace with a status.
    fake.emit("status.all", { workspaces: { w1: [entry("a1")], w2: [entry("a2")] } });
    expect(fake.count("header")).toBe(2);
    fake.emit("status.all", { workspaces: { w1: [entry("a1")] } });
    expect(fake.count("header")).toBe(1);
    fake.emit("plaza.state", state({ status: true }, []));
    expect([fake.count("pill"), fake.count("footer"), fake.count("header")]).toEqual([2, 0, 0]);
    stop();
  });

  // Paseo moves composer toolbar items (addComposerItem) into its Features sheet when the toolbar is
  // full, which hid the line in most chats; a pill item stays in the row above the message box.
  it("draws each chat's own status in the pill row above the message box, live", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    fake.emit("plaza.state", state({ status: true }, ["composer"]));
    expect(fake.count("composer")).toBe(0);
    const item = fake.client.addComposerPillItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; Component: ComponentType<Record<string, unknown>> }).find((c) => c.id === "status");
    expect(item).toBeDefined();
    const shown = (agentId: string) => {
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(createElement(item!.Component, { workspaceId: "w1", agentId, theme, openPopover: () => {} }));
      });
      const json = JSON.stringify(tree.toJSON());
      act(() => tree.unmount());
      return json;
    };
    act(() => fake.emit("status.all", { workspaces: { w1: [entry("a1"), { ...entry("a2"), text: "Reading the issue" }] } }));
    expect(shown("a1")).toContain("Running tests");
    // Stored before 0.2.4 with a guessed step: it reads as one line, no step.
    expect(shown("a1")).not.toMatch(/2 of 4|2\/4/);
    expect(shown("a1")).not.toContain("Reading the issue");
    expect(shown("a3")).toBe("null");
    act(() => fake.emit("status.all", { workspaces: { w1: [{ ...entry("a1"), state: "done", summary: "Login fixed" }] } }));
    expect(shown("a1")).toContain("Login fixed");
    stop();
  });

  it("draws it by default only where the workspace has no sidebar row", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    fake.emit("plaza.state", state({ status: true }, ["row", "composerNoRow"]));
    const item = fake.client.addComposerPillItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; Component: ComponentType<Record<string, unknown>> }).find((c) => c.id === "status")!;
    const shown = () => {
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(createElement(item.Component, { workspaceId: "w1", agentId: "a1", theme, openPopover: () => {} }));
      });
      return JSON.stringify(tree.toJSON());
    };
    act(() => fake.emit("status.all", { workspaces: { w1: [entry("a1")] } }));
    workspaces.set("w1", { background: false });
    expect(shown()).toBe("null");
    workspaces.set("w1", { background: true });
    expect(shown()).toContain("Running tests");
    workspaces.clear();
    stop();
  });

  it("shows the chat's own tasks as the bar in the status popover, and no bar without tasks", () => {
    const fake = fakeClient();
    const stop = contributeClient(fake.client as never);
    fake.emit("plaza.state", state({ status: true }, ["composer", "row", "header"]));
    const item = fake.client.addComposerPillItem.mock.calls.map((call) => (call as unknown[])[0] as { id: string; Component: ComponentType<Record<string, unknown>> }).find((c) => c.id === "status")!;
    const popover = (agentId: string) => {
      let Content!: ComponentType<{ theme: typeof theme }>;
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(createElement(item.Component, { workspaceId: "w1", agentId, theme, openPopover: (c: typeof Content) => (Content = c) }));
      });
      act(() => (tree.root.findByProps({ accessibilityRole: "button" }).props as { onPress(): void }).onPress());
      act(() => tree.update(createElement(Content, { theme })));
      const json = JSON.stringify(tree.toJSON());
      act(() => tree.unmount());
      return json;
    };
    act(() => fake.emit("status.all", { workspaces: { w1: [entry("a1"), entry("a2")] }, tasks: { a1: { done: 2, total: 5 } } }));
    expect(popover("a1")).toContain("2 of 5 tasks done");
    expect(popover("a1")).toContain('"accessibilityRole":"progressbar"');
    // Another chat's tasks are not this chat's.
    expect(popover("a2")).not.toContain("tasks done");
    expect(popover("a2")).not.toContain("progressbar");
    // The header says what the chat does in one word, never a step.
    const [header] = fake.client.addHeaderButton.mock.calls.at(-1) as unknown as [{ button: { label: string } }];
    expect(header.button.label).toBe("Working");
    stop();
  });
});

/** As stored before 0.2.4, with the step the agent guessed. */
const entry = (agentId: string) => ({
  agentId,
  chat: "Fix login",
  text: "Running tests",
  step: 2,
  of: 4,
  state: "working" as const,
  summary: null,
  updatedAt: "2026-12-11T10:00:00.000Z",
  history: [],
});

const theme = {
  colors: { accent: "#0af", foreground: "#fff", foregroundMuted: "#999", statusSuccess: "#0f0", border: "#333", surface1: "#111", surface2: "#222" },
};
