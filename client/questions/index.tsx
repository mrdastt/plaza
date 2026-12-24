// The Questions part: a card per waiting question, in the chat that asked (chat footer) and in
// the Plaza pill and panel. The question is the card's title, its options full-width rows, then a
// field for the user's own words and a quiet Discard and Skip. A new question opens the Plaza panel for that
// chat when the setting is on (see autoOpen).
import type { PluginChatFooterItemProps, PluginClientContext } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Question } from "../../shared/questions";
import { answerQuestion, discardQuestion, questionsOpen, skipQuestion } from "../../shared/rpc";
import type { PartProps, PlazaHost } from "../host";
import { Live, plural, useLive } from "../live";
import type { ClientModule } from "../runner";
import { keepSubscribed } from "../subscribe";
import { font, icon, radius, rows, space } from "../ui/tokens";

type Theme = PartProps["theme"];

export const questionLabel = (count: number) => plural(count, "question");

/** The ids of questions that arrived after the first list: the ones to open the panel for. */
export function newQuestions(seen: Set<string> | null, questions: readonly Question[]): { seen: Set<string>; fresh: Question[] } {
  const ids = new Set(questions.map((q) => q.id));
  return { seen: ids, fresh: seen ? questions.filter((q) => !seen.has(q.id)) : [] };
}

/** One answer: a full-width row; the chat's pick says so at its end. */
function OptionRow({ text, pick, sending, disabled, theme, compact, onPress }: { text: string; pick: boolean; sending: boolean; disabled: boolean; theme: Theme; compact: boolean; onPress(): void }) {
  const muted = theme.colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pick ? `Answer ${text}, the chat's pick` : `Answer ${text}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.s2,
        minHeight: compact ? rows.touch : rows.dense,
        paddingHorizontal: space.s3,
        paddingVertical: space.s1,
        borderRadius: radius.r2,
        borderWidth: 1,
        borderColor: pick ? theme.colors.foregroundMuted : theme.colors.border,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface0,
        opacity: disabled && !sending ? 0.5 : 1,
      })}
    >
      <Text style={{ ...font(theme, "body"), color: theme.colors.foreground, flex: 1 }}>{text}</Text>
      {sending ? (
        <Text style={{ ...font(theme, "meta"), color: muted }}>Sending…</Text>
      ) : pick ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.s1 }}>
          <Icon name="Check" size={icon.inline} color={muted} />
          <Text style={{ ...font(theme, "meta"), color: muted }}>Chat's pick</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Closes a question without an answer: a text button in the card's footer. */
function QuietButton({ text, hint, disabled, theme, compact, onPress }: { text: string; hint: string; disabled: boolean; theme: Theme; compact: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${text} this question`}
      accessibilityHint={hint}
      disabled={disabled}
      onPress={onPress}
      hitSlop={space.s2}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        minHeight: compact ? rows.touch : 28,
        justifyContent: "center",
        paddingHorizontal: space.s2,
        borderRadius: radius.r1,
        backgroundColor: hovered ? theme.colors.surface2 : "transparent",
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Text style={{ ...font(theme, "label"), color: theme.colors.foregroundMuted }}>{text}</Text>
    </Pressable>
  );
}

/** What the card says while a reply is on its way, and when it failed. */
const PROGRESS = { text: "Sending…", skip: "Skipping…", discard: "Discarding…" };
const FAILED = { text: "Couldn't send the answer. Try again.", skip: "Couldn't skip it. Try again.", discard: "Couldn't discard it. Try again." };
type Reply = number | keyof typeof PROGRESS;

