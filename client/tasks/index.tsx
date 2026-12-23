// The Tasks part: the chat's to-do list, then the user's ideas for it (see groups.ts); an "Add idea" action in the header that opens a
// field, Tell chat on an idea, `/idea <text>` from any chat and a Command Center entry.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { type ReactElement, useCallback, useEffect, useState, useRef, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { addIdea, editTask, listTasks, removeTask, taskCounts, tellAgent, undoRemoveTask } from "../../shared/rpc";
import { isOpen, type Task, type TaskEdit, type TaskState } from "../../shared/tasks";
import type { PartProps, PlazaHost } from "../host";
import { folds } from "../fold";
import { Live, plural, useLive } from "../live";
import { openPlazaPanel } from "../shell";
import { keepSubscribed } from "../subscribe";
import type { ClientModule } from "../runner";
import { TextButton } from "../ui/controls";
import { font, icon, radius, rows, space, tabular, tint, UNDO_MS } from "../ui/tokens";
import { rowMeta, taskActions, taskGroups, type TaskAction } from "./groups";

type Counts = Record<string, { open: number; all?: number; rev: number }>;
type Theme = PartProps["theme"];

const STATE_ICON: Record<TaskState, string> = { idea: "Lightbulb", todo: "Circle", doing: "CircleDot", done: "CircleCheck", dropped: "CircleSlash" };
/** Open tasks shown in the popover; the rest are in the side panel. */
const POPOVER_MAX = 5;

export const taskLabel = (count: number) => plural(count, "task");

type MenuAction = TaskAction & { onPress(): void };

/** A row of a task's actions: icon and words; Remove in the danger colour. */
function ActionRow({ action, theme, compact }: { action: MenuAction; theme: Theme; compact: boolean }) {
  const color = action.id === "remove" ? theme.colors.statusDanger : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="menuitem"
      onPress={action.onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.s2,
        minHeight: compact ? rows.touch : 30,
        paddingHorizontal: space.s2,
        borderRadius: radius.r1,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={action.icon} size={icon.inline} color={action.id === "remove" ? color : theme.colors.foregroundMuted} />
      <Text style={{ ...font(theme, "label"), color }}>{action.label}</Text>
    </Pressable>
  );
}

/** The actions under a row on a wide screen: a small raised list. */
function InlineMenu({ actions, theme }: { actions: MenuAction[]; theme: Theme }) {
  return (
    <View
      accessibilityRole="menu"
      style={{ marginLeft: icon.inline + space.s2, marginBottom: space.s1, padding: space.s1, borderRadius: radius.r2, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 }}
    >
      {actions.map((action) => (
        <ActionRow key={action.id} action={action} theme={theme} compact={false} />
      ))}
    </View>
  );
}

/** Renames in place: Enter or leaving the field saves, Escape keeps the old words. */
function RenameField({ task, theme, compact, onDone }: { task: Task; theme: Theme; compact: boolean; onDone(text: string | null): void }) {
  const [text, setText] = useState(task.text);
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value?.trim() || null);
  };
  return (
    <TextInput
      autoFocus
      value={text}
      onChangeText={setText}
      onSubmitEditing={() => finish(text)}
      onBlur={() => finish(text)}
      onKeyPress={(event: { nativeEvent: { key: string } }) => event.nativeEvent.key === "Escape" && finish(null)}
      selectTextOnFocus
      maxLength={300}
      returnKeyType="done"
      accessibilityLabel={`Rename: ${task.text}`}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: compact ? rows.touch : 30,
        paddingHorizontal: space.s2,
        borderRadius: radius.r1,
        borderWidth: 1,
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface0,
        color: theme.colors.foreground,
        ...font(theme, "body"),
      }}
    />
  );
}

/** Loading: two rows in the list's shape. */
function Skeleton({ theme }: { theme: Theme }) {
  return (
    <View accessibilityLabel="Loading tasks" style={{ gap: space.s2 }}>
      {[0.7, 0.5].map((width) => (
        <View key={width} style={{ flexDirection: "row", alignItems: "center", gap: space.s2, height: 28 }}>
          <View style={{ width: icon.inline, height: icon.inline, borderRadius: icon.inline / 2, backgroundColor: theme.colors.surface2 }} />
          <View style={{ width: `${width * 100}%`, height: 10, borderRadius: radius.r1, backgroundColor: theme.colors.surface2 }} />
        </View>
      ))}
    </View>
  );
}

