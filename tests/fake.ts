// Fake server and client contexts: record what Plaza registers and let a test drive
// settings, subscriptions and the open hook.
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { vi } from "vitest";

/** A new empty folder in the test file's own one (tests/setup.ts), which goes when the file ends. */
export function scratch(prefix = "wb-"): string {
  return mkdtempSync(path.join(process.env.PLAZA_TEST_DIR!, prefix));
}

type Push = (event: unknown) => Promise<void>;

export function fakeServer() {
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const hooks = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>();
  let settingsListener: ((state: unknown) => void) | null = null;
  let settingsState: unknown = { status: "ready", revision: "1", values: {} };
  const pushes = new Map<string, unknown[]>();
  /** What the plugin did through the Paseo API: metadata writes and messages sent to chats. */
  const metadata = new Map<string, Record<string, unknown>>();
  const sent: { agentId: string; text: string; options: unknown }[] = [];
  /** The chats Paseo knows, as refresh() returns them; one that isn't here is idle, null is gone. */
  const chats = new Map<string, Record<string, unknown> | null>();
  /** Workspace folders, by id. */
  const folders = new Map<string, string>();
  const write = (key: string) => async (patch: Record<string, unknown>) => void metadata.set(key, { ...metadata.get(key), ...patch });
  const paseo = {
    workspaces: { ref: (id: string) => ({ refresh: async () => (folders.has(id) ? { workspaceDirectory: folders.get(id), metadata: metadata.get(`workspace:${id}`) } : { metadata: metadata.get(`workspace:${id}`) }), setMetadata: write(`workspace:${id}`) }) },
    agents: {
      list: async ({ filter }: { filter: { workspaceId: string } }) => ({
        entries: [...chats].flatMap(([id, chat]) =>
          chat && chat.workspaceId === filter.workspaceId ? [{ agent: { id, createdAt: "2026-12-01T00:00:00Z", archivedAt: null, labels: {}, ...chat } }] : [],
        ),
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      ref: (id: string) => ({
        setMetadata: write(`agent:${id}`),
        refresh: async () => (chats.get(id) === null ? null : { agent: { id, status: "idle", archivedAt: null, workspaceId: "w1", lastUserMessageAt: null, metadata: metadata.get(`agent:${id}`), ...chats.get(id) } }),
        send: async (text: string, options: unknown) => void sent.push({ agentId: id, text, options }),
      }),
    },
  };
  const server = {
    registerSettings: () => ({
      read: async () => settingsState,
      subscribe: (listener: (state: unknown) => void) => {
        settingsListener = listener;
        return () => {
          settingsListener = null;
        };
      },
    }),
    handle: (contract: { name: string }, handler: (input: unknown, context: unknown) => unknown) => {
      handlers.set(contract.name, handler);
    },
    addHook: (name: string, handler: (payload: unknown, context: unknown) => Promise<unknown>) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
    notifications: {},
  };
  return {
    server,
    hooks,
    paseo,
    metadata,
    sent,
    chats,
    folders,
    /** Runs one of the tools a chat got when it opened. */
    async tool(name: string, input: unknown, agent: Partial<Record<string, unknown>> = {}) {
      const hook = hooks.get("agent.open.before");
      const result = (await hook?.(
        { request: { agentId: agent.id ?? "a1", purpose: "interactive", workspaceId: "w1", provider: "claude", labels: {}, tools: [], ...(agent.labels ? { labels: agent.labels } : {}) } },
        { paseo },
      )) as { tools: { name: string; execute(input: unknown, context: unknown): Promise<{ isError?: boolean; text?: string; structuredContent?: unknown }> }[] } | undefined;
      const tool = result?.tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return tool.execute(input, {
        agent: { id: "a1", workspaceId: "w1", title: "Fix login", ...agent },
        paseo,
        signal: new AbortController().signal,
        notifications: { send: async () => ({ status: "sent", notificationId: "n1" }) },
      });
    },
    /** Fires a lifecycle hook such as agent.turn.after. */
    async fire(name: string, payload: unknown) {
      await hooks.get(name)?.(payload, { paseo, signal: new AbortController().signal });
      await flush();
    },
    /** Change the settings as the app would, and tell the plugin. */
    async setSettings(values: unknown) {
      settingsState = { status: "ready", revision: String(Math.random()), values };
      settingsListener?.(settingsState);
      await flush();
    },
    /** Open a subscription and collect its events. */
    subscribe(name: string) {
      const events: unknown[] = [];
      pushes.set(name, events);
      const controller = new AbortController();
      const push: Push = async (event) => void events.push(event);
      handlers.get(name)?.({}, { push, signal: controller.signal, paseo });
      return { events, stop: () => controller.abort() };
    },
    call(name: string, input: unknown) {
      return handlers.get(name)?.(input, { paseo });
    },
    /** What a chat gets when it opens. */
    async open(request: Partial<Record<string, unknown>> = {}) {
      const hook = hooks.get("agent.open.before");
      const base = {
        agentId: "a1",
        workspaceId: "w1",
        provider: "claude",
        cwd: "/tmp",
        reason: "create",
        purpose: "interactive",
        title: null,
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
        ...request,
      };
      const result = (await hook?.({ request: base }, { paseo, signal: new AbortController().signal })) as
        | { tools: { name: string }[]; appendSystemPrompt?: string[] }
        | undefined;
      return { tools: (result?.tools ?? []).map((t) => t.name), prompt: (result?.appendSystemPrompt ?? []).join("\n") };
    },
  };
}

export const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A fake client: counts live registrations by kind so a test can see what is on screen. */
export function fakeClient() {
  const live = new Map<string, number>();
  const bump = (kind: string, by: number) => live.set(kind, (live.get(kind) ?? 0) + by);
  const register = (kind: string) => {
    bump(kind, 1);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      bump(kind, -1);
    };
  };
  const subscriptions = new Map<string, (event: unknown) => void>();
  const released = new Set<string>();
  const client = {
    addComposerPillItem: vi.fn(() => register("pill")),
    addWorkspacePanel: vi.fn(() => register("panel")),
    addCommandCenterItem: vi.fn(() => register("command")),
    addSettingsScreen: vi.fn(() => register("settings")),
    addWorkspaceRowBadgeItem: vi.fn(() => register("row")),
    addComposerItem: vi.fn(() => register("composer")),
    addSidebarFooterItem: vi.fn(() => register("footer")),
    addChatFooterItem: vi.fn(() => register("chat-footer")),
    addSlashCommand: vi.fn(() => register("slash")),
    addHeaderButton: vi.fn(() => {
      const remove = register("header");
      return { update: vi.fn(), remove };
    }),
    workspaceLayout: () => ({ open: vi.fn(), close: vi.fn() }),
    rpc: vi.fn(async () => ({ on: true, pins: [], sections: [], unreadCount: 0, repoError: null })),
    subscribe: vi.fn((contract: { name: string }, _input: unknown, onEvent: (event: unknown) => void) => {
      subscriptions.set(contract.name, onEvent);
      released.delete(contract.name);
      const handle = () => {
        released.add(contract.name);
        subscriptions.delete(contract.name);
      };
      return Object.assign(handle, { ready: Promise.resolve(), release: async () => handle() });
    }),
  };
  return {
    client,
    count: (kind: string) => live.get(kind) ?? 0,
    emit: (name: string, event: unknown) => subscriptions.get(name)?.(event),
    isSubscribed: (name: string) => subscriptions.has(name),
  };
}
