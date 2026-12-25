// The Plaza pill above the message box, the pill of a part that has its own (Pins), and the one Plaza
// side panel. They host the parts of the modules that are on; a pill draws nothing without its parts.
import type {
  PluginClientContext,
  PluginComposerPillItemProps,
  PluginPopoverProps,
  PluginWorkspaceLayout,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useAgent } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { type ReactElement, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { folds, useFolds } from "./fold";
import { hasContent, inPill, type PartProps, partsForChat, pillFor, useHost, type PlazaHost, type PlazaPart } from "./host";
import { addTab, useKeepTab } from "./keep-tab";
import { Live, useLive } from "./live";
import type { Cleanup } from "./runner";
import { PanelSettings } from "./PanelSettings";
import { PLUGIN_ICON } from "../shared/icon";
import type { ModuleId } from "../shared/modules";
import { font, icon, radius, rows, scaled, space, tabular, tint } from "./ui/tokens";

export const PANEL_ID = "plaza";
/** The panel as the workspace layout names it. */
const QUALIFIED_ID = `plaza/${PANEL_ID}`;

/** A part's surface in the side panel: one card per part. */
export const card = (theme: PartProps["theme"]) => ({
  gap: space.s1,
  paddingHorizontal: space.s3,
  paddingVertical: space.s2,
  borderRadius: radius.r3,
  borderWidth: 1,
  borderColor: theme.colors.border,
  backgroundColor: theme.colors.surface1,
});

/** A part's count beside its name: a small chip, amber while it needs the user. */
function CountChip({ count, urgent, theme }: { count: number; urgent: boolean; theme: PartProps["theme"] }) {
  const color = urgent ? theme.colors.statusWarning : theme.colors.foregroundMuted;
  return (
    <View style={{ minWidth: 20, alignItems: "center", paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: urgent ? `${color}${tint.chip}` : theme.colors.surface2 }}>
      <Text style={{ ...font(theme, "micro"), ...tabular, color }}>{count}</Text>
    </View>
  );
}

/** Paseo's own chat tab in a workspace layout. */
const AGENT_PANEL = "paseo/agent";

interface LayoutTabs {
  focusedTabId: string | null;
  tabs: readonly { id: string; panelId: string; params: Readonly<Record<string, string | number | undefined>> }[];
}

/**
 * The chat Plaza's panel follows: the chat in the focused pane, else the last one it followed
 * (`remembered`, while its tab is still open: on a phone or in a split the Plaza tab itself
 * has the focus). Null when no chat is open.
 */
export function chatInFocus(state: LayoutTabs, remembered: string | null): string | null {
  const chatOf = (tab: LayoutTabs["tabs"][number] | undefined) =>
    tab?.panelId === AGENT_PANEL && typeof tab.params.agentId === "string" ? tab.params.agentId : null;
  const focused = chatOf(state.tabs.find((tab) => tab.id === state.focusedTabId));
  if (focused) return focused;
  return remembered && state.tabs.some((tab) => chatOf(tab) === remembered) ? remembered : null;
}

/**
 * Opens the Plaza panel in Paseo's right sidebar (the explorer) and shows it; on a phone that slides in over
 * the chat. A workspace has one Plaza tab: an open one is reused and turns to `agentId`.
 */
export function openPlazaPanel(workspaceLayout: PluginWorkspaceLayout, params: { agentId?: string; focus?: string }) {
  workspaceLayout.open({ panelId: PANEL_ID, params }, { placement: { type: "explorer" } });
  workspaceLayout.explorer.show();
}

/**
 * Keeps one Plaza tab per workspace. `openPlazaPanel` reuses the open one, but Paseo's "+" menu always
 * adds a tab, so the tab that was just shown closes the others.
 */
export function closeOtherPlazaTabs(workspaceLayout: Pick<PluginWorkspaceLayout, "get" | "close">, tabId: string) {
  const plaza = workspaceLayout.get().tabs.filter((tab) => tab.panelId === QUALIFIED_ID);
  // Two tabs shown at once: the first one closed this one already.
  if (!plaza.some((tab) => tab.id === tabId)) return;
  for (const tab of plaza) if (tab.id !== tabId) workspaceLayout.close(tab.id);
}

/** A chat just asked a question: show Plaza in the right sidebar on that chat. Not on a phone:
 * opening a sidebar tab there shows Paseo's sidebar overlay over the chat (seen on app 0.21), and
 * the card is already at the end of the chat. A workspace this app doesn't know is left alone. */
export function revealForQuestion(workspaceLayout: PluginWorkspaceLayout, agentId: string, compact: boolean) {
  if (compact) return;
  folds.set("questions", false);
  try {
    workspaceLayout.open({ panelId: PANEL_ID, params: { agentId } }, { placement: { type: "explorer" } });
    workspaceLayout.explorer.show();
  } catch {
    // PluginWorkspaceUnavailableError: not a workspace on this app.
  }
}

/** The labels of the chat in view; null without one (or before the app knows it). */
function useChatLabels(agentId: string | null) {
  return useAgent(agentId ?? "", (agent) => agent.labels) ?? null;
}

export function startShell(client: PluginClientContext, host: PlazaHost, keepTab: Live<boolean> = new Live(false)): Cleanup {
  /** A part's header: its quiet icon, name and count, its action, and a chevron at the end. Folds
   * the part on press. A part with nothing to fold has no chevron. */
  function Header({ part, folded, empty, fixed, onToggle, props }: { part: PlazaPart; folded: boolean; empty: boolean; fixed: boolean; onToggle(): void; props: PartProps }) {
    const { theme, layout } = props;
    const muted = theme.colors.foregroundMuted;
    // Status has no count: a chat has one status.
    const count = part.count(props.agentId);
    const urgent = part.urgent && count > 0;
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.s1 }}>
        <Pressable
          accessibilityRole={fixed && !empty ? "header" : "button"}
          accessibilityLabel={empty ? `${part.name}, none` : fixed ? part.name : `${part.name}${count > 0 ? `, ${count}` : ""}. ${folded ? "Show" : "Hide"}${part.folds ? ` ${part.folds.what}` : ""}`}
          accessibilityState={fixed && !empty ? undefined : { expanded: !folded, disabled: empty }}
          disabled={fixed}
          onPress={onToggle}
          style={({ pressed }) => ({
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: space.s2,
            minHeight: layout.compact ? rows.touch : 32,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Icon name={part.icon} size={scaled(theme, icon.inline)} color={urgent ? theme.colors.statusWarning : muted} />
          <Text style={{ ...font(theme, "label"), color: empty ? muted : theme.colors.foreground, flexShrink: 1 }} numberOfLines={1}>
            {part.name}
          </Text>
          {count > 0 ? <CountChip count={count} urgent={!!urgent} theme={theme} /> : null}
          <View style={{ flex: 1 }} />
          {fixed ? null : <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={scaled(theme, icon.inline)} color={muted} />}
        </Pressable>
        {part.HeaderAction ? <part.HeaderAction {...props} /> : null}
      </View>
    );
  }

  /** One part. In the side panel a card of its own: header, then its section unless folded (Status
   * folds only its earlier lines). In the popover a flat group. `lead`: what the user pressed the pill for; it
   * opens unfolded, whatever fold was remembered. */
  function Part({ part, lead = false, props }: { part: PlazaPart; lead?: boolean; props: PartProps }) {
    useFolds(folds);
    const { theme } = props;
    const empty = !hasContent(part, props.agentId);
    const panel = props.place === "panel";
    const [closed, setClosed] = useState(false);
    const folded = lead ? empty || closed : folds.isFolded(part.id, empty);
    const fixed = empty || (!!part.folds && !part.folds.has(props.agentId));
    return (
      <View style={panel ? card(theme) : { gap: space.s1 }}>
        <Header part={part} folded={folded} empty={empty} fixed={fixed} onToggle={() => (lead ? setClosed(!closed) : folds.toggle(part.id))} props={props} />
        {empty || (folded && !part.folds) ? null : (
          <View style={panel ? { paddingBottom: space.s1 } : { paddingLeft: icon.inline + space.s2 }}>
            <part.Section {...props} folded={folded} />
          </View>
        )}
      </View>
    );
  }

  function PopoverBody(props: PluginPopoverProps & { workspaceId: string; agentId: string; own?: ModuleId }) {
    const { theme, layout, workspaceId, agentId, own, close } = props;
    // The popover lists its pill's parts that have a count, plus Tasks for its Add idea action, Pins
    // while its last pin can be brought back, and Questions while it shows an answer that came too late.
    const mine = inPill(partsForChat(useHost(host), useChatLabels(agentId)), own);
    const named = pillFor(mine, agentId, own)?.part;
    const parts = mine.filter((part) => part.HeaderAction || part.count(agentId) > 0 || ((part.ownPill || part.urgent) && hasContent(part, agentId)));
    const isLead = (part: PlazaPart) => part.id === named || !!part.ownPill;
    return (
      <View style={{ flex: 1, minHeight: 0 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: space.s3, paddingVertical: space.s2, gap: space.s2 }}>
          {parts.map((part) => (
            <Part key={part.id} part={part} lead={isLead(part)} props={{ ...props, place: "popover", close }} />
          ))}
          {parts.length ? null : <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>{own && mine.length ? `No ${mine[0].name.toLowerCase()} now.` : "Nothing is waiting for you."}</Text>}
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            close();
            for (const part of parts) if (isLead(part)) folds.set(part.id, false);
            openPlazaPanel(client.workspaceLayout(workspaceId), { agentId });
          }}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: space.s2,
            minHeight: layout.compact ? rows.touch : rows.dense,
            paddingHorizontal: space.s3,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Icon name="PanelRight" size={icon.inline} color={theme.colors.foregroundMuted} />
          <Text style={{ ...font(theme, "label"), color: theme.colors.foreground }}>Open in side panel</Text>
        </Pressable>
      </View>
    );
  }

  // One popover component per pill and chat, made once: the popover then knows its workspace and chat on
  // apps that don't pass them yet.
  const popovers = new Map<string, (props: PluginPopoverProps) => ReactElement>();
  const popoverFor = (workspaceId: string, agentId: string, own?: ModuleId) => {
    const key = `${workspaceId}\n${agentId}\n${own ?? ""}`;
    let Popover = popovers.get(key);
    if (!Popover) {
      Popover = (props: PluginPopoverProps) => <PopoverBody {...props} workspaceId={workspaceId} agentId={agentId} own={own} />;
      popovers.set(key, Popover);
    }
    return Popover;
  };

  function Pill({ workspaceId, agentId, openPopover, theme, own }: PluginComposerPillItemProps & { own?: ModuleId }) {
    // The Plaza pill keeps the tab: it is mounted in every chat, also while it shows nothing.
    const keep = useLive(keepTab);
    useKeepTab({ on: keep && !own, workspaceId, open: () => addTab(client.workspaceLayout(workspaceId), PANEL_ID, QUALIFIED_ID) });
    const all = useHost(host);
    const parts = partsForChat(all, useChatLabels(agentId));
    useEffect(() => {
      for (const part of parts) part.ensure?.(agentId);
    }, [parts.map((p) => p.id).join(","), agentId]);
    const pill = pillFor(parts, agentId, own);
    const warning = theme.colors.statusWarning;
    const name = pill?.icon ?? "LayoutList";
    // Amber while a question waits: the icon takes the warning colour.
    const UrgentIcon = useMemo(
      () =>
        function UrgentIcon({ size }: { size: number }) {
          return <Icon name={name} size={size} color={warning} />;
        },
      [name, warning],
    );
    if (!pill) return null;
    return (
      <ComposerPill
        icon={pill.urgent ? UrgentIcon : pill.icon}
        label={pill.label}
        title={`${pill.title}. Open the list`}
        onPress={() => openPopover(popoverFor(workspaceId, agentId, own))}
      />
    );
  }

  function Panel(props: PluginWorkspacePanelProps<{ agentId?: string; focus?: string }>) {
    const { theme, layout, workspaceId, params, revision, tab } = props;
    const parts = useHost(host);
    // Follows the chat on screen. Opened from "+" it has no chat; from the pill or the Command
    // Center it starts on the chat it was opened from.
    const workspaceLayout = useMemo(() => client.workspaceLayout(workspaceId), [workspaceId]);
    const state = useSyncExternalStore(workspaceLayout.subscribe, workspaceLayout.get);
    useEffect(() => closeOtherPlazaTabs(workspaceLayout, tab.id), [workspaceLayout, tab.id]);
    const [remembered, setRemembered] = useState<string | null>(params.agentId ?? null);
    useEffect(() => {
      if (params.agentId) setRemembered(params.agentId);
    }, [params.agentId, revision]);
    const agentId = chatInFocus(state, remembered);
    // A new open with focus "idea" (Command Center) focuses the field again, in the chat it was opened for.
    const focus = params.focus && params.agentId === agentId ? `${params.focus}:${revision}` : undefined;
    useEffect(() => {
      if (agentId) setRemembered(agentId);
    }, [agentId]);
    const visible = partsForChat(parts, useChatLabels(agentId));
    useEffect(() => {
      if (agentId) for (const part of visible) part.ensure?.(agentId);
    }, [visible.map((p) => p.id).join(","), agentId]);
    // Parts with nothing in them aren't drawn, but for the header of one that has an action (Add idea).
    const drawn = agentId ? visible.filter((part) => part.HeaderAction || hasContent(part, agentId)) : [];
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{ paddingHorizontal: space.s4, paddingVertical: space.s3, gap: space.s3 }}
      >
        {parts.length === 0 ? (
          <View style={{ gap: space.s3, alignItems: "flex-start" }}>
            <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>{host.note}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => client.openSettings("plaza")}
              style={({ pressed }) => ({
                minHeight: layout.compact ? rows.touch : rows.dense,
                justifyContent: "center",
                paddingHorizontal: space.s3,
                borderRadius: radius.r2,
                backgroundColor: theme.colors.surface2,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text style={{ ...font(theme, "label"), color: theme.colors.foreground }}>Open Plaza settings</Text>
            </Pressable>
          </View>
        ) : null}
        {parts.length > 0 && !agentId ? (
          <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>Open a chat to see its status, questions, pins and tasks.</Text>
        ) : null}
        {agentId && visible.length > 0 && !visible.some((part) => hasContent(part, agentId)) ? (
          <Text style={{ ...font(theme, "body"), color: theme.colors.foregroundMuted }}>Nothing here yet. It fills in while the chat works.</Text>
        ) : null}
        {agentId
          ? drawn.map((part) => (
              // Keyed by chat: nothing of the chat before stays on screen while the next one loads.
              <Part key={`${agentId}\n${part.id}`} part={part} props={{ ...props, agentId, place: "panel", focus }} />
            ))
          : null}
        <PanelSettings client={client} theme={theme} layout={layout} />
      </ScrollView>
    );
  }

  // The panel stays registered while Plaza runs, so a tab of it never turns into Paseo's
  // "Plugin unavailable"; with no part on it says why. The pill and the Command Center entry
  // exist only while a part does. A workspace panel, not an agent panel: Paseo lists only
  // panels that open without a chat in the right sidebar's "+" menu. One tab per workspace.
  const removePanel = client.addWorkspacePanel({
    id: PANEL_ID,
    title: "Plaza",
    icon: PLUGIN_ICON,
    locations: ["explorer", "workspace"],
    // Pin rows (title, Keep, ×), headers and the idea field stay readable down to this width.
    minWidth: 280,
    params: z.object({ agentId: z.string().optional(), focus: z.string().max(16).optional() }),
    Component: Panel,
  });
  const register = (): Cleanup[] => {
    const cleanups: Cleanup[] = [];
    // Older apps have no composer pill items; the panel and the Command Center entry still work.
    if (typeof client.addComposerPillItem === "function")
      cleanups.push(
        client.addComposerPillItem({ id: "plaza", title: "Plaza", Component: Pill }),
        // Paseo keeps this order in its row: registered here, before any part's own items, a long status
        // can't push the pins pill off a phone's screen. It draws nothing while Pins is off.
        client.addComposerPillItem({ id: "pins", title: "Pins", Component: (props) => <Pill {...props} own="pins" /> }),
      );
    cleanups.push(
      client.addCommandCenterItem({
        id: "open-panel",
        title: "Open Plaza",
        icon: PLUGIN_ICON,
        keywords: ["plaza", "status", "questions", "pins", "tasks", "panel"],
        context: "agent",
        onSelect: ({ agent, workspaceLayout }) =>
          openPlazaPanel(workspaceLayout, { agentId: agent.id }),
      }),
    );
    return cleanups;
  };

  let registered: Cleanup[] | null = null;
  const unregister = () => {
    for (const cleanup of registered ?? []) cleanup();
    registered = null;
  };
  const sync = () => {
    if (host.size > 0 && !registered) registered = register();
    else if (host.size === 0 && registered) unregister();
  };
  const unsubscribe = host.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    unregister();
    removePanel();
  };
}

