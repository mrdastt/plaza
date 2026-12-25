// Every test file gets a folder of its own, gone when it ends: Plaza never sees the data of a Paseo that runs here.
// React Native and Paseo's UI kit don't load under Node; tests render plain host elements.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, vi } from "vitest";

const folder = mkdtempSync(path.join(tmpdir(), "plaza-tests-"));
process.env.PLAZA_TEST_DIR = folder;
process.env.PASEO_HOME = path.join(folder, "home");
process.env.PASEO_PINS_DATA_DIR = path.join(folder, "their-pins");
for (const dir of [process.env.PASEO_HOME, process.env.PASEO_PINS_DATA_DIR]) mkdirSync(dir);
afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  ScrollView: "ScrollView",
  AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
  Animated: {
    Value: class {
      setValue() {}
    },
    View: "Animated.View",
    loop: () => ({ start: () => {}, stop: () => {} }),
    sequence: () => ({}),
    timing: () => ({ start: () => {}, stop: () => {} }),
  },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: (props: { name: string }) => `icon:${props.name}`,
  ComposerPill: "ComposerPill",
  ScrollView: "ScrollView",
  ExternalLink: "ExternalLink",
  Loading: "Loading",
  SettingsCard: "SettingsCard",
  SettingsRow: "SettingsRow",
  SettingsSection: "SettingsSection",
  SettingsSwitch: "SettingsSwitch",
  SettingsAction: "SettingsAction",
  Modal: Object.assign(() => null, { Content: () => null }),
  TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client", async (original) => {
  const { workspaces } = await import("./workspaces");
  return {
    ...(await original<object>()),
    useSettings: () => ({ status: "loading" }),
    useAgent: () => undefined,
    useWorkspace: (id: string, select: (workspace: unknown) => unknown) => (workspaces.has(id) ? select(workspaces.get(id)) : null),
  };
});
