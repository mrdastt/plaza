// The Status part: the chat's status in the Plaza panel, plus the placements switched on in
// settings (the user picks): a sidebar row badge, a line above the message box, a
// workspace header button and a sidebar footer summary.
import type {
  PluginButtonContentProps,
  PluginComposerPillItemProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { useWorkspace } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { StatusPlace } from "../../shared/settings";
import { earlierLines, type StatusEntry } from "../../shared/status";
import { statusAll } from "../../shared/rpc";
import type { PartProps, PlazaHost } from "../host";
import { Live, plural, useLive } from "../live";
import type { ClientModule } from "../runner";
import { WorkingDot } from "../ui/controls";
import { keepSubscribed } from "../subscribe";
import { space, font } from "../ui/tokens";
import { progressLive, type StatusMap, statusLive, workspaceStatus } from "./store";
import { STATE_ICON, stateWord, StatusCard, StatusLine, statusSentence, statusWords, WAITING_ICON } from "./views";

/** A header button's or row's words: short. */
const shortLabel = (entry: Pick<StatusEntry, "text" | "state" | "summary">, max = 32) => {
  const words = statusWords(entry);
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
};

/** The places Paseo has a slot for; "composer" serves both settings about the message box. */
type Place = Exclude<StatusPlace, "composerNoRow">;

const ROW_TONE = { working: "info", done: "success", stopped: "muted" } as const;
const iconOf = (entry: StatusEntry) => (entry.state !== "working" ? STATE_ICON[entry.state] : entry.waitingOn ? WAITING_ICON : "Activity");

export function statusClientModule(client: PluginClientContext, host: PlazaHost): ClientModule {
  let live = statusLive();
  let progress = progressLive();
  let places = new Map<Place, () => void>();
  /** Above the message box in every chat; else only where the workspace has no sidebar row. */
  const everywhere = new Live(false);

  /** The chat's status: `status.all` sends every chat's, by workspace, for the sidebar rows. */
  const statusOf = (map: StatusMap, agentId: string) => Object.values(map).flat().find((entry) => entry.agentId === agentId);

  function Section({ agentId, theme, folded }: PartProps) {
    const entry = statusOf(useLive(live), agentId);
    const tasks = useLive(progress);
    return entry ? <StatusCard entry={entry} theme={theme} progress={tasks[agentId]} folded={folded} /> : null;
  }

  function RowBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const entry = workspaceStatus(useLive(live), workspaceId);
    if (!entry) return null;
    return <WorkspaceRowBadge icon={iconOf(entry)} label={shortLabel(entry, 28)} tone={ROW_TONE[entry.state]} accessibilityLabel={statusSentence(entry)} />;
  }

  // Above the message box, in the composer's pill row. Not `addComposerItem`: Paseo draws those in
  // the composer's toolbar and moves them all into its Features sheet once the model, thinking and
  // mode controls leave no room, so a status line of a few words vanished from most chats.
  function ComposerStatus({ workspaceId, agentId, openPopover, theme }: PluginComposerPillItemProps) {
    const entry = statusOf(useLive(live), agentId);
    const always = useLive(everywhere);
    // A background workspace has no row in Paseo's sidebar, so its chats' status shows nowhere else.
    const noRow = useWorkspace(workspaceId, (workspace) => workspace.background) === true;
    if (!entry || !(always || noRow)) return null;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${statusSentence(entry)}. Show more`}
        onPress={() => openPopover(({ theme: popoverTheme }) => <ComposerPopover agentId={agentId} theme={popoverTheme} />)}
        style={({ pressed }) => ({
          flexShrink: 1,
          minWidth: 0,
          maxWidth: 420,
          minHeight: 32,
          justifyContent: "center",
          paddingHorizontal: space.s3,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <StatusLine status={entry} theme={theme} />
      </Pressable>
    );
  }

  function ComposerPopover({ agentId, theme }: { agentId: string; theme: PartProps["theme"] }) {
    const entry = statusOf(useLive(live), agentId);
    const tasks = useLive(progress);
    return (
      <ScrollView contentContainerStyle={{ padding: space.s3, minWidth: 280 }}>
        {entry ? <StatusCard entry={entry} theme={theme} progress={tasks[agentId]} /> : <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>This chat has no status now.</Text>}
      </ScrollView>
    );
  }

  function HeaderPopover({ workspaceId, theme }: PluginButtonContentProps) {
    const entry = workspaceStatus(useLive(live), workspaceId);
    const tasks = useLive(progress);
    return (
      <ScrollView contentContainerStyle={{ padding: space.s3, minWidth: 280 }}>
        {entry ? (
          <StatusCard entry={entry} theme={theme} title={entry.chat} progress={tasks[entry.agentId]} />
        ) : (
          <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>No chat here has a status now.</Text>
        )}
      </ScrollView>
    );
  }

  function FooterList({ theme }: { theme: PartProps["theme"] }) {
    const all = Object.values(useLive(live)).flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return (
      <ScrollView contentContainerStyle={{ padding: space.s3, gap: space.s2 }}>
        {all.map((entry) => (
          <View key={entry.agentId} style={{ gap: 2 }}>
            <Text style={{ ...font(theme, "meta"), color: theme.colors.foregroundMuted }} numberOfLines={1}>
              {entry.chat ?? "A chat"}
            </Text>
            <StatusLine status={entry} theme={theme} />
          </View>
        ))}
      </ScrollView>
    );
  }

  function Footer({ theme, openPopover }: PluginSidebarItemProps) {
    const all = Object.values(useLive(live)).flat();
    const active = all.filter((e) => e.state === "working").length;
    const waiting = all.filter((e) => e.state === "working" && e.waitingOn).length;
    const working = active - waiting;
    if (!all.length) return null;
    const stopped = all.filter((e) => e.state === "stopped").length;
    const done = all.length - active - stopped;
    const label = working
      ? `${plural(working, "chat")} working`
      : waiting
      ? `${plural(waiting, "chat")} waiting`
      : !stopped
        ? `${plural(done, "chat")} finished`
        : !done
          ? `${plural(stopped, "chat")} stopped`
          : `${done} finished, ${stopped} stopped`;
    const Mark = ({ size }: { size: number }) =>
      working ? (
        <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
          <WorkingDot color={theme.colors.accent} size={Math.round(size * 0.5)} />
        </View>
      ) : null;
    return <SidebarRow icon={working ? Mark : waiting ? WAITING_ICON : "CircleCheck"} label={label} onPress={() => openPopover((p) => <FooterList theme={p.theme} />)} />;
  }

  // One header button per workspace with a status; kept in step with the status stream.
  function headerButtons(): () => void {
    const buttons = new Map<string, PluginButtonRegistration>();
    const sync = () => {
      const map: StatusMap = live.get();
      for (const [workspaceId, button] of buttons)
        if (!workspaceStatus(map, workspaceId)) {
          button.remove();
          buttons.delete(workspaceId);
        }
      for (const workspaceId of Object.keys(map)) {
        const entry = workspaceStatus(map, workspaceId);
        if (!entry) continue;
        // The header has room for one word; the popover has the rest.
        const look = { title: statusSentence(entry), label: stateWord(entry), icon: iconOf(entry) };
        const button = buttons.get(workspaceId);
        if (button) button.update(look);
        else
          buttons.set(
            workspaceId,
            client.addHeaderButton({ id: "status", workspaceId, button: { ...look, behavior: { kind: "popover", Content: HeaderPopover } } }),
          );
      }
    };
    const unsubscribe = live.subscribe(sync);
    sync();
    return () => {
      unsubscribe();
      for (const button of buttons.values()) button.remove();
      buttons.clear();
    };
  }

  const register: Record<Place, () => (() => void) | null> = {
    row: () =>
      typeof client.addWorkspaceRowBadgeItem === "function"
        ? client.addWorkspaceRowBadgeItem({ id: "status", title: "Chat status", icon: "Activity", Component: RowBadge })
        : null,
    composer: () =>
      typeof client.addComposerPillItem === "function"
        ? client.addComposerPillItem({ id: "status", title: "Chat status", Component: ComposerStatus })
        : null,
    header: () => (typeof client.addHeaderButton === "function" ? headerButtons() : null),
    footer: () =>
      typeof client.addSidebarFooterItem === "function"
        ? client.addSidebarFooterItem({ id: "status", title: "Chat status", Component: Footer })
        : null,
  };

  return {
    id: "status",
    start() {
      live = statusLive();
      progress = progressLive();
      places = new Map();
      const handle = keepSubscribed(
        client,
        statusAll,
        (event) => {
          live.set(event.workspaces);
          progress.set(event.tasks ?? {});
        },
        "status updates",
      );
      const removePart = host.add({
        id: "status",
        name: "Status",
        icon: "Activity",
        pillLabel: () => "",
        // The status never makes the pill appear: it has its own placements.
        count: () => 0,
        // No count on its header: a chat has one status.
        hasContent: (agentId) => statusOf(live.get(), agentId) !== undefined,
        subscribe: live.subscribe,
        Section,
        // Folding keeps what the chat is doing now, and its bar.
        folds: {
          what: "earlier",
          has: (agentId) => {
            const entry = statusOf(live.get(), agentId);
            return !!entry && earlierLines(entry).length > 0;
          },
        },
      });
      return () => {
        handle?.();
        removePart();
        for (const cleanup of places.values()) cleanup();
        places.clear();
      };
    },
    configure(state) {
      const want = new Set(state.statusPlaces);
      everywhere.set(want.has("composer"));
      if (want.has("composerNoRow")) want.add("composer");
      for (const place of Object.keys(register) as Place[]) {
        const cleanup = places.get(place);
        if (want.has(place) && !cleanup) {
          const added = register[place]();
          if (added) places.set(place, added);
        } else if (!want.has(place) && cleanup) {
          places.delete(place);
          cleanup();
        }
      }
    },
  };
}

