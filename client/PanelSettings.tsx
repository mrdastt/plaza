// The side panel's Settings, at its foot and folded by default: the part switches, saved to the
// same settings document as Settings → Plugins → Plaza (usePlazaSettings), and a link to that page.
import type { PluginClientContext, PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { folds, useFolds } from "./fold";
import { ModuleSwitches, usePlazaSettings } from "./SettingsScreen";
import { font, icon, radius, rows, scaled, space } from "./ui/tokens";

const FOLD = "settings";

export function PanelSettings({ client, theme, layout }: { client: PluginClientContext } & Pick<PluginHostProps, "theme" | "layout">) {
  useFolds(folds);
  const folded = folds.isFolded(FOLD, false, true);
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ gap: space.s1, paddingHorizontal: space.s3, paddingVertical: space.s2, borderRadius: radius.r3, borderWidth: 1, borderColor: theme.colors.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Plaza settings. ${folded ? "Show" : "Hide"}`}
        accessibilityState={{ expanded: !folded }}
        onPress={() => folds.toggle(FOLD, true)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: space.s2,
          minHeight: layout.compact ? rows.touch : 32,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Icon name="Settings" size={scaled(theme, icon.inline)} color={muted} />
        <Text style={{ ...font(theme, "label"), color: muted, flex: 1 }}>Settings</Text>
        <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={scaled(theme, icon.inline)} color={muted} />
      </Pressable>
      {folded ? null : <Body client={client} theme={theme} layout={layout} />}
    </View>
  );
}

function Body({ client, theme, layout }: { client: PluginClientContext } & Pick<PluginHostProps, "theme" | "layout">) {
  const form = usePlazaSettings(client);
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ gap: space.s2, paddingBottom: space.s1 }}>
      {form.status === "loading" ? <Loading /> : null}
      {form.status === "ready" ? <ModuleSwitches form={form} options={false} /> : null}
      {form.status !== "ready" && form.status !== "loading" ? (
        <Text style={{ ...font(theme, "meta"), color: theme.colors.statusDanger }}>Couldn't read the Plaza settings. Open the settings page instead.</Text>
      ) : null}
      {form.status === "ready" && form.saveError ? (
        <Text style={{ ...font(theme, "meta"), color: theme.colors.statusDanger }}>Not saved: {form.saveError}</Text>
      ) : null}
      <Pressable
        accessibilityRole="link"
        onPress={() => client.openSettings("plaza")}
        hitSlop={space.s2}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.s1, minHeight: layout.compact ? rows.touch : 28, opacity: pressed ? 0.7 : 1 })}
      >
        <Text style={{ ...font(theme, "label"), color: muted }}>All Plaza settings</Text>
        <Icon name="ArrowRight" size={scaled(theme, icon.inline)} color={muted} />
      </Pressable>
    </View>
  );
}
