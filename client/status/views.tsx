// How a status reads: a breathing dot while the chat works, a check with the summary when it is
// done, a pause mark when its turn ended without finishing. The only progress shown is the chat's
// own tasks, counted ("2 of 5 tasks done"), never a step the agent guessed.
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { Animated, Text, View } from "react-native";
import { earlierLines, type StatusEntry, type StatusState, type TaskProgress } from "../../shared/status";
import type { PartProps } from "../host";
import { plural } from "../live";
import { LineIcon, WorkingDot } from "../ui/controls";
import { useReducedMotion } from "../ui/motion";
import { bar, breaks, font, icon, isLarge, radius, space, tabular, tint, wrap } from "../ui/tokens";

type Theme = PartProps["theme"];

export const STATE_ICON: Record<Exclude<StatusState, "working">, string> = { done: "CircleCheck", stopped: "CirclePause" };

export const WAITING_ICON = "Hourglass";

/** The words a short placement shows: the summary once done, else what the chat is doing. */
export const statusWords = (s: { text: string; state: StatusState; summary?: string | null }) =>
  s.state === "done" ? (s.summary ?? s.text) : s.text;

const STATE_WORD: Record<StatusState, string> = { working: "Working", done: "Done", stopped: "Stopped" };

/** The state in a word. A chat whose turn is over while work it started runs is waiting. */
export const stateWord = (s: { state: StatusState; waitingOn?: number }) => (s.state === "working" && s.waitingOn ? "Waiting" : STATE_WORD[s.state]);

/** For screen readers and tooltips: says the state too, once. */
export function statusSentence(s: { text: string; state: StatusState; summary?: string | null; waitingOn?: number }) {
  const head = stateWord(s);
  const words = statusWords(s);
  return words === STATE_WORD[s.state] ? head : `${head}: ${words}`;
}

export function StateMark({ state, waiting, theme, size = icon.inline }: { state: StatusState; waiting?: boolean; theme: Theme; size?: number }) {
  if (state === "working" && waiting)
    return (
      <View style={{ width: size, height: size, flexShrink: 0 }}>
        <Icon name={WAITING_ICON} size={size} color={theme.colors.accent} />
      </View>
    );
  if (state === "working")
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <WorkingDot color={theme.colors.accent} size={Math.round(size * 0.55)} />
      </View>
    );
  // In a box: beside a long status the bare icon would shrink to a dot.
  return (
    <View style={{ width: size, height: size, flexShrink: 0 }}>
      <Icon name={STATE_ICON[state]} size={size} color={state === "done" ? theme.colors.statusSuccess : theme.colors.foregroundMuted} />
    </View>
  );
}

/** One line: mark and words. Used above the composer and in lists. */
export function StatusLine(props: {
  status: { text: string; state: StatusState; summary?: string | null; waitingOn?: number };
  theme: Theme;
  prefix?: string | null;
}) {
  const { status, theme } = props;
  return (
    <View accessible accessibilityLabel={statusSentence(status)} style={{ flexDirection: "row", alignItems: "center", gap: space.s2, minWidth: 0 }}>
      <StateMark state={status.state} waiting={!!status.waitingOn} theme={theme} />
      <Text style={{ ...font(theme, "body"), color: theme.colors.foreground, flexShrink: 1 }} numberOfLines={1}>
        {props.prefix ? <Text style={{ color: theme.colors.foregroundMuted }}>{props.prefix} </Text> : null}
        {statusWords(status)}
      </Text>
    </View>
  );
}

export const progressLabel = (p: TaskProgress) => `${Math.min(p.done, p.total)} of ${p.total} ${p.total === 1 ? "task" : "tasks"} done`;

/** A state's colour: the running accent, success once done, muted when stopped. */
const stateColor = (state: StatusState, theme: Theme) =>
  state === "working" ? theme.colors.accent : state === "done" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;

/** The state as a small tinted chip: mark and word ("Working", "Waiting", "Done", "Stopped"). The mark
 * and the tint have the colour, the word stays readable. */
