// Plaza design tokens. Screen code takes sizes, spacing,
// radii and durations from here and colours from Paseo's theme roles only.
import type { PluginTheme } from "@getpaseo/plugin";
import { Platform, type TextStyle } from "react-native";

export const type = {
  title: { fontSize: 17, lineHeight: 24, fontWeight: "600" },
  heading: { fontSize: 15, lineHeight: 22, fontWeight: "500" },
  body: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  meta: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
  micro: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
} as const satisfies Record<string, TextStyle>;

/** Paseo's authored interface size; text scales from it. */
export const UI_BASE = 14;

/** A type role at the user's interface size (Settings > Appearance): Paseo's theme carries it. */
export function font(theme: Pick<PluginTheme, "fontSize">, role: keyof typeof type): TextStyle {
  const scale = (theme.fontSize?.base ?? UI_BASE) / UI_BASE;
  const spec = type[role];
  return { fontSize: Math.round(spec.fontSize * scale * 2) / 2, lineHeight: Math.round(spec.lineHeight * scale), fontWeight: spec.fontWeight };
}

/** An icon size at the user's interface size, so a glyph keeps its weight beside scaled text. */
export const scaled = (theme: Pick<PluginTheme, "fontSize">, size: number) => Math.round((size * (theme.fontSize?.base ?? UI_BASE)) / UI_BASE);

/** Text large enough that a header has no room for more than its name. */
export const isLarge = (theme: Pick<PluginTheme, "fontSize">) => (theme.fontSize?.base ?? UI_BASE) > 16;

/** The 4 px grid. */
export const space = { s1: 4, s2: 8, s3: 12, s4: 16, s5: 20, s6: 24 } as const;

/** r1 small controls, r2 rows and buttons, r3 cards (a part in the side panel). */
export const radius = { r1: 6, r2: 10, r3: 14, pill: 999 } as const;

/** Tints of a theme colour: a state chip's fill, a pressed row. Hex alpha appended to the role. */
export const tint = { chip: "1f", press: "14" } as const;

/** Row heights: dense lists and the touch minimum. */
export const rows = { dense: 36, touch: 44, rich: 56 } as const;

/** Icon sizes: inline with text, and leading a row. */
export const icon = { inline: 14, row: 16 } as const;

/** The status's task bar. */
export const bar = { height: 6 } as const;

/** How long a removed pin or task can be brought back from the list. */
export const UNDO_MS = 6000;

/** A word longer than its line breaks. Phones do so by themselves; on the web it has to be said. */
export const breaks = (Platform.OS === "web" ? { overflowWrap: "anywhere" } : {}) as TextStyle;

/** Text beside something else in a row: it gives way, and a long word (a path, a link) breaks. */
export const wrap = { flex: 1, minWidth: 0, ...breaks } as const;

export const tabular: TextStyle = { fontVariant: ["tabular-nums"] };
