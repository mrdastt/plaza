// The side panel's Settings writes the same settings document as the settings page, and the Tasks
// row's actions match what the user can do with a task or an idea.
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { plazaSettings } from "../shared/settings";
import type { Task } from "../shared/tasks";
import { rowMeta, taskActions } from "../client/tasks/groups";

const save = vi.fn(async (_values: unknown, _revision: string) => undefined);
const useSettings = vi.fn((_contract: unknown) => ({ status: "ready", revision: "r7", values: {}, saving: false, saveError: null, save }));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: (contract: unknown) => useSettings(contract) }));

const { PanelSettings } = await import("../client/PanelSettings");
const { makeSettingsScreen } = await import("../client/SettingsScreen");

const theme = { colors: new Proxy({}, { get: () => "#888" }) } as never;
const layout = { compact: false } as never;
const client = { subscribe: () => () => {}, openSettings: vi.fn() } as never;

/** Turns Pins off through a surface and returns what was saved. */
function switchPinsOff(root: ReactTestInstance) {
  const pins = root.findAll((node) => (node.type as unknown) === "SettingsSwitch" && node.props.label === "Pins")[0];
  act(() => pins.props.onValueChange(false));
  return save.mock.calls.at(-1);
}

beforeEach(() => {
  save.mockClear();
  useSettings.mockClear();
});

describe("Settings in the side panel", () => {
  it("is folded until opened, then saves the part switches as the settings page does", () => {
    let panel!: ReturnType<typeof create>;
    act(() => void (panel = create(<PanelSettings client={client} theme={theme} layout={layout} />)));
    expect(panel.root.findAll((node) => (node.type as unknown) === "SettingsSwitch")).toHaveLength(0);
    const header = panel.root.findAll((node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel?.startsWith("Plaza settings"))[0];
    act(() => header.props.onPress());
    const fromPanel = switchPinsOff(panel.root);

    const Screen = makeSettingsScreen(client);
    let screen!: ReturnType<typeof create>;
    act(() => void (screen = create(<Screen {...({ theme, layout, host: { label: "workstation" } } as unknown as Parameters<typeof Screen>[0])} />)));
    const fromScreen = switchPinsOff(screen.root);

    expect(fromPanel).toEqual(fromScreen);
    expect(fromPanel?.[0]).toMatchObject({ modules: { pins: { on: false }, tasks: { on: true } } });
    expect(fromPanel?.[1]).toBe("r7");
    expect(useSettings.mock.calls.every(([contract]) => contract === plazaSettings)).toBe(true);
    // The auto-open switch is in both too, on the same document.
    const auto = panel.root.findAll((node) => (node.type as unknown) === "SettingsSwitch" && node.props.label === "Open the panel when a chat asks a question")[0];
    act(() => auto.props.onValueChange(false));
    expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ modules: { questions: { on: true, openPanel: false } } });
    // The panel keeps to the switches: the places and project pins stay on the full page.
    expect(panel.root.findAll((node) => (node.type as unknown) === "SettingsSwitch" && node.props.label === "Status above the message box")).toHaveLength(0);
  });

  it("names the machine, says which rows are set by you, and folds the rare status places under Advanced", () => {
    useSettings.mockImplementation(() => ({ status: "ready", revision: "r7", values: { modules: { status: { composer: true } } }, saving: false, saveError: null, save }));
    const Screen = makeSettingsScreen(client);
    let screen!: ReturnType<typeof create>;
    act(() => void (screen = create(<Screen {...({ theme, layout, host: { label: "workstation" } } as unknown as Parameters<typeof Screen>[0])} />)));
    const row = (type: string, label: string, prop = "label") => screen.root.findAll((node) => (node.type as unknown) === type && node.props[prop] === label)[0];
    expect(JSON.stringify(screen.toJSON())).toContain("These apply to chats on");
    expect(row("SettingsSection", "Plaza on workstation", "title")).toBeDefined();
    expect(row("SettingsSwitch", "Status above the message box").props.hint).toBe("The chat's status in one line, just above where you type ·\u00a0Set by you");
    expect(row("SettingsSwitch", "Pins").props.hint).toMatch(/side panel ·\u00a0Default$/);
    expect(row("SettingsSwitch", "Status in the workspace header")).toBeUndefined();
    act(() => row("SettingsAction", "More places for the status").props.onPress());
    expect(row("SettingsSwitch", "Status in the workspace header").props.value).toBe(false);
  });
});

describe("a task's actions", () => {
  const task = (state: Task["state"], extra: Partial<Task> = {}): Task => ({
    id: "t1", text: "x", state, by: "agent", createdAt: "", updatedAt: "", told: null, edited: null, ...extra,
  });
  const ids = (t: Task) => taskActions(t).map((a) => a.id);

  it("renames, turns an idea into a task, ticks tasks done and back, drops them, and removes last", () => {
    expect(ids(task("idea", { by: "you" }))).toEqual(["rename", "task", "remove"]);
    expect(ids(task("todo"))).toEqual(["rename", "done", "drop", "remove"]);
    expect(ids(task("doing"))).toEqual(["rename", "done", "drop", "remove"]);
    expect(ids(task("done"))).toEqual(["rename", "notDone", "remove"]);
    expect(ids(task("dropped"))).toEqual(["rename", "done", "notDone", "remove"]);
  });

  it("marks a chat's task the user changed as edited by you", () => {
    expect(rowMeta(task("todo", { edited: { at: "x", seen: true } }))).toBe("Edited by you");
    expect(rowMeta(task("todo", { by: "you" }))).toBe("Your idea");
    expect(rowMeta(task("todo"))).toBeNull();
  });
});