export function StateChip({ entry, theme }: { entry: Pick<StatusEntry, "state" | "waitingOn">; theme: Theme }) {
  const { state } = entry;
  const color = stateColor(state, theme);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: space.s1,
        paddingLeft: space.s1,
        paddingRight: space.s2,
        paddingVertical: 2,
        borderRadius: radius.pill,
        backgroundColor: `${color}${tint.chip}`,
      }}
    >
      <StateMark state={state} waiting={!!entry.waitingOn} theme={theme} size={icon.inline} />
      <Text style={{ ...font(theme, "micro"), color: theme.colors.foreground }}>{stateWord(entry)}</Text>
    </View>
  );
}

/** The chat's own tasks, done of total, as words and a bar whose fill glides to a new count
 * (a transform, not a width; cut with reduced motion). Green once the chat is done; not before, since the
 * accent can be green too. Nothing without tasks. */
export function TaskBar({ progress, theme, state = "working" }: { progress?: TaskProgress | null; theme: Theme; state?: StatusState }) {
  const share = progress?.total ? Math.min(1, progress.done / progress.total) : 0;
  const reduced = useReducedMotion();
  const fill = useRef(new Animated.Value(share)).current;
  useEffect(() => {
    if (reduced) return fill.setValue(share);
    const glide = Animated.timing(fill, { toValue: share, duration: 320, useNativeDriver: false });
    glide.start();
    return () => glide.stop();
  }, [fill, share, reduced]);
  if (!progress?.total) return null;
  const label = progressLabel(progress);
  const muted = theme.colors.foregroundMuted;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={{ gap: space.s1 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.s2 }}>
        <Text style={{ ...font(theme, "meta"), ...tabular, color: muted }}>{label}</Text>
        <Text style={{ ...font(theme, "micro"), ...tabular, color: muted }}>{Math.round(share * 100)}%</Text>
      </View>
      <View style={{ height: bar.height, borderRadius: bar.height / 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
        <Animated.View
          style={{ width: "100%", height: bar.height, borderRadius: bar.height / 2, backgroundColor: state === "working" ? theme.colors.foreground : stateColor(state, theme), transformOrigin: "left", transform: [{ scaleX: fill }] }}
        />
      </View>
    </View>
  );
}

/** The full status of one chat: its state chip, now (or the summary) in heading weight, its tasks'
 * bar, and the lines before unless `folded`. Words that only repeat the chip ("Working") are left out. */
export function StatusCard({ entry, theme, title, progress, folded }: { entry: StatusEntry; theme: Theme; title?: string | null; progress?: TaskProgress | null; folded?: boolean }) {
  const muted = theme.colors.foregroundMuted;
  const earlier = folded ? [] : earlierLines(entry);
  const words = statusWords(entry);
  return (
    <View style={{ gap: space.s2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2 }}>
        <StateChip entry={entry} theme={theme} />
        {title ? (
          <Text style={{ ...font(theme, "meta"), color: muted, flexShrink: 1 }} numberOfLines={1}>
            {title}
          </Text>
        ) : null}
      </View>
      {words === STATE_WORD[entry.state] ? null : (
        <Text style={{ ...font(theme, "heading"), color: theme.colors.foreground, ...breaks }}>
          {words}
        </Text>
      )}
      <TaskBar progress={progress} theme={theme} state={entry.state} />
      {entry.state === "stopped" ? (
        <Text style={{ ...font(theme, "meta"), color: muted }}>The chat stopped here without finishing.</Text>
      ) : entry.waitingOn ? (
        <Text style={{ ...font(theme, "meta"), color: muted }}>Waiting for {plural(entry.waitingOn, "thing")} it started.</Text>
      ) : entry.state === "working" && entry.resumedIn !== undefined ? (
        <Text style={{ ...font(theme, "meta"), color: muted }}>Working again; this line is from before it stopped.</Text>
      ) : null}
      {earlier.length ? (
        <View style={{ gap: space.s1, marginTop: space.s1, paddingTop: space.s2, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
          <Text style={{ ...font(theme, "micro"), color: muted }}>Earlier</Text>
          {earlier.map((past) => (
            <View key={`${past.at}-${past.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: space.s2 }}>
              <LineIcon theme={theme} role="meta" name="Check" size={12} color={muted} />
              <Text style={{ ...font(theme, "meta"), color: muted, ...wrap }} numberOfLines={isLarge(theme) ? 3 : 2}>
                {past.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
