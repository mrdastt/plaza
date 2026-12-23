// React Native and Paseo's UI kit don't load under Node; tests render plain host elements.
import { vi } from "vitest";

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
