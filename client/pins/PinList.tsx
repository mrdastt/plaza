// The list of a chat's pins, in the pins pill's popover and the side panel, grouped by section. A row opens its pin and has
// Keep and Remove; a removed pin can be brought back for 6 s.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { groupPins, isUnread, type Pin, type PinType, pinPlace } from "../../shared/pins";
import { keepPin, listPins, type PinSnapshot, readPins, removePin, undoRemovePin } from "../../shared/rpc";
import type { PartProps } from "../host";
import { FAINT_OPACITY, icon, radius, rows, scaled, space, font, tint, UNDO_MS } from "../ui/tokens";
import type { PinCounts } from "./index";

const TYPE_ICON: Record<PinType, string> = {
  app: "AppWindow",
  review: "GitPullRequest",
  docs: "BookOpen",
  example: "FlaskConical",
  artifact: "FileText",
  link: "Link",
};
const iconFor = (pin: Pin) => (pin.path ? (pin.type === "link" ? "File" : TYPE_ICON[pin.type]) : TYPE_ICON[pin.type]);

const requestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; snapshot: PinSnapshot };

export function makePinList(client: PluginClientContext, counts: PinCounts) {
  return function PinList({ workspaceId, agentId, theme, layout, close }: PartProps) {
    const rev = useSyncExternalStore(counts.subscribe, () => counts.get(agentId).rev, () => 0);
    const [load, setLoad] = useState<Load>({ status: "loading" });
    const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    /** The pin whose actions sheet is open (phone). */
    const [menu, setMenu] = useState<Pin | null>(null);
    const alive = useRef(true);
    useEffect(() => () => void (alive.current = false), []);

    const fetchList = useCallback(() => {
      client.rpc(listPins, { agentId }).then(
        (snapshot) => alive.current && setLoad({ status: "ready", snapshot }),
        () => alive.current && setLoad((old) => (old.status === "ready" ? old : { status: "error" })),
      );
    }, [agentId]);
    useEffect(fetchList, [fetchList, rev]);

    useEffect(() => {
      if (!undo) return;
      const timer = setTimeout(() => {
        setUndo(null);
        counts.setUndoing(agentId, false);
      }, UNDO_MS);
      return () => clearTimeout(timer);
    }, [undo]);
    useEffect(() => () => counts.setUndoing(agentId, false), [agentId]);

    const run = async (work: () => Promise<PinSnapshot>, failed: string) => {
      setFailure(null);
      try {
        const snapshot = await work();
        if (alive.current) setLoad({ status: "ready", snapshot });
      } catch {
        if (alive.current) setFailure(failed);
      }
    };

    // Updates the user has seen count as read once the list closes.
    const seen = useRef<{ key: string; token: string }[]>([]);
    seen.current =
      load.status === "ready"
        ? load.snapshot.pins.flatMap((pin) => (isUnread(pin) && pin.attention ? [{ key: pin.key, token: pin.attention.token }] : []))
        : [];
    useEffect(
      () => () => {
        if (seen.current.length) void client.rpc(readPins, { agentId, entries: seen.current }).catch(() => undefined);
      },
      [agentId],
    );

    const open = (pin: Pin) => {
      if (pin.url) void openExternalUrl(pin.url);
      else if (pin.path) {
        client.workspaceLayout(workspaceId).open({ panelId: "paseo/file", params: { path: pin.path } });
        close?.(); // the popover would cover the file
      }
    };

    const muted = theme.colors.foregroundMuted;
    const text = (role: Parameters<typeof font>[1], color: string, extra: object = {}) => ({ ...font(theme, role), color, ...extra });

    if (load.status === "loading")
      return (
        <View style={{ gap: space.s2 }} accessibilityLabel="Loading pins">
          {[0, 1].map((i) => (
            <View key={i} style={{ height: rows.dense, borderRadius: radius.r1, backgroundColor: theme.colors.surface1 }} />
          ))}
        </View>
      );
    if (load.status === "error")
      return (
        <Line theme={theme}>
          <Text style={text("body", muted)}>Couldn't load the pins. </Text>
          <Pressable accessibilityRole="button" onPress={fetchList} hitSlop={space.s2}>
            <Text style={text("label", theme.colors.foreground)}>Retry</Text>
          </Pressable>
        </Line>
      );

    const { snapshot } = load;
    const groups = groupPins(snapshot.pins, snapshot.sections);
    // Every glyph of a row sits in a box one title line tall, so it stays on the title's first line
    // at every interface size and however the title wraps. Icons grow with the interface size.
    const line = font(theme, "body").lineHeight ?? 20;
    const glyph = (name: string, size: number, color: string) => (
      <View style={{ height: line, justifyContent: "center" }}>
        <Icon name={name} size={size} color={color} />
      </View>
    );
    // The title's first line is centred in the touch row on a phone, so the actions line up with it.
    const padTop = layout.compact ? Math.max(space.s2, (rows.touch - line) / 2) : space.s2;
    // Desktop: Keep and × are icon buttons that grow with the text; phone: one 44 px "⋯".
    const action = layout.compact ? rows.touch : scaled(theme, 24);
    const actionTop = Math.max(0, padTop + line / 2 - action / 2);
    const typeIcon = scaled(theme, icon.row);
    const actionIcon = scaled(theme, icon.inline);

    const keep = (pin: Pin) =>
      void run(
        () => client.rpc(keepPin, { agentId, key: pin.key, instanceId: pin.instanceId, kept: !pin.kept }),
        "Couldn't change Keep. Try again.",
      );
    const remove = (pin: Pin) => {
      // Before the call: the new count can arrive first, and the last pin would take the list and its Undo along.
      counts.setUndoing(agentId, true);
      let removed = false;
      void run(async () => {
        const result = await client.rpc(removePin, { agentId, key: pin.key, instanceId: pin.instanceId, requestId: requestId() });
        removed = !!result.removal;
        if (alive.current) setUndo(result.removal);
        return result;
      }, "Couldn't remove the pin. Try again.").then(() => removed || counts.setUndoing(agentId, false));
    };
    const keepLabel = (pin: Pin) =>
      pin.kept ? `${pin.title} is kept. Press to let the chat remove it again` : `Keep ${pin.title}, so the chat can't remove it`;

    const row = (pin: Pin) => {
      const unread = isUnread(pin);
      // On a phone Keep lives in the ⋯ sheet, so a kept pin says so on its place line.
      const meta = [pinPlace(pin), pin.source === "repo" ? "From the project's pins file" : layout.compact && pin.kept ? "Kept" : null]
        .filter(Boolean)
        .join(" · ");
      return (
        // One line of glyphs: the type icon, the title, then the open cue and the actions together at
        // the end, all on the title's first line. The actions never wrap under the pin.
        <View key={pin.instanceId} style={{ flexDirection: "row", alignItems: "flex-start", gap: space.s1 }}>
          <Pressable
            accessibilityRole={pin.url ? "link" : "button"}
            accessibilityLabel={`${pin.title}, ${pin.path ? "open the file" : "open the link"}`}
            onPress={() => open(pin)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
              flex: 1,
              minWidth: 0,
              minHeight: layout.compact ? rows.touch : rows.dense,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: space.s2,
              paddingTop: padTop,
              paddingBottom: space.s2,
              paddingHorizontal: space.s2,
              marginHorizontal: -space.s2,
              borderRadius: radius.r2,
              backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
            })}
          >
            {glyph(iconFor(pin), typeIcon, muted)}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={text("body", theme.colors.foreground)} numberOfLines={2}>
                {pin.title}
              </Text>
              <Text style={text("meta", muted)} numberOfLines={1}>
                {meta}
              </Text>
              {unread && pin.attention ? (
                <View style={{ flexDirection: "row", gap: space.s2, marginTop: space.s1 }}>
                  <View style={{ width: 2, borderRadius: 1, backgroundColor: theme.colors.accent }} />
                  <Text style={text("meta", theme.colors.foreground, { flex: 1 })} numberOfLines={3}>
                    {pin.attention.reason}
                  </Text>
                </View>
              ) : null}
            </View>
            {/* The open cue: its own column at the end of the row, never inline after the title. A link
                leaves Paseo (arrow out); a file opens in Paseo's file view (chevron). */}
            {glyph(pin.url ? "ArrowUpRight" : "ChevronRight", scaled(theme, icon.inline), muted)}
          </Pressable>
          {pin.source !== "agent" ? null : layout.compact ? (
            <View style={{ marginTop: actionTop }}>
              <IconButton theme={theme} size={action} iconSize={actionIcon} name="Ellipsis" label={`Actions for ${pin.title}`} onPress={() => setMenu(pin)} />
            </View>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", marginTop: actionTop }}>
              <IconButton
                theme={theme}
                size={action}
                iconSize={actionIcon}
                name="Pin"
                label={keepLabel(pin)}
                tip={pin.kept ? "Kept" : "Keep"}
                active={pin.kept}
                onPress={() => keep(pin)}
              />
              {pin.kept ? (
                // Holds the × column so a kept pin's toggle stays in line with the others.
                <View style={{ width: action }} />
              ) : (
                <IconButton theme={theme} size={action} iconSize={actionIcon} name="X" label={`Remove ${pin.title}`} tip="Remove" onPress={() => remove(pin)} />
              )}
            </View>
          )}
        </View>
      );
    };

    return (
      <View style={{ gap: space.s1 }}>
        {snapshot.repoError ? (
          <Line theme={theme}>
            <Icon name="TriangleAlert" size={icon.inline} color={theme.colors.statusWarning} />
            <Text style={text("meta", theme.colors.foreground, { flex: 1 })}>{snapshot.repoError}</Text>
          </Line>
        ) : null}
        {!snapshot.on ? (
          <Text style={text("body", muted)}>Pins is off in Plaza settings.</Text>
        ) : groups.length === 0 && undo ? null : groups.length === 0 ? (
          <Text style={text("body", muted)}>
            No pins yet. When this chat makes something you will want to open again, a preview, a pull request or a report, it pins it here.
          </Text>
        ) : (
          groups.map((group) => (
            <View key={group.section?.key ?? "-"} style={{ gap: 0 }}>
              {group.section ? (
                <Text style={text("meta", muted, { marginTop: space.s2, opacity: FAINT_OPACITY })} numberOfLines={1}>
                  {group.section.title}
                </Text>
              ) : null}
              {group.pins.map(row)}
            </View>
          ))
        )}
        {layout.compact ? (
          <Modal title="Pin" open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
            <Modal.Content>
              <Text style={text("body", theme.colors.foreground)} numberOfLines={3}>
                {menu?.title}
              </Text>
              <View>
                <MenuRow
                  theme={theme}
                  name={menu?.kept ? "PinOff" : "Pin"}
                  text={menu?.kept ? "Unkeep: the chat may remove it" : "Keep: the chat can't remove it"}
                  label={menu ? keepLabel(menu) : ""}
                  onPress={() => {
                    if (menu) keep(menu);
                    setMenu(null);
                  }}
                />
                {menu?.kept ? null : (
                  <MenuRow
                    theme={theme}
                    name="X"
                    text="Remove"
                    label={menu ? `Remove ${menu.title}` : ""}
                    danger
                    onPress={() => {
                      if (menu) remove(menu);
                      setMenu(null);
                    }}
                  />
                )}
              </View>
            </Modal.Content>
          </Modal>
        ) : null}
        {undo ? (
          <Line theme={theme}>
            <Text style={text("meta", muted, { flex: 1 })} numberOfLines={1}>
              Removed “{undo.title}”
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={space.s2}
              onPress={() => {
                const id = undo.id;
                setUndo(null);
                void run(() => client.rpc(undoRemovePin, { agentId, removalId: id }), "Couldn't bring the pin back.").then(() => counts.setUndoing(agentId, false));
              }}
            >
              <Text style={text("label", theme.colors.foreground)}>Undo</Text>
            </Pressable>
          </Line>
        ) : null}
        {failure ? <Text style={text("meta", theme.colors.statusDanger)}>{failure}</Text> : null}
      </View>
    );
  };
}

