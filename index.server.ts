import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import path from "node:path";
import {
  addIdea,
  answerQuestion,
  discardQuestion,
  skipQuestion,
  editTask,
  removeTask,
  undoRemoveTask,
  keepPin,
  listPins,
  listTasks,
  pinCounts,
  type PinSnapshot,
  questionsOpen,
  readPins,
  removePin,
  statusAll,
  taskCounts,
  tellAgent,
  undoRemovePin,
  type PlazaState,
  plazaState,
} from "./shared/rpc";
import { settingsSchema, plazaSettings } from "./shared/settings";
import { paseoHome, watchRegistryPins } from "./server/clash";
import { pinsModule } from "./server/pins/module";
import { PinStore } from "./server/pins/store";
import { PerChat } from "./server/per-chat";
import { ModuleRunner, type ServerModule } from "./server/runner";
import { channel } from "./server/channel";
import { questionsModule, withNews } from "./server/questions/module";
import { QuestionService } from "./server/questions/service";
import { statusModule } from "./server/status/module";
import { StatusService } from "./server/status/service";
import { tasksModule } from "./server/tasks/module";
import { TaskService } from "./server/tasks/service";
import { CONTINUES_LABEL, type ModuleId } from "./shared/modules";

type Counts = Record<string, { count: number; unread: number; error?: boolean; rev: number }>;

