// The Questions part: a card per waiting question, in the chat that asked (chat footer) and in
// the Plaza pill and panel. The question is the card's title, its options full-width rows, then a
// field for the user's own words and a quiet Discard and Skip. A new question opens the Plaza panel for that
// chat when the setting is on (see autoOpen).
import type { PluginChatFooterItemProps, PluginClientContext } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { ALREADY_CLOSED, type Question } from "../../shared/questions";
import { answerQuestion, discardQuestion, questionsOpen, skipQuestion } from "../../shared/rpc";
import type { PartProps, PlazaHost } from "../host";
import { Live, plural, useLive } from "../live";
import type { ClientModule } from "../runner";
import { keepSubscribed } from "../subscribe";
import { breaks, font, icon, radius, rows, space, wrap } from "../ui/tokens";

type Theme = PartProps["theme"];

export const questionLabel = (count: number) => plural(count, "question");

/** The ids of questions that arrived after the first list: the ones to open the panel for. */
export function newQuestions(seen: Set<string> | null, questions: readonly Question[]): { seen: Set<string>; fresh: Question[] } {
  const ids = new Set(questions.map((q) => q.id));
  return { seen: ids, fresh: seen ? questions.filter((q) => !seen.has(q.id)) : [] };
}

/** One answer: a full-width row; the chat's pick says so at its end. */
function OptionRow({ text, pick, sending, disabled, theme, compact, onPress }: { text: string; pick: boolean; sending: "Sending…" | "Waiting…" | null; disabled: boolean; theme: Theme; compact: boolean; onPress(): void }) {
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
      <Text style={{ ...font(theme, "body"), color: theme.colors.foreground, ...wrap }}>{text}</Text>
      {sending ? (
        <Text style={{ ...font(theme, "meta"), color: muted }}>{sending}</Text>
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
function QuietButton({ text, label = `${text} this question`, hint, disabled, theme, compact, onPress }: { text: string; label?: string; hint: string; disabled: boolean; theme: Theme; compact: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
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

const cardStyle = (theme: Theme, framed: boolean) => ({
  gap: space.s3,
  ...(framed
    ? { padding: space.s3, borderRadius: radius.r3, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }
    : { paddingVertical: space.s2 }),
});

/** What the card says while a reply is on its way, and when it failed. */
const PROGRESS = { text: "Sending…", skip: "Skipping…", discard: "Discarding…" };
const FAILED = { text: "Couldn't send the answer. Try again.", skip: "Couldn't skip it. Try again.", discard: "Couldn't discard it. Try again." };
type Reply = number | keyof typeof PROGRESS;

/** After this long on its way, a reply waits for the connection: Paseo sends it when that is back. */
const LATE_MS = 5000;
const LATE = "Not sent yet. It goes out once Paseo is connected again.";
/** How long an answer that came too late stays on screen, for its words. */
const NOTICE_MS = 5 * 60 * 1000;

/** What the user did with a question so far. One per question, so the cards of it (under the chat, in the
 * panel, in the popover) show the same. */
interface Draft {
  own: string;
  sending: Reply | null;
  late: boolean;
  failed: string | null;
  /** The server took it; the card goes with its next list. */
  sent: boolean;
}
const EMPTY: Draft = { own: "", sending: null, late: false, failed: null, sent: false };

/** An answer that wasn't sent because its question closed first. */
interface Unsent {
  id: string;
  agentId: string;
  question: string;
  answer: string;
  /** The words in its field, which go back there when the question does. */
  own: string;
}

export function questionsClientModule(client: PluginClientContext, host: PlazaHost, openPanel?: (workspaceId: string, agentId: string, compact: boolean) => void): ClientModule {
  const live = new Live<Question[]>([]);
  const drafts = new Live<Record<string, Draft>>({});
  const unsent = new Live<Unsent[]>([]);
  const change = (id: string, patch: Partial<Draft>) => drafts.set({ ...drafts.get(), [id]: { ...(drafts.get()[id] ?? EMPTY), ...patch } });
  const drop = (id: string) => {
    const { [id]: _gone, ...others } = drafts.get();
    drafts.set(others);
  };
  const isOpen = (id: string) => live.get().some((q) => q.id === id);
  const closeNotice = (id: string) => unsent.set(unsent.get().filter((u) => u.id !== id));
  /** The question closed another way: the draft goes, its words stay for a while. */
  const tooLate = (question: Question, answer: string) => {
    const own = drafts.get()[question.id]?.own ?? "";
    drop(question.id);
    if (!answer) return;
    const notice = { id: question.id, agentId: question.agentId, question: question.question, answer, own };
    unsent.set([...unsent.get().filter((u) => u.id !== question.id), notice]);
    setTimeout(() => unsent.get().includes(notice) && closeNotice(notice.id), NOTICE_MS);
  };
  const update = (questions: Question[]) => {
    const gone = live.get().filter((q) => !questions.some((o) => o.id === q.id));
    live.set(questions);
    for (const notice of unsent.get().filter((u) => questions.some((q) => q.id === u.id))) {
      closeNotice(notice.id);
      if (notice.own && !drafts.get()[notice.id]?.own) change(notice.id, { own: notice.own });
    }
    for (const q of gone) {
      const draft = drafts.get()[q.id];
      // A reply on its way settles it itself.
      if (draft && (draft.sending === null || draft.sent)) tooLate(q, draft.own.trim());
    }
  };

  /** Sends a reply once, whichever card it came from. */
  const send = (question: Question, what: Reply) => {
    const { own, sending } = drafts.get()[question.id] ?? EMPTY;
    const words = own.trim();
    if (sending !== null || (what === "text" && !words)) return;
    change(question.id, { sending: what, late: false, failed: null });
    const timer = setTimeout(() => change(question.id, { late: true }), LATE_MS);
    const base = { agentId: question.agentId, id: question.id };
    const call =
      what === "skip"
        ? client.rpc(skipQuestion, base)
        : what === "discard"
          ? client.rpc(discardQuestion, base)
          : client.rpc(answerQuestion, what === "text" ? { ...base, text: words } : { ...base, choice: what });
    call.then(
      () => {
        clearTimeout(timer);
        if (isOpen(question.id)) change(question.id, { own: "", late: false, sent: true });
        else drop(question.id);
      },
      (error: unknown) => {
        clearTimeout(timer);
        if (!isOpen(question.id) || String((error as Error)?.message ?? error).includes(ALREADY_CLOSED))
          return tooLate(question, typeof what === "number" ? question.options[what]! : words);
        change(question.id, { sending: null, late: false, failed: FAILED[typeof what === "number" ? "text" : what] });
      },
    );
  };
  let autoOpen = true;
  let seen: Set<string> | null = null;
  // Whether this app last drew a chat on a phone layout (the footer knows; the subscription doesn't).
  let compact = false;

  /** One question. `framed`: a card of its own (under the chat); in the panel and popover the
   * part is the card, and questions are split by a hairline. */
  function Card({ question, theme, compact, framed }: { question: Question; theme: Theme; compact: boolean; framed: boolean }) {
    const { own, sending, late, failed } = useLive(drafts)[question.id] ?? EMPTY;
    const muted = theme.colors.foregroundMuted;
    const pick = question.options[question.recommended];
    return (
      <View
        accessibilityRole="summary"
        accessibilityLabel={`Question: ${question.question}`}
        style={cardStyle(theme, framed)}
      >
        <View style={{ gap: space.s1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.s1 }}>
            <Icon name="CircleHelp" size={icon.inline} color={theme.colors.statusWarning} />
            <Text style={{ ...font(theme, "meta"), color: muted, flexShrink: 1 }} numberOfLines={1}>
              A decision for you
            </Text>
          </View>
          <Text style={{ ...font(theme, "heading"), color: theme.colors.foreground, ...breaks }}>{question.question}</Text>
        </View>
        <View style={{ gap: space.s2 }}>
          {question.options.map((option, index) => (
            <OptionRow
              key={`${index}-${option}`}
              text={option}
              pick={index === question.recommended}
              sending={sending !== index ? null : late ? "Waiting…" : "Sending…"}
              disabled={sending !== null}
              theme={theme}
              compact={compact}
              onPress={() => send(question, index)}
            />
          ))}
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2 }}>
            <TextInput
              value={own}
              onChangeText={(text: string) => change(question.id, { own: text })}
              onSubmitEditing={() => send(question, "text")}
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
                onPress={() => send(question, "text")}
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
          <Text style={{ ...font(theme, "meta"), color: failed ? theme.colors.statusDanger : muted, ...breaks, flexGrow: 1, flexShrink: 1, flexBasis: compact ? "100%" : "auto" }}>
            {failed ?? (sending === null ? `Goes on with “${pick}” until you answer.` : late ? LATE : typeof sending === "string" ? PROGRESS[sending] : "")}
          </Text>
          <View style={{ flexDirection: "row", gap: space.s4, marginLeft: "auto" }}>
            <QuietButton text="Discard" hint="Closes it without telling the chat now" disabled={sending !== null} theme={theme} compact={compact} onPress={() => send(question, "discard")} />
            <QuietButton text="Skip" hint="Closes it and tells the chat to go on with its pick" disabled={sending !== null} theme={theme} compact={compact} onPress={() => send(question, "skip")} />
          </View>
        </View>
      </View>
    );
  }

  /** In the card's place when an answer came too late: what the user wrote or picked, to copy. */
  function TooLate({ notice, theme, compact, framed }: { notice: Unsent; theme: Theme; compact: boolean; framed: boolean }) {
    const muted = theme.colors.foregroundMuted;
    return (
      <View accessibilityLiveRegion="polite" style={cardStyle(theme, framed)}>
        <View style={{ gap: space.s1 }}>
          <Text style={{ ...font(theme, "meta"), color: muted }}>{ALREADY_CLOSED}</Text>
          <Text style={{ ...font(theme, "body"), color: theme.colors.foreground, ...breaks }}>{notice.question}</Text>
          <Text selectable style={{ ...font(theme, "body"), color: muted, ...breaks }}>
            Your answer wasn't sent: {notice.answer}
          </Text>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <QuietButton text="Close" label="Close this notice" hint="Your answer goes too" disabled={false} theme={theme} compact={compact} onPress={() => closeNotice(notice.id)} />
        </View>
      </View>
    );
  }

  /** The chat's waiting questions, oldest first; the same ones as at the end of the chat. */
  const waitingFor = <T extends { agentId: string }>(questions: readonly T[], agentId: string) => questions.filter((q) => q.agentId === agentId);

  function Section({ agentId, theme, layout }: PartProps) {
    const waiting = waitingFor(useLive(live), agentId);
    const late = waitingFor(useLive(unsent), agentId);
    if (!waiting.length && !late.length) return null;
    return (
      <View style={{ gap: space.s2 }}>
        {late.map((notice) => (
          <TooLate key={notice.id} notice={notice} theme={theme} compact={layout.compact} framed={false} />
        ))}
        {waiting.map((question, index) => (
          <View key={question.id} style={{ borderTopWidth: index > 0 || late.length ? 1 : 0, borderTopColor: theme.colors.border }}>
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
    const late = waitingFor(useLive(unsent), agentId);
    if (!waiting.length && !late.length) return null;
    return (
      <View style={{ gap: space.s2, paddingVertical: space.s2 }}>
        {late.map((notice) => (
          <TooLate key={notice.id} notice={notice} theme={theme} compact={layout.compact} framed />
        ))}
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
        update(event.questions);
        // A chat just asked: show its card in the Plaza panel (Settings: "Open the panel when a chat asks a question").
        if (autoOpen && openPanel) for (const q of next.fresh.slice(-1)) openPanel(q.workspaceId, q.agentId, compact);
      }, "questions");
      // Older apps have no chat footer; the pill and the panel still show every question.
      const removeFooter = typeof client.addChatFooterItem === "function" ? client.addChatFooterItem({ id: "questions", Component: Footer }) : () => {};
      const removePart = host.add({
        id: "questions",
        name: "Questions",
        icon: "CircleHelp",
        pillLabel: questionLabel,
        count: (agentId) => waitingFor(live.get(), agentId).length,
        hasContent: (agentId) => waitingFor(live.get(), agentId).length > 0 || waitingFor(unsent.get(), agentId).length > 0,
        urgent: true,
        subscribe: (listener) => {
          const unsubscribe = [live, unsent].map((value) => value.subscribe(listener));
          return () => unsubscribe.forEach((u) => u());
        },
        Section,
      });
      return () => {
        handle?.();
        removeFooter();
        removePart();
        live.set([]);
        drafts.set({});
        unsent.set([]);
        seen = null;
      };
    },
    configure(state) {
      autoOpen = state.openOnQuestion;
    },
  };
}
