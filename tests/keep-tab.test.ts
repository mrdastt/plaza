import { describe, expect, it, vi } from "vitest";
import { addTab, remember } from "../client/keep-tab";

const layout = (...panelIds: string[]) => ({ get: () => ({ tabs: panelIds.map((panelId) => ({ panelId })) }) as never, open: vi.fn() });

describe("Plaza's own tab in the right panel", () => {
  it("is added behind the selected tab, without showing the panel", () => {
    const l = layout("paseo/agent");
    expect(addTab(l, "plaza", "plaza/plaza")).toBe(true);
    expect(l.open).toHaveBeenCalledExactlyOnceWith({ panelId: "plaza" }, { placement: { type: "explorer" }, intent: "background" });
  });

  it("is not added beside one that is open", () => {
    const l = layout("plaza/plaza");
    expect(addTab(l, "plaza", "plaza/plaza")).toBe(true);
    expect(l.open).not.toHaveBeenCalled();
  });

  it("is tried again later in a workspace the app doesn't know yet", () => {
    const l = { ...layout(), open: () => { throw new Error("unknown workspace"); } };
    expect(addTab(l as never, "plaza", "plaza/plaza")).toBe(false);
  });

  it("is remembered per workspace, the oldest ones forgotten past 500", () => {
    let tabs: Record<string, string> = {};
    for (let n = 0; n < 501; n++) tabs = remember(tabs, `w${n}`, new Date(n * 1000).toISOString());
    expect(Object.keys(tabs)).toHaveLength(500);
    expect([tabs.w0, tabs.w500]).toEqual([undefined, expect.any(String)]);
  });
});