export default function contribute(server: PluginServerContext) {
  const home = paseoHome();
  const dataDir = path.join(home, "plugin-data", "plaza");
  let api: PaseoApi | undefined;
  // The server learns the Paseo API from the first call that brings it; Status then puts the
  // stored statuses back into metadata (they were cleared when the plugin last stopped).
  const useApi = (paseo: PaseoApi) => {
    if (api) return;
    api = paseo;
    if (runner.isActive("status")) void status.load().catch((error) => console.error("plaza status: loading failed", error));
    void moveOld().then(() => (runner.isActive("questions") ? questions.sweep(paseo) : undefined)).catch((error) => console.error("plaza: sorting stored items by chat failed", error));
  };
  const states = channel<PlazaState>();
  const countEvents = channel<{ chats: Counts }>();
  let counts: Counts = {};
  const sendCounts = () => countEvents.send({ chats: runner.isActive("pins") ? counts : {} });

  const store = new PinStore({
    directory: path.join(dataDir, "chats", "pins"),
    workspaceRoot: async (id) => {
      const workspaceId = (await api?.agents.ref(id).refresh())?.agent.workspaceId;
      return (workspaceId && (await api?.workspaces.ref(workspaceId).refresh())?.workspaceDirectory) || null;
    },
    repoPins: () => runner.settings.modules.pins.repoPins,
    onChange: (agentId, next) => {
      counts = { ...counts, [agentId]: { ...next, rev: (counts[agentId]?.rev ?? 0) + 1 } };
      sendCounts();
    },
  });
  const recount = () => {
    const before = counts;
    void store.allCounts().then((all) => {
      // A chat that saved its pins meanwhile is newer than what was read here.
      const read = Object.entries(all).filter(([id]) => counts[id]?.rev === before[id]?.rev);
      counts = { ...counts, ...Object.fromEntries(read.map(([id, c]) => [id, { ...c, rev: (counts[id]?.rev ?? 0) + 1 }])) };
      sendCounts();
    }, (error) => console.error("plaza pins: counting failed", error));
  };

  const isOn = (id: ModuleId) => () => runner.isActive(id);

  const statusEvents = channel<{ workspaces: ReturnType<StatusService["all"]>; tasks?: ReturnType<TaskService["allProgress"]> }>();
  // The bar on a chat's status counts its tasks.
  const statusEvent = () =>
    runner.isActive("status") ? { workspaces: status.all(), ...(runner.isActive("tasks") ? { tasks: tasks.allProgress() } : {}) } : { workspaces: {} };
  const status = new StatusService(path.join(dataDir, "status"), () => api, () => statusEvents.send(statusEvent()));

  const questionEvents = channel<{ questions: ReturnType<QuestionService["waiting"]> }>();
  const questionEvent = () => ({ questions: runner.isActive("questions") ? questions.waiting() : [] });
  const questions = new QuestionService(path.join(dataDir, "chats", "questions"), () => questionEvents.send(questionEvent()));

  const taskEvents = channel<{ chats: ReturnType<TaskService["allCounts"]> }>();
  const taskEvent = () => ({ chats: runner.isActive("tasks") ? tasks.allCounts() : {} });
  const tasks = new TaskService(path.join(dataDir, "chats", "tasks"), () => {
    taskEvents.send(taskEvent());
    statusEvents.send(statusEvent());
  });

  const perChat = new PerChat(dataDir, { pins: store, tasks, questions });
  const moveOld = () => (api ? perChat.move(api) : Promise.resolve());

  const clash = watchRegistryPins(home, () => runner.reconcile());
  const modules: ServerModule[] = [
    statusModule({ service: status, isOn: isOn("status"), onApi: (context) => useApi(context.paseo) }),
    questionsModule({ service: questions, isOn: isOn("questions"), api: () => api, onApi: (context) => useApi(context.paseo) }),
    pinsModule({ store, dataDir, isOn: isOn("pins"), registryPinsOn: () => clash.on, onStarted: () => void moveOld().catch((error) => console.error("plaza: sorting stored items by chat failed", error)).then(recount) }),
    tasksModule({ service: tasks, isOn: isOn("tasks") }),
    { id: "guide" },
  ];
  const runner = new ModuleRunner(modules, (state) => {
    states.send(state);
    sendCounts();
    statusEvents.send(statusEvent());
    questionEvents.send(questionEvent());
    taskEvents.send(taskEvent());
  });

  const settings = server.registerSettings(plazaSettings);
  let repoPins: boolean | undefined;
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    const values = state.status === "ready" ? settingsSchema.parse(state.values) : undefined;
    runner.reconcile(values);
    if (values && repoPins !== undefined && values.modules.pins.repoPins !== repoPins) recount();
    if (values) repoPins = values.modules.pins.repoPins;
  };
  void settings.read().then(apply, (error) => {
    console.error("plaza: reading settings failed", error);
    runner.reconcile();
  });
  const unsubscribe = settings.subscribe(apply);

  server.handle(plazaState, (_input, { push, signal }) => {
    states.add(push, signal);
    void push(runner.state()).catch(() => undefined);
  });
  server.handle(pinCounts, (_input, { push, signal, paseo }) => {
    useApi(paseo);
    countEvents.add(push, signal);
    void push({ chats: runner.isActive("pins") ? counts : {} }).catch(() => undefined);
  });

  server.handle(statusAll, (_input, { push, signal, paseo }) => {
    useApi(paseo);
    statusEvents.add(push, signal);
    void push(statusEvent()).catch(() => undefined);
  });
  server.handle(questionsOpen, (_input, { push, signal, paseo }) => {
    useApi(paseo);
    questionEvents.add(push, signal);
    void push(questionEvent()).catch(() => undefined);
  });
  server.handle(taskCounts, (_input, { push, signal, paseo }) => {
    useApi(paseo);
    taskEvents.add(push, signal);
    void push(taskEvent()).catch(() => undefined);
  });
  const need = (id: ModuleId, name: string) => {
    if (!runner.isActive(id)) throw new Error(`${name} is off in Plaza settings.`);
  };
  server.handle(answerQuestion, async ({ agentId, id, choice, text }, { paseo }) => {
    need("questions", "Questions");
    await questions.answer(paseo, agentId, id, text !== undefined ? { text } : { choice: choice! });
    return { ok: true as const };
  });
  server.handle(skipQuestion, async ({ agentId, id }, { paseo }) => {
    need("questions", "Questions");
    await questions.skip(paseo, agentId, id);
    return { ok: true as const };
  });
  server.handle(discardQuestion, async ({ agentId, id }) => {
    need("questions", "Questions");
    await questions.discard(agentId, id);
    return { ok: true as const };
  });
  server.handle(listTasks, async ({ agentId }) => {
    if (!runner.isActive("tasks")) return { on: false, tasks: [] };
    return { on: true, tasks: await tasks.list(agentId) };
  });
  server.handle(addIdea, async ({ agentId, text }) => {
    need("tasks", "Tasks");
    return { task: await tasks.add(agentId, text, "idea", "you") };
  });
  server.handle(editTask, async ({ agentId, id, text, state }) => {
    need("tasks", "Tasks");
    return { task: await tasks.edit(agentId, id, { text, state }) };
  });
  server.handle(removeTask, async ({ agentId, id }) => {
    need("tasks", "Tasks");
    return { removal: await tasks.remove(agentId, id) };
  });
  server.handle(undoRemoveTask, async ({ agentId, removalId }) => {
    need("tasks", "Tasks");
    return { task: await tasks.undo(agentId, removalId) };
  });
  server.handle(tellAgent, async ({ agentId, id }, { paseo }) => {
    need("tasks", "Tasks");
    return { task: await tasks.tell(paseo, agentId, id) };
  });

  const off: PinSnapshot = { on: false, pins: [], sections: [], unreadCount: 0, repoError: null };
  const pinsOn = () => {
    if (!runner.isActive("pins")) throw new Error("Pins is off in Plaza settings.");
  };
  server.handle(listPins, async ({ agentId }, { paseo }) => {
    useApi(paseo);
    if (!runner.isActive("pins")) return off;
    return { on: true, ...(await store.snapshot(agentId)) };
  });
  server.handle(keepPin, async ({ agentId, key, instanceId, kept }) => {
    pinsOn();
    return { on: true, ...(await store.setKept(agentId, key, instanceId, kept)) };
  });
  server.handle(removePin, async ({ agentId, key, instanceId, requestId }) => {
    pinsOn();
    return { on: true, ...(await store.removeByUser(agentId, key, instanceId, requestId)) };
  });
  server.handle(undoRemovePin, async ({ agentId, removalId }) => {
    pinsOn();
    return { on: true, ...(await store.undoRemove(agentId, removalId)) };
  });
  server.handle(readPins, async ({ agentId, entries }) => {
    pinsOn();
    return { on: true, ...(await store.markRead(agentId, entries)) };
  });

  const removeHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    useApi(paseo);
    const continued = request.labels[CONTINUES_LABEL];
    if (continued && request.purpose !== "history")
      void perChat.continues(paseo, request.agentId, continued).catch((error) => console.error("plaza: taking over another chat's items failed", error));
    const { tools, lines } = runner.contributions(request);
    if (!tools.length && !lines.length) return undefined;
    return {
      ...request,
      tools: [...request.tools, ...tools.map((tool) => withNews(questions, tool))],
      ...(lines.length ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), lines.join("\n")] } : {}),
    };
  });

  // A turn that ends while the status still says "working" shows as stopped. The next turn of a
  // stopped or done chat shows it as working; if it ends without a new status, the old one is back. An archived chat's status and open
  // questions go.
  const removeTurnStartHook = server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
    useApi(paseo);
    if (runner.isActive("status") && agent.workspaceId) await status.turnStarted(agent.id, agent.workspaceId, turnId);
    await questions.reopen(agent.id);
    await questions.touch(agent.id);
  });
  const removeTurnHook = server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo }) => {
    useApi(paseo);
    if (runner.isActive("status") && agent.workspaceId) await status.turnEnded(agent.id, agent.workspaceId, turnId);
    else status.running.delete(agent.id);
    await questions.touch(agent.id);
  });
  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    useApi(paseo);
    if (runner.isActive("status") && agent.workspaceId) await status.forget(agent.id, agent.workspaceId);
    // The chat that continues this one takes its open questions before the rest go.
    await perChat.archived(agent.id).catch((error) => console.error("plaza: handing an archived chat's items on failed", error));
    await questions.forget(agent.id);
  });

  return async () => {
    removeHook();
    removeTurnStartHook();
    removeTurnHook();
    removeArchiveHook();
    void unsubscribe();
    clash.stop();
    await runner.stop();
    await perChat.close();
    await Promise.all([store.close(), status.close(), questions.close(), tasks.close()]);
  };
}