export function questionsClientModule(client: PluginClientContext, host: PlazaHost, openPanel?: (workspaceId: string, agentId: string, compact: boolean) => void): ClientModule {
  const live = new Live<Question[]>([]);
  let autoOpen = true;
  let seen: Set<string> | null = null;
  // Whether this app last drew a chat on a phone layout (the footer knows; the subscription doesn't).
  let compact = false;

  /** One question. `framed`: a card of its own (under the chat); in the panel and popover the
   * part is the card, and questions are split by a hairline. */
  function Card({ question, theme, compact, framed }: { question: Question; theme: Theme; compact: boolean; framed: boolean }) {
    const [sending, setSending] = useState<Reply | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [own, setOwn] = useState("");
    const muted = theme.colors.foregroundMuted;
    const send = (what: Reply) => {
      if (sending !== null) return;
      if (what === "text" && !own.trim()) return;
      setSending(what);
      setFailed(null);
      const base = { agentId: question.agentId, id: question.id };
      const call =
        what === "skip"
          ? client.rpc(skipQuestion, base)
          : what === "discard"
            ? client.rpc(discardQuestion, base)
            : client.rpc(answerQuestion, what === "text" ? { ...base, text: own.trim() } : { ...base, choice: what });
      call.then(
        () => undefined,
        () => {
          setSending(null);
          setFailed(FAILED[typeof what === "number" ? "text" : what]);
        },
      );
    };
    const pick = question.options[question.recommended];
    return (
      <View
        accessibilityRole="summary"
        accessibilityLabel={`Question: ${question.question}`}
        style={{
          gap: space.s3,
          ...(framed
            ? { padding: space.s3, borderRadius: radius.r3, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }
            : { paddingVertical: space.s2 }),
        }}
      >
        <View style={{ gap: space.s1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.s1 }}>
            <Icon name="CircleHelp" size={icon.inline} color={theme.colors.statusWarning} />
            <Text style={{ ...font(theme, "meta"), color: muted, flexShrink: 1 }} numberOfLines={1}>
              A decision for you
            </Text>
          </View>
          <Text style={{ ...font(theme, "heading"), color: theme.colors.foreground }}>{question.question}</Text>
        </View>
        <View style={{ gap: space.s2 }}>
          {question.options.map((option, index) => (
            <OptionRow
              key={`${index}-${option}`}
              text={option}
              pick={index === question.recommended}
              sending={sending === index}
              disabled={sending !== null}
              theme={theme}
              compact={compact}
              onPress={() => send(index)}
            />
          ))}
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2 }}>
            <TextInput
              value={own}
              onChangeText={setOwn}
              onSubmitEditing={() => send("text")}
              editable={sending === null}
              placeholder="Something else…"
              placeholderTextColor={muted}
              accessibilityLabel="Answer in your own words"
              maxLength={500}
              returnKeyType="send"
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: compact ? rows.touch : rows.dense,
                paddingHorizontal: space.s3,
                borderRadius: radius.r2,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface2,
                color: theme.colors.foreground,
                ...font(theme, "body"),
              }}
            />
            {own.trim() ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send your answer"
                disabled={sending !== null}
                onPress={() => send("text")}
                hitSlop={space.s2}
                style={({ pressed }) => ({
                  alignItems: "center",
                  justifyContent: "center",
                  width: compact ? rows.touch : rows.dense,
                  height: compact ? rows.touch : rows.dense,
                  borderRadius: radius.r2,
                  backgroundColor: theme.colors.foreground,
                  opacity: pressed || sending !== null ? 0.7 : 1,
                })}
              >
                <Icon name="ArrowUp" size={icon.row} color={theme.colors.surface0} />
              </Pressable>
            ) : null}
          </View>
        </View>
        {/* The buttons go on a line of their own on a phone, and where the text leaves no room. */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.s2 }}>
          <Text style={{ ...font(theme, "meta"), color: failed ? theme.colors.statusDanger : muted, flexGrow: 1, flexShrink: 1, flexBasis: compact ? "100%" : "auto" }}>
            {failed ?? (typeof sending === "string" ? PROGRESS[sending] : `Goes on with “${pick}” until you answer.`)}
          </Text>
          <View style={{ flexDirection: "row", gap: space.s4, marginLeft: "auto" }}>
            <QuietButton text="Discard" hint="Closes it without telling the chat now" disabled={sending !== null} theme={theme} compact={compact} onPress={() => send("discard")} />
            <QuietButton text="Skip" hint="Closes it and tells the chat to go on with its pick" disabled={sending !== null} theme={theme} compact={compact} onPress={() => send("skip")} />
          </View>
        </View>
      </View>
    );
  }

  /** The chat's waiting questions, oldest first; the same ones as at the end of the chat. */
  const waitingFor = (questions: readonly Question[], agentId: string) => questions.filter((q) => q.agentId === agentId);

  function Section({ agentId, theme, layout }: PartProps) {
    const waiting = waitingFor(useLive(live), agentId);
    if (!waiting.length) return null;
    return (
      <View style={{ gap: space.s2 }}>
        {waiting.map((question, index) => (
          <View key={question.id} style={{ borderTopWidth: index > 0 ? 1 : 0, borderTopColor: theme.colors.border }}>
            <Card question={question} theme={theme} compact={layout.compact} framed={false} />
          </View>
        ))}
      </View>
    );
  }

  // Under the chat that asked, outside the timeline, so turn folding never hides it.
  function Footer({ agentId, theme, layout }: PluginChatFooterItemProps) {
    compact = layout.compact;
    const waiting = waitingFor(useLive(live), agentId);
    if (!waiting.length) return null;
    return (
      <View style={{ gap: space.s2, paddingVertical: space.s2 }}>
        {waiting.map((question) => (
          <Card key={question.id} question={question} theme={theme} compact={layout.compact} framed />
        ))}
      </View>
    );
  }

  return {
    id: "questions",
    start() {
      const handle = keepSubscribed(client, questionsOpen, (event) => {
        const next = newQuestions(seen, event.questions);
        seen = next.seen;
        live.set(event.questions);
        // A chat just asked: show its card in the Plaza panel (Settings: "Open the panel when a chat asks").
        if (autoOpen && openPanel) for (const q of next.fresh.slice(-1)) openPanel(q.workspaceId, q.agentId, compact);
      }, "questions");
      // Older apps have no chat footer; the pill and the panel still show every question.
      const removeFooter = typeof client.addChatFooterItem === "function" ? client.addChatFooterItem({ id: "questions", Component: Footer }) : () => {};
      const removePart = host.add({
        id: "questions",
        name: "Questions",
        empty: "Nothing to decide. This chat's questions for you wait here.",
        icon: "CircleHelp",
        pillLabel: questionLabel,
        count: (agentId) => waitingFor(live.get(), agentId).length,
        urgent: true,
        subscribe: live.subscribe,
        Section,
      });
      return () => {
        handle?.();
        removeFooter();
        removePart();
        live.set([]);
        seen = null;
      };
    },
    configure(state) {
      autoOpen = state.openOnQuestion;
    },
  };
}