export function tasksClientModule(client: PluginClientContext, host: PlazaHost, openPanel: (workspaceId: string, agentId: string, asTab: boolean) => void): ClientModule {
  const counts = new Live<Counts>({});
  const countOf = (agentId: string) => counts.get()[agentId] ?? { open: 0, rev: 0 };
  /** A new idea counts at once, so the part opens and its list reads again before the server's event. */
  const added = (agentId: string) => {
    const c = countOf(agentId);
    counts.set({ ...counts.get(), [agentId]: { open: c.open + 1, all: (c.all ?? c.open) + 1, rev: c.rev + 1 } });
  };

  /** A change of the user's own: the list reads again before the server's event. */
  const changed = (agentId: string) => {
    const c = countOf(agentId);
    counts.set({ ...counts.get(), [agentId]: { ...c, rev: c.rev + 1 } });
  };

  // The Add idea field is open (one per app: the panel and the popover show the same).
  const adding = new Live(false);
  // The task the user just removed, for Undo. Kept outside the list, so the last task's Undo
  // stays while the part is otherwise empty.
  const removed = new Live<{ agentId: string; id: string; text: string } | null>(null);
  const subscribe = (listener: () => void) => {
    const unsubscribe = [counts, adding, removed].map((live) => live.subscribe(listener));
    return () => unsubscribe.forEach((u) => u());
  };

  /** "Removed “…” Undo" for a few seconds after a remove. */
  function UndoLine({ agentId, theme, layout }: PartProps) {
    const last = useLive(removed);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (!last) return;
      const timer = setTimeout(() => removed.get() === last && removed.set(null), UNDO_MS);
      return () => clearTimeout(timer);
    }, [last]);
    if (failed) return <Text style={{ ...font(theme, "meta"), color: theme.colors.statusDanger }}>Couldn't bring it back.</Text>;
    if (!last || last.agentId !== agentId) return null;
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2, minHeight: layout.compact ? rows.touch : 28 }}>
        <Text style={{ ...font(theme, "meta"), color: theme.colors.foregroundMuted, flex: 1 }} numberOfLines={1}>
          Removed “{last.text}”
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Undo: bring back ${last.text}`}
          hitSlop={space.s2}
          onPress={() => {
            removed.set(null);
            client.rpc(undoRemoveTask, { agentId, removalId: last.id }).then(
              () => changed(agentId),
              () => setFailed(true),
            );
          }}
        >
          <Text style={{ ...font(theme, "label"), color: theme.colors.foreground }}>Undo</Text>
        </Pressable>
      </View>
    );
  }

  /** The Tasks header's small action: opens the Add idea field (and the part, if folded). */
  function AddIdeaAction({ theme, layout, focus }: PartProps) {
    const open = useLive(adding);
    useEffect(() => {
      if (!focus?.startsWith("idea")) return;
      adding.set(true);
      folds.set("tasks", false);
    }, [focus]);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open ? "Close the Add idea field" : "Add an idea to this chat's tasks"}
        accessibilityState={{ expanded: open }}
        hitSlop={space.s2}
        onPress={() => {
          adding.set(!open);
          if (!open) folds.set("tasks", false);
        }}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: space.s1,
          minHeight: layout.compact ? rows.touch : 28,
          paddingHorizontal: space.s2,
          borderRadius: radius.r1,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        {open ? null : <Icon name="Plus" size={icon.inline} color={theme.colors.foregroundMuted} />}
        <Text style={{ ...font(theme, "label"), color: theme.colors.foregroundMuted }}>{open ? "Close" : "Add idea"}</Text>
      </Pressable>
    );
  }

  function AddIdea({ agentId, theme, layout }: PartProps) {
    const [text, setText] = useState("");
    const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
    const submit = () => {
      const idea = text.trim();
      if (!idea || state === "saving") return;
      setState("saving");
      client.rpc(addIdea, { agentId, text: idea }).then(
        () => {
          added(agentId);
          setText("");
          setState("saved");
        },
        () => setState("failed"),
      );
    };
    const muted = theme.colors.foregroundMuted;
    return (
      <View style={{ gap: space.s1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2 }}>
          <TextInput
            autoFocus
            value={text}
            onChangeText={(value: string) => {
              setText(value);
              if (state !== "saving") setState("idle");
            }}
            onSubmitEditing={submit}
            placeholder="Your idea"
            placeholderTextColor={muted}
            accessibilityLabel="Add an idea to this chat's tasks"
            maxLength={300}
            returnKeyType="done"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: layout.compact ? rows.touch : rows.dense,
              paddingHorizontal: space.s3,
              borderRadius: radius.r2,
              backgroundColor: theme.colors.surface2,
              color: theme.colors.foreground,
              ...font(theme, "body"),
            }}
          />
          <TextButton theme={theme} compact={layout.compact} text="Add" label="Add the idea" disabled={!text.trim() || state === "saving"} onPress={submit} />
        </View>
        {state === "saved" ? <Text style={{ ...font(theme, "meta"), color: muted }}>Added to your ideas. The chat sees it in its task list.</Text> : null}
        {state === "failed" ? <Text style={{ ...font(theme, "meta"), color: theme.colors.statusDanger }}>Couldn't save the idea. Try again.</Text> : null}
      </View>
    );
  }

  /** One task or idea. A press (or long press) opens its actions: inline under the row on a wide
   * screen, Plaza's modal on a phone. The circle ticks a task done and back. */
  function Row({ task, theme, compact, panel, agentId, onChange }: { task: Task; theme: Theme; compact: boolean; panel: boolean; agentId: string; onChange(task: Task): void }) {
    const [telling, setTelling] = useState<"idle" | "sending" | "failed">("idle");
    const [menu, setMenu] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const muted = theme.colors.foregroundMuted;
    const closed = !isOpen(task);
    const isIdea = task.state === "idea";
    // Ideas sit in their own group: only a task that grew from one says so.
    const meta = failed ?? (telling === "failed" ? "Couldn't tell the chat. Try again." : rowMeta(task));
    const tell = () => {
      setTelling("sending");
      client.rpc(tellAgent, { agentId, id: task.id }).then(
        (result) => {
          setTelling("idle");
          onChange(result.task);
        },
        () => setTelling("failed"),
      );
    };
    const edit = (change: TaskEdit) => {
      setMenu(false);
      setFailed(null);
      client.rpc(editTask, { agentId, id: task.id, ...change }).then(
        (result) => onChange(result.task),
        () => setFailed("Couldn't save the change. Try again."),
      );
    };
    const remove = () => {
      setMenu(false);
      client.rpc(removeTask, { agentId, id: task.id }).then(
        (result) => {
          removed.set({ agentId, ...result.removal });
          changed(agentId);
        },
        () => setFailed("Couldn't remove it. Try again."),
      );
    };
    const actions = taskActions(task).map((action) => ({
      ...action,
      onPress: () =>
        action.id === "rename" ? (setMenu(false), setRenaming(true)) : action.id === "remove" ? remove() : edit({ state: action.state! }),
    }));
    const kind = isIdea ? "idea" : "task";
    return (
      <View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2, minHeight: compact ? rows.touch : 32 }}>
          <Pressable
            accessibilityRole={isIdea ? undefined : "checkbox"}
            accessibilityLabel={isIdea ? undefined : task.state === "done" ? `Mark not done: ${task.text}` : `Mark done: ${task.text}`}
            accessibilityState={isIdea ? undefined : { checked: task.state === "done" }}
            disabled={isIdea}
            hitSlop={space.s2}
            onPress={() => edit({ state: task.state === "done" ? "todo" : "done" })}
            style={{ alignSelf: "flex-start", paddingTop: compact ? space.s3 : space.s2 - 1 }}
          >
            <Icon name={STATE_ICON[task.state]} size={icon.inline} color={task.state === "doing" ? theme.colors.accent : task.state === "done" ? theme.colors.statusSuccess : muted} />
          </Pressable>
          {renaming ? (
            <RenameField
              task={task}
              theme={theme}
              compact={compact}
              onDone={(text) => {
                setRenaming(false);
                if (text && text !== task.text) edit({ text });
              }}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={task.text}
              accessibilityHint={`Shows what you can do with this ${kind}`}
              accessibilityState={{ expanded: menu }}
              onPress={() => setMenu((v) => !v)}
              onLongPress={() => setMenu(true)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
                flex: 1,
                minWidth: 0,
                paddingVertical: space.s1,
                paddingHorizontal: space.s1,
                marginHorizontal: -space.s1,
                borderRadius: radius.r1,
                backgroundColor: pressed || hovered || menu ? `${theme.colors.foreground}${tint.press}` : "transparent",
              })}
            >
              <Text
                style={{ ...font(theme, "body"), color: closed ? muted : theme.colors.foreground, textDecorationLine: task.state === "dropped" ? "line-through" : "none" }}
                numberOfLines={panel ? 3 : 1}
              >
                {task.text}
              </Text>
              {meta ? (
                <Text style={{ ...font(theme, "meta"), color: failed || telling === "failed" ? theme.colors.statusDanger : muted }} numberOfLines={1}>
                  {meta}
                </Text>
              ) : null}
            </Pressable>
          )}
          {isIdea && !task.told && !renaming ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Tell this chat about: ${task.text}`}
              disabled={telling === "sending"}
              hitSlop={space.s2}
              onPress={tell}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.s1, minHeight: compact ? rows.touch : 28, opacity: pressed || telling === "sending" ? 0.6 : 1 })}
            >
              <Icon name="Send" size={12} color={muted} />
              <Text style={{ ...font(theme, "meta"), color: muted }}>{telling === "sending" ? "Telling…" : "Tell agent"}</Text>
            </Pressable>
          ) : null}
        </View>
        {menu && !compact ? <InlineMenu actions={actions} theme={theme} /> : null}
        {compact ? (
          <Modal title={isIdea ? "Idea" : "Task"} open={menu} onOpenChange={setMenu}>
            <Modal.Content>
              <Text style={{ ...font(theme, "body"), color: theme.colors.foreground }} numberOfLines={3}>
                {task.text}
              </Text>
              <View>
                {actions.map((action) => (
                  <ActionRow key={action.id} action={action} theme={theme} compact />
                ))}
              </View>
            </Modal.Content>
          </Modal>
        ) : null}
      </View>
    );
  }

  /** A folded group of finished tasks: "Done · 3". */
  function Finished({ label, tasks, theme, compact, row }: { label: string; tasks: Task[]; theme: Theme; compact: boolean; row(task: Task): ReactElement }) {
    const [open, setOpen] = useState(false);
    const muted = theme.colors.foregroundMuted;
    if (!tasks.length) return null;
    return (
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((v) => !v)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.s2, minHeight: compact ? rows.touch : 28, opacity: pressed ? 0.7 : 1 })}
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={icon.inline} color={muted} />
          <Text style={{ ...font(theme, "meta"), ...tabular, color: muted }}>
            {label} · {tasks.length}
          </Text>
        </Pressable>
        {open ? tasks.map(row) : null}
      </View>
    );
  }

  type Load = { status: "loading" } | { status: "error" } | { status: "ready"; on: boolean; tasks: Task[] };

  function Section(props: PartProps) {
    const { workspaceId, agentId, place, theme, layout, close } = props;
    const rev = useSyncExternalStore(counts.subscribe, () => countOf(agentId).rev, () => 0);
    const showField = useLive(adding);
    const [load, setLoad] = useState<Load>({ status: "loading" });
    const alive = useRef(true);
    useEffect(() => () => void (alive.current = false), []);
    const fetchList = useCallback(() => {
      client.rpc(listTasks, { agentId }).then(
        (result) => alive.current && setLoad({ status: "ready", ...result }),
        () => alive.current && setLoad((old) => (old.status === "ready" ? old : { status: "error" })),
      );
    }, [agentId]);
    useEffect(fetchList, [fetchList, rev]);
    const panel = place === "panel";
    const muted = theme.colors.foregroundMuted;
    const field = showField ? <AddIdea {...props} /> : null;

    if (load.status === "loading")
      return (
        <View style={{ gap: space.s2 }}>
          {field}
          <Skeleton theme={theme} />
        </View>
      );
    if (load.status === "error")
      return (
        <View style={{ gap: space.s2 }}>
          {field}
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.s2 }}>
            <Icon name="TriangleAlert" size={icon.inline} color={theme.colors.statusWarning} />
            <Text style={{ ...font(theme, "body"), color: muted, flexShrink: 1 }}>Couldn't load the tasks.</Text>
            <TextButton theme={theme} compact={layout.compact} text="Retry" onPress={fetchList} />
          </View>
        </View>
      );
    if (!load.on) return <Text style={{ ...font(theme, "body"), color: muted }}>Tasks is off in Plaza settings.</Text>;

    const replace = (task: Task) =>
      setLoad((old) => (old.status === "ready" ? { ...old, tasks: old.tasks.map((t) => (t.id === task.id ? task : t)) } : old));
    const row = (task: Task) => (
      <Row key={task.id} task={task} theme={theme} compact={layout.compact} panel={panel} agentId={agentId} onChange={replace} />
    );
    const g = taskGroups(load.tasks);
    // The popover shows the first few open ones; the side panel has the rest.
    let room = panel ? Infinity : POPOVER_MAX;
    const take = (tasks: Task[]) => {
      const shown = tasks.slice(0, Math.max(0, room));
      room -= shown.length;
      return shown;
    };
    const groups = [
      { key: "open", title: "To do", tasks: take(g.open) },
      { key: "ideas", title: "Your ideas", tasks: take(g.ideas) },
    ].filter((group) => group.tasks.length);
    const hidden = g.open.length + g.ideas.length - groups.reduce((n, group) => n + group.tasks.length, 0);

    return (
      <View style={{ gap: space.s3 }}>
        {field}
        <UndoLine {...props} />
        {groups.map((group) => (
          <View key={group.key}>
            {groups.length > 1 || group.key !== "open" ? <Text style={{ ...font(theme, "micro"), color: muted, paddingBottom: space.s1 }}>{group.title}</Text> : null}
            {group.tasks.map(row)}
          </View>
        ))}
        {panel ? <Finished label="Done" tasks={g.closed} theme={theme} compact={layout.compact} row={row} /> : null}
        {hidden > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              close?.();
              openPanel(workspaceId, agentId, layout.compact);
            }}
            hitSlop={space.s2}
          >
            <Text style={{ ...font(theme, "label"), color: muted }}>{plural(hidden, "more task")} in the side panel</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  return {
    id: "tasks",
    start() {
      const handle = keepSubscribed(client, taskCounts, (event) => counts.set(event.chats), "task counts");
      const removePart = host.add({
        id: "tasks",
        name: "Tasks",
        empty: "No tasks yet. Add an idea, or the chat adds the steps of its job.",
        icon: "ListTodo",
        pillLabel: taskLabel,
        count: (agentId) => countOf(agentId).open,
        hasContent: (agentId) => (countOf(agentId).all ?? countOf(agentId).open) > 0 || adding.get() || removed.get()?.agentId === agentId,
        subscribe,
        Section,
        HeaderAction: AddIdeaAction,
      });
      const removeSlash = client.addSlashCommand({
        name: "idea",
        description: "Add an idea to this chat's Plaza tasks",
        argumentHint: "<idea>",
        context: "agent",
        async onSubmit({ args, agent, rpc }) {
          const text = args.trim();
          if (!text) throw new Error("Write the idea after /idea.");
          await rpc(addIdea, { agentId: agent.id, text: text.slice(0, 300) });
          added(agent.id);
        },
      });
      const removeCommand = client.addCommandCenterItem({
        id: "add-idea",
        title: "Add an idea to Plaza tasks",
        icon: "Lightbulb",
        keywords: ["idea", "task", "todo", "plaza"],
        context: "agent",
        onSelect: ({ agent, workspaceLayout }) =>
          openPlazaPanel(workspaceLayout, { agentId: agent.id, focus: "idea" }),
      });
      return () => {
        handle?.();
        removePart();
        removeSlash();
        removeCommand();
        counts.set({});
        adding.set(false);
        removed.set(null);
      };
    },
  };
}
