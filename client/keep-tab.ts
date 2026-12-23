// "Keep Plaza in the right panel": the first time a chat of a workspace is on screen on this device, Plaza
// adds its tab beside Files and Changes, behind the tab that is selected. Once per workspace, so a tab the
// user closes stays closed.
import { defineSettings } from "@getpaseo/plugin";
import { type PluginWorkspaceLayout, useSettings } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { z } from "zod";

/** Kept on the device: the workspaces that had their tab, and when. */
export const deviceSettings = defineSettings({
  id: "device",
  scope: "device",
  version: 1,
  schema: z.object({ tabs: z.record(z.string(), z.string()).default({}) }),
});

/** Workspaces remembered; the oldest go first. */
const MAX = 500;

export function remember(tabs: Readonly<Record<string, string>>, workspaceId: string, at: string): Record<string, string> {
  const kept = Object.entries(tabs).sort(([, a], [, b]) => b.localeCompare(a)).slice(0, MAX - 1);
  return { ...Object.fromEntries(kept), [workspaceId]: at };
}

/** Adds the tab without showing the panel or taking the selected tab. False when the app doesn't know the workspace. */
export function addTab(layout: Pick<PluginWorkspaceLayout, "get" | "open">, panelId: string, qualifiedId: string): boolean {
  try {
    if (!layout.get().tabs.some((tab) => tab.panelId === qualifiedId))
      layout.open({ panelId }, { placement: { type: "explorer" }, intent: "background" });
    return true;
  } catch {
    // PluginWorkspaceUnavailableError: tried again the next time a chat of it opens.
    return false;
  }
}

/** Workspaces handled since the app started: two chats side by side add one tab. */
const handled = new Set<string>();

export function useKeepTab({ on, workspaceId, open }: { on: boolean; workspaceId: string; open(): boolean }) {
  const device = useSettings(deviceSettings);
  const ready = device.status === "ready";
  const had = ready && device.values.tabs[workspaceId] !== undefined;
  useEffect(() => {
    if (!on || !ready || had || handled.has(workspaceId) || !open()) return;
    handled.add(workspaceId);
    void device.save({ tabs: remember(device.values.tabs, workspaceId, new Date().toISOString()) }, device.revision);
  }, [on, ready, had, workspaceId]);
}
