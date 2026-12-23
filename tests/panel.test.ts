import { describe, expect, it } from "vitest";
import { chatInFocus, closeOtherPlazaTabs } from "../client/shell";

const chat = (id: string, agentId: string) => ({ id, panelId: "paseo/agent", params: { agentId } });
const other = (id: string, panelId: string) => ({ id, panelId, params: {} });

describe("the chat the Plaza panel follows", () => {
  it("is the chat in the focused pane", () => {
    const tabs = [chat("t1", "a1"), chat("t2", "a2")];
    expect(chatInFocus({ focusedTabId: "t2", tabs }, "a1")).toBe("a2");
  });

  it("stays on the last chat while another tab has the focus and that chat is still open", () => {
    const tabs = [chat("t1", "a1"), other("t2", "paseo/terminal"), other("t3", "plaza/plaza")];
    expect(chatInFocus({ focusedTabId: "t3", tabs }, "a1")).toBe("a1");
    expect(chatInFocus({ focusedTabId: "t2", tabs }, "a1")).toBe("a1");
  });

  it("is none when no chat was in view or its tab closed", () => {
    const tabs = [chat("t1", "a1"), other("t2", "paseo/terminal")];
    expect(chatInFocus({ focusedTabId: "t2", tabs }, null)).toBeNull();
    expect(chatInFocus({ focusedTabId: "t2", tabs }, "gone")).toBeNull();
    expect(chatInFocus({ focusedTabId: null, tabs: [] }, null)).toBeNull();
  });
});

describe("one Plaza tab per workspace", () => {
  const layout = (...ids: string[]) => {
    let tabs = [chat("c1", "a1"), other("t1", "paseo/terminal"), ...ids.map((id) => other(id, "plaza/plaza"))];
    return { get: () => ({ tabs }) as never, close: (id: string) => void (tabs = tabs.filter((tab) => tab.id !== id)), ids: () => tabs.map((tab) => tab.id) };
  };

  it("keeps the tab just opened from the + menu and closes the older one", () => {
    const open = layout("old", "new");
    closeOtherPlazaTabs(open, "new");
    expect(open.ids()).toEqual(["c1", "t1", "new"]);
  });

  it("keeps one when two are shown at once", () => {
    const open = layout("p1", "p2");
    closeOtherPlazaTabs(open, "p1");
    closeOtherPlazaTabs(open, "p2");
    expect(open.ids()).toEqual(["c1", "t1", "p1"]);
  });
});
