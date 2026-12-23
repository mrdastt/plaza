import { chatDefaults } from "./chat-defaults";

// The Plaza modules: id, name, one line on what it adds. Order is the order on the settings
// screen, in the pill and in the panel.
export const MODULE_IDS = ["status", "questions", "pins", "tasks", "guide"] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

export interface ModuleInfo {
  id: ModuleId;
  name: string;
  /** One line under the switch on the settings screen. */
  blurb: string;
}

export const MODULES: readonly ModuleInfo[] = [
  { id: "status", name: "Status", blurb: "What a chat is doing right now, in one line, and a summary when it ends." },
  { id: "questions", name: "Questions", blurb: "Decisions a chat asks you while it keeps working. Your answer reaches it as a message." },
  { id: "pins", name: "Pins", blurb: "Links and files a chat wants you to open again, in a pill above the message box and the Plaza side panel." },
  { id: "tasks", name: "Tasks", blurb: "The chat's task list and your ideas. Add one with /idea." },
  { id: "guide", name: "Agent guide", blurb: "Tells new chats which Plaza parts are on and how to use them." },
];

export const moduleName = (id: ModuleId): string => MODULES.find((m) => m.id === id)?.name ?? id;

export type Labels = Readonly<Record<string, string>> | null | undefined;

/** A chat's opt-out: label `plaza.skip` = "all", or a comma list of module ids ("questions,pins").
 * A skipped module gives that chat no tools, no guide line and no part in the panel; "guide"
 * skips the guide lines. Set by the plugin that starts the chat. */
export const SKIP_LABEL = "plaza.skip";

/** The modules a chat opted out of. Unknown names are ignored. */
export function skippedModules(labels: Labels): ReadonlySet<ModuleId> {
  const value = labels?.[SKIP_LABEL];
  const names = value === undefined ? chatDefaults(labels) : value.split(",").map((name) => name.trim().toLowerCase());
  return new Set(MODULE_IDS.filter((id) => names.includes("all") || names.includes(id)));
}

/** The modules a chat gets no tools and no guide line of: the ones it opted out of, and Questions in a
 * chat another chat started. Nobody watches that one; it reports to the chat that started it. */
export const untaughtModules = (labels: Labels): ReadonlySet<ModuleId> =>
  new Set([...skippedModules(labels), ...(labels?.[PARENT_LABEL] ? (["questions"] as const) : [])]);

/** Label `plaza.continues` = a chat's id: this chat goes on where that one stops, so once that chat is
 * archived its pins, tasks and open questions move here. Set by the plugin that starts the chat. */
export const CONTINUES_LABEL = "plaza.continues";

/** Paseo's label on a chat another chat started. */
const PARENT_LABEL = "paseo.parent-agent-id";
