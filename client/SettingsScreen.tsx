// One settings page: a line naming the machine whose settings these are, a switch per part with
// its own options under it (each row says Default or Set by you), plain words when a part is on but
// can't run, and the two rarely used status places under Advanced.
import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { Loading, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { MODULES, type ModuleId } from "../shared/modules";
import { type PlazaState, plazaState } from "../shared/rpc";
import { defaultSettings, settingsSchema, type StatusPlace, type PlazaSettings, plazaSettings } from "../shared/settings";
import { keepSubscribed } from "./subscribe";
import { space } from "./ui/tokens";

const PLACES: { place: StatusPlace; label: string; hint: string }[] = [
  { place: "row", label: "On the workspace's sidebar row", hint: "A short status under the workspace's name in the sidebar." },
  { place: "composer", label: "Above the message box", hint: "The chat's status in one line, just above where you type." },
  { place: "composerNoRow", label: "Above the message box without a sidebar row", hint: "The same line, only in chats whose workspace isn't in the sidebar." },
  { place: "header", label: "In the workspace header", hint: "A button at the top of the workspace with its newest status." },
  { place: "footer", label: "At the bottom of the sidebar", hint: "How many chats are working; tap it for the list." },
];

/** The status places most people use, shown under Status; the rest wait under Advanced. */
const MAIN_PLACES: readonly StatusPlace[] = ["row", "composer", "composerNoRow"];
const DEFAULTS = defaultSettings();

/** " · Default" or " · Set by you", for a value compared with its default. */
export const source = (value: unknown, fallback: unknown): string => ` · ${JSON.stringify(value) === JSON.stringify(fallback) ? "Default" : "Set by you"}`;

const GUIDE_HINT = "Tells new chats which Plaza parts are on and how to use them. Chats another plugin opted out don't get it.";

/** Plaza's one settings document, read and saved the way the settings page does it. The side
 * panel's Settings part uses this too, so both write the same settings: there is no second copy. */
export function usePlazaSettings(client: PluginClientContext) {
  const settings = useSettings(plazaSettings);
  const [state, setState] = useState<PlazaState | null>(null);
  useEffect(() => {
    const handle = keepSubscribed(client, plazaState, setState, "settings state");
    return () => handle?.();
  }, []);
  if (settings.status !== "ready") return { status: settings.status, state, reset: () => void settings.reset() } as const;
  const values = settingsSchema.parse(settings.values);
  const save = (change: (draft: PlazaSettings) => void) => {
    const next = structuredClone(values);
    change(next);
    void settings.save(next, settings.revision);
  };
  return { status: "ready", state, values, save, saving: settings.saving, saveError: settings.saveError, reset: () => void settings.reset() } as const;
}

type ReadySettings = Extract<ReturnType<typeof usePlazaSettings>, { status: "ready" }>;

/** A switch per module, with "Open the panel when a chat asks" under Questions, and the other
 * options under their module while it is on (`options`: the settings page). */
export function ModuleSwitches({ form, options }: { form: ReadySettings; options: boolean }) {
  const { values, state, save, saving } = form;
  return (
    <>
      {MODULES.map((module) => {
        const live = state?.modules[module.id];
        const blocked = live?.reason ?? null;
        const on = values.modules[module.id].on;
        let hint = blocked ?? module.blurb;
        if (module.id === "guide" && !blocked) {
          hint = GUIDE_HINT;
          if (state?.guideUnsupported.length)
            hint += ` Chats of ${state.guideUnsupported.join(", ")} don't take it: that provider ignores added instructions.`;
        }
        return (
          <View key={module.id}>
            <SettingsSwitch
              label={module.name}
              hint={options ? `${hint}${blocked ? "" : source(on, DEFAULTS.modules[module.id].on)}` : (blocked ?? undefined)}
              value={on && !blocked}
              disabled={Boolean(blocked) || saving}
              onValueChange={(value) => save((draft) => void (draft.modules[module.id as ModuleId].on = value))}
            />
            {module.id === "questions" && on && !blocked ? (
              <SettingsSwitch
                label="Open the panel when a chat asks"
                hint={options ? `Shows Plaza in the right sidebar on the chat with a new question. Not on a phone, where it would cover the chat.${source(values.modules.questions.openPanel, DEFAULTS.modules.questions.openPanel)}` : undefined}
                value={values.modules.questions.openPanel}
                disabled={saving}
                onValueChange={(value) => save((draft) => void (draft.modules.questions.openPanel = value))}
              />
            ) : null}
            {options && module.id === "pins" && on && !blocked ? (
              <SettingsSwitch
                label="Pins from the project"
                hint={`Also show the pins a project lists for itself.${source(values.modules.pins.repoPins, DEFAULTS.modules.pins.repoPins)}`}
                value={values.modules.pins.repoPins}
                disabled={saving}
                onValueChange={(value) => save((draft) => void (draft.modules.pins.repoPins = value))}
              />
            ) : null}
            {options && module.id === "status" && on && !blocked
              ? MAIN_PLACES.map((place) => <PlaceSwitch key={place} form={form} place={place} />)
              : null}
          </View>
        );
      })}
    </>
  );
}

/** One place the status shows, as a switch with its hint and whether it is the default. */
function PlaceSwitch({ form, place }: { form: ReadySettings; place: StatusPlace }) {
  const { label, hint } = PLACES.find((p) => p.place === place)!;
  const value = form.values.modules.status[place];
  return (
    <SettingsSwitch
      label={label}
      hint={`${hint}${source(value, DEFAULTS.modules.status[place])}`}
      value={value}
      disabled={form.saving}
      onValueChange={(next) => form.save((draft) => void (draft.modules.status[place] = next))}
    />
  );
}

export function makeSettingsScreen(client: PluginClientContext) {
  return function SettingsScreen({ layout, host }: PluginSurfaceProps) {
    const machine = host.label.trim() || "this computer";
    const form = usePlazaSettings(client);
    const [advanced, setAdvanced] = useState(false);
    if (form.status === "loading") return <Loading />;
    if (form.status !== "ready")
      return (
        <SettingsSection title={`Plaza on ${machine}`}>
          <SettingsCard>
            <SettingsAction label="These settings couldn't be read" hint="Reset puts every Plaza setting back to its default." actionLabel="Reset" onPress={form.reset} />
          </SettingsCard>
        </SettingsSection>
      );
    const status = form.values.modules.status;
    const statusOn = form.values.modules.status.on && !form.state?.modules.status?.reason;
    const more = PLACES.filter((p) => !MAIN_PLACES.includes(p.place));
    return (
      <ScrollView contentContainerStyle={{ padding: layout.compact ? space.s4 : 0, gap: space.s4 }}>
        <SettingsSection title={`Plaza on ${machine}`}>
          <SettingsCard>
            <SettingsRow label={`Settings for ${machine}`} hint={`Plaza shows what each chat is doing, what it asks you, what it made and what is left to do. Each machine keeps its own Plaza settings; these apply to chats on ${machine}.`} />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title="Parts">
          <SettingsCard>
            <ModuleSwitches form={form} options />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title="Right panel">
          <SettingsCard>
            <SettingsSwitch
              label="Keep Plaza in the right panel"
              hint={`Adds a Plaza tab beside Files and Changes, once in each workspace on each device. Close the tab and it stays closed there.${source(form.values.keepTab, DEFAULTS.keepTab)}`}
              value={form.values.keepTab}
              disabled={form.saving}
              onValueChange={(value) => form.save((draft) => void (draft.keepTab = value))}
            />
          </SettingsCard>
        </SettingsSection>
        {statusOn ? (
          <SettingsSection title="Advanced">
            <SettingsCard>
              <SettingsAction
                label="More places for the status"
                hint={`In the workspace header and at the bottom of the sidebar${source(more.map((p) => status[p.place]), more.map((p) => DEFAULTS.modules.status[p.place]))}`}
                actionLabel={advanced ? "Hide" : "Show"}
                onPress={() => setAdvanced((open) => !open)}
              />
              {advanced ? more.map(({ place }) => <PlaceSwitch key={place} form={form} place={place} />) : null}
            </SettingsCard>
          </SettingsSection>
        ) : null}
        {form.saveError ? <SettingsRow label="Couldn't save that change" hint="Try again in a moment." error={form.saveError} /> : null}
      </ScrollView>
    );
  };
}