function Line({ theme, children }: { theme: PartProps["theme"]; children: ReactNode }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.s2,
        paddingVertical: space.s2,
        paddingHorizontal: space.s3,
        borderRadius: radius.r2,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {children}
    </View>
  );
}

/** Gives a control the browser's tooltip on web (React Native Web hands refs the DOM node). */
const tipRef = (tip: string) => (node: unknown) => {
  const element = node as { setAttribute?(name: string, value: string): void } | null;
  if (Platform.OS === "web" && typeof element?.setAttribute === "function") element.setAttribute("title", tip);
};

/** An icon-only button. `active` (Keep while kept) tints it with the accent. */
function IconButton(props: {
  theme: PartProps["theme"];
  size: number;
  iconSize: number;
  name: string;
  label: string;
  tip?: string;
  active?: boolean;
  onPress(): void;
}) {
  const { colors } = props.theme;
  return (
    <Pressable
      ref={tipRef(props.tip ?? props.label)}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={props.active === undefined ? undefined : { selected: props.active }}
      onPress={props.onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radius.r1,
        backgroundColor: props.active ? `${colors.accent}${tint.chip}` : hovered ? colors.surface2 : "transparent",
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Icon name={props.name} size={props.iconSize} color={props.active ? colors.accent : colors.foregroundMuted} />
    </Pressable>
  );
}

/** A row of the phone's pin actions sheet; Remove in the danger colour. */
function MenuRow(props: { theme: PartProps["theme"]; name: string; text: string; label: string; danger?: boolean; onPress(): void }) {
  const { colors } = props.theme;
  const color = props.danger ? colors.statusDanger : colors.foreground;
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.s2,
        minHeight: rows.touch,
        paddingHorizontal: space.s2,
        borderRadius: radius.r1,
        backgroundColor: pressed ? colors.surface2 : "transparent",
      })}
    >
      <Icon name={props.name} size={scaled(props.theme, icon.inline)} color={props.danger ? color : colors.foregroundMuted} />
      <Text style={{ ...font(props.theme, "label"), color }}>{props.text}</Text>
    </Pressable>
  );
}
