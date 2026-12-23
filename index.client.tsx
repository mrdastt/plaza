import type { PluginClientContext } from "@getpaseo/plugin/client";
import { settingsRpc } from "@getpaseo/plugin";
import { MODULE_IDS, type ModuleId } from "./shared/modules";
import { type PlazaState, plazaState } from "./shared/rpc";
import { PLUGIN_ICON } from "./shared/icon";
import { settingsSchema, plazaSettings } from "./shared/settings";
import { PlazaHost } from "./client/host";
import { pinsClientModule } from "./client/pins";
import { questionsClientModule } from "./client/questions";
import { Live } from "./client/live";
import { ClientRunner } from "./client/runner";
import { makeSettingsScreen } from "./client/SettingsScreen";
import { openPlazaPanel, revealForQuestion, startShell } from "./client/shell";
import { statusClientModule } from "./client/status";
import { tasksClientModule } from "./client/tasks";
import { keepSubscribed } from "./client/subscribe";

/** The modules the server says are running; the Agent guide has no client part. */
export const activeModules = (state: PlazaState): Set<ModuleId> =>
  new Set(MODULE_IDS.filter((id) => state.modules[id].active));

/** What the panel says when no part is on. */
export const noteFor = (state: PlazaState): string =>
  state.modules.pins.on && state.modules.pins.reason ? state.modules.pins.reason : "Status, Questions, Pins and Tasks are all off.";

export default function contribute(client: PluginClientContext) {
  const host = new PlazaHost();
  const runner = new ClientRunner([
    statusClientModule(client, host),
    questionsClientModule(client, host, (workspaceId, agentId, compact) => revealForQuestion(client.workspaceLayout(workspaceId), agentId, compact)),
    pinsClientModule(client, host),
    tasksClientModule(client, host, (workspaceId, agentId, asTab) => openPlazaPanel(client.workspaceLayout(workspaceId), { agentId }, { asTab })),
  ]);
  const keepTab = new Live(false);
  const stopShell = startShell(client, host, keepTab);
  const removeSettings = client.addSettingsScreen({ id: "plaza", title: "Plaza", icon: PLUGIN_ICON, Component: makeSettingsScreen(client) });

  // The server's module state: follows settings and the Pins plugin check without a reload.
  const handle = keepSubscribed(client, plazaState, (state) => {
    host.setNote(noteFor(state));
    keepTab.set(state.keepTab);
    runner.reconcile(activeModules(state), state);
  }, "module state");
  if (!handle) {
    // Apps without subscriptions: read the settings once.
    void client.rpc(settingsRpc(plazaSettings.id).read, {}).then((read) => {
      if (read.status !== "ready") return;
      const values = settingsSchema.parse(read.values);
      runner.reconcile(new Set(MODULE_IDS.filter((id) => values.modules[id].on)));
    }, () => undefined);
  }

  return () => {
    handle?.();
    runner.stop();
    stopShell();
    removeSettings();
  };
}
