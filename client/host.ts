// The shared Plaza pill and panel host the parts of each module that is on. A module adds
// its part when it starts and removes it in its cleanup; the pill and the panel follow at once.
import type { ComponentType } from "react";
import { useSyncExternalStore } from "react";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { MODULE_IDS, type ModuleId, skippedModules } from "../shared/modules";

export interface PartProps extends PluginHostProps {
  workspaceId: string;
  /** The chat whose things these are: the one in view. */
  agentId: string;
  /** In the pill's popover (short) or the side panel (everything). */
  place: "popover" | "panel";
  /** Closes the popover; undefined in the panel. */
  close?: () => void;
  /** What the panel was opened to do: "idea" opens and focuses the Add idea field. */
  focus?: string;
  /** Folded, for a part with `folds`: its section leaves only that out. */
  folded?: boolean;
}

export interface PlazaPart {
  id: ModuleId;
  /** Name in the panel heading and the popover. */
  name: string;
  /** The side panel's one line while the part has nothing: what will appear and how. */
  empty: string;
  icon: string;
  /** What the pill says when this part is the only one with something to show: "2 tasks". A part
   * without one stays out of the pills and their popovers. */
  pillLabel?(count: number): string;
  /** The part has a pill of its own instead of a place in the Plaza pill (Pins). */
  ownPill?: boolean;
  count(agentId: string): number;
  /** Fetch a chat's data once, so the count is right before anything changed. */
  ensure?(agentId: string): void;
  /** Calls back when any count changes. */
  subscribe(listener: () => void): () => void;
  Section: ComponentType<PartProps>;
  /** A part that keeps its top when folded (Status): what folds away ("earlier"), and whether the chat
   * has any of it. Its section draws both states. Without this, folding hides the whole section. */
  folds?: { what: string; has(agentId: string): boolean };
  /** Whether the part has anything to show; an empty part is a folded one-line header. Default: a count. */
  hasContent?(agentId: string): boolean;
  /** A count of this part needs the user: the pill turns amber (Questions). */
  urgent?: boolean;
  /** A small action at the end of the part's header (Tasks' "Add idea"). */
  HeaderAction?: ComponentType<PartProps>;
}

export const hasContent = (part: PlazaPart, agentId: string) =>
  part.hasContent ? part.hasContent(agentId) : part.count(agentId) > 0;

/** The parts of the pill, its popover and the panel for the chat in view: none the chat opted out of
 * (`plaza.skip`). */
export const partsForChat = (parts: readonly PlazaPart[], labels: Readonly<Record<string, string>> | null) => {
  const skip = skippedModules(labels);
  return parts.filter((part) => !skip.has(part.id));
};

export class PlazaHost {
  private readonly parts = new Map<ModuleId, PlazaPart>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe = new Map<ModuleId, () => void>();
  private version = 0;
  /** What the panel says when no part is on. */
  note = "Status, Questions, Pins and Tasks are all off.";

  setNote(note: string) {
    if (note === this.note) return;
    this.note = note;
    this.changed();
  }

  add(part: PlazaPart): () => void {
    this.parts.set(part.id, part);
    this.unsubscribe.set(part.id, part.subscribe(() => this.changed()));
    this.changed();
    return () => {
      if (this.parts.get(part.id) !== part) return;
      this.parts.delete(part.id);
      this.unsubscribe.get(part.id)?.();
      this.unsubscribe.delete(part.id);
      this.changed();
    };
  }

  /** In module order: the same in the pill, the popover and the panel. */
  list(): PlazaPart[] {
    return [...this.parts.values()].sort((a, b) => MODULE_IDS.indexOf(a.id) - MODULE_IDS.indexOf(b.id));
  }

  get size(): number {
    return this.parts.size;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): number => this.version;

  private changed() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/** Re-renders when a part is added or removed, or a count changes. */
export function useHost(host: PlazaHost): PlazaPart[] {
  useSyncExternalStore(host.subscribe, host.snapshot, host.snapshot);
  return host.list();
}

/** The parts of the Plaza pill and its popover, or with `own` the one part whose own pill it is. */
export const inPill = (parts: readonly PlazaPart[], own?: ModuleId) =>
  parts.filter((part) => part.pillLabel && (own ? part.id === own : !part.ownPill));

/** Paseo cuts a pill's label at about this many characters. */
export const PILL_MAX = 16;

/** What the pill shows for a chat: null when nothing has a count. The label names the most
 * urgent part with something (a question first, then module order) and adds "+N" for the rest:
 * "1 question +3". The title lists everything. A part with its own pill (Pins) counts only there: `own` names it.
 * Amber while a part that needs the user has one. */
export function pillFor(
  parts: readonly PlazaPart[],
  agentId: string,
  own?: ModuleId,
): { label: string; title: string; icon: string; total: number; urgent: boolean } | null {
  const shown = inPill(parts, own)
    .map((part) => ({ part, count: part.count(agentId) }))
    .filter((p) => p.count > 0)
    .sort((a, b) => Number(!!b.part.urgent) - Number(!!a.part.urgent));
  if (!shown.length) return null;
  const [first, ...rest] = shown;
  const total = shown.reduce((sum, p) => sum + p.count, 0);
  const more = total - first.count;
  const words = first.part.pillLabel!(first.count);
  const label = more && `${words} +${more}`.length <= PILL_MAX ? `${words} +${more}` : words;
  const title = [first, ...rest].map((p) => p.part.pillLabel!(p.count)).join(", ");
  return { label, title, icon: first.part.icon, total, urgent: !!first.part.urgent };
}
