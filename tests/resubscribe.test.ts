// The daemon closes a plugin's subscriptions when the plugin stops (a reload, a daemon restart)
// and Paseo doesn't open them again. Plaza must, or the panel keeps the last status and counts
// it saw: an old stopped status and a Tasks part that never opens.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasContent, PlazaHost } from "../client/host";
import { statusClientModule } from "../client/status";
import { tasksClientModule } from "../client/tasks";

type Closed = (closed: { error?: Error }) => void;

/** A client whose subscriptions the test can feed and close, as the daemon would. */
function client() {
  const open = new Map<string, { onEvent(event: unknown): void; onClosed?: Closed }>();
  const slash: { onSubmit(input: unknown): Promise<void> }[] = [];
  return {
    open,
    slash,
    emit: (name: string, event: unknown) => open.get(name)?.onEvent(event),
    close: (name: string) => {
      const sub = open.get(name);
      open.delete(name);
      sub?.onClosed?.({});
    },
    context: {
      subscribe: vi.fn((contract: { name: string }, _input: unknown, onEvent: (event: unknown) => void, options?: { onClosed?: Closed }) => {
        open.set(contract.name, { onEvent, onClosed: options?.onClosed });
        return () => open.delete(contract.name);
      }),
      rpc: vi.fn(async () => ({ task: {} })),
      addSlashCommand: (command: { onSubmit(input: unknown): Promise<void> }) => (slash.push(command), () => {}),
      addCommandCenterItem: () => () => {},
    },
  };
}

const status = (text: string, state: string, updatedAt: string) => ({ agentId: "a1", chat: "Lead", text, state, summary: null, updatedAt, history: [] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("after the daemon closes a subscription", () => {
  it("subscribes again, so the panel shows the chat's current status and the tasks added since", () => {
    const fake = client();
    const host = new PlazaHost();
    statusClientModule(fake.context as never, host).start!();
    tasksClientModule(fake.context as never, host, () => {}).start!();
    const [statusPart, tasksPart] = host.list();

    fake.emit("status.all", { workspaces: { w1: [status("Removing the old sync", "stopped", "2026-12-15T03:00:00Z")] } });
    fake.emit("tasks.counts", { chats: {} });
    expect(hasContent(tasksPart, "a1")).toBe(false);

    // Plaza restarts with the daemon: both subscriptions close.
    fake.close("status.all");
    fake.close("tasks.counts");
    vi.advanceTimersByTime(1_000);
    expect(fake.open.has("status.all")).toBe(true);
    expect(fake.open.has("tasks.counts")).toBe(true);

    fake.emit("status.all", { workspaces: { w1: [status("Merging the login fix", "working", "2026-12-16T02:26:10Z")] } });
    fake.emit("tasks.counts", { chats: { a1: { open: 1, all: 4, rev: 1 } } });
    expect(hasContent(statusPart, "a1")).toBe(true);
    expect(hasContent(tasksPart, "a1")).toBe(true);
    expect(tasksPart.count("a1")).toBe(1);
  });

  it("stops subscribing once the module stops", () => {
    const fake = client();
    const stop = tasksClientModule(fake.context as never, new PlazaHost(), () => {}).start!();
    stop();
    fake.close("tasks.counts");
    vi.advanceTimersByTime(60_000);
    expect(fake.context.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe("a new idea", () => {
  it("opens the Tasks part at once, before the server's count arrives", async () => {
    const fake = client();
    const host = new PlazaHost();
    tasksClientModule(fake.context as never, host, () => {}).start!();
    const [tasksPart] = host.list();
    fake.emit("tasks.counts", { chats: {} });
    expect(hasContent(tasksPart, "a1")).toBe(false);

    await fake.slash[0].onSubmit({ args: "fas", agent: { id: "a1" }, rpc: fake.context.rpc });
    expect(hasContent(tasksPart, "a1")).toBe(true);
    expect(tasksPart.count("a1")).toBe(1);
  });
});
