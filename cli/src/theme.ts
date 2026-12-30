/** The web app's own colors. Chalk maps them to 256 or 16 colors where the terminal has no more. */
export type Theme = Record<"bg" | "side" | "panel" | "hover" | "line" | "fg" | "muted" | "mark" | "accent" | "onAccent" | "link" | "err" | "ok" | "warn", string> & {
  /** Blues that 256 colors have exactly: behind the item under the cursor, and the towers from the floor up. */
  glow: string[];
  sky: string[];
};

export const THEMES: Record<"dark" | "light", Theme> = {
  dark: { bg: "#161412", side: "#1c1917", panel: "#24211e", hover: "#3a342e", line: "#4a433b", fg: "#f5f0e8", muted: "#c4beb6", mark: "#d6d3d1", accent: "#f5f0e8", onAccent: "#1c1917", link: "#7aa7ff", err: "#fca5a5", ok: "#86efac", warn: "#fcd34d", glow: ["#005faf", "#00005f"], sky: ["#00005f", "#000087", "#0000af", "#005fd7", "#0087ff", "#5fafff", "#87d7ff"] },
  light: { bg: "#f7f4ee", side: "#efeae1", panel: "#fffdf9", hover: "#e0d8c9", line: "#c9bfae", fg: "#1c1917", muted: "#57534e", mark: "#44403c", accent: "#1c1917", onAccent: "#faf7f2", link: "#1d4ed8", err: "#b42318", ok: "#3f7330", warn: "#92400e", glow: ["#87afff", "#afd7ff"], sky: ["#d7d7ff", "#afd7ff", "#87afff", "#5f87ff"] },
};

const HUES = {
  dark: ["#d97757", "#7aa7ff", "#86efac", "#e879f9", "#fcd34d", "#67e8f9", "#fda4af", "#c4b5fd"],
  light: ["#b4532f", "#1d4ed8", "#3f7330", "#a21caf", "#92400e", "#0e7490", "#be123c", "#6d28d9"],
};
const BRANDS: [RegExp, number, string][] = [[/engineer/i, 4, "▣"], [/cursor/i, 1, "◆"], [/grok/i, 5, "⌀"], [/duet/i, 0, "∞"], [/claude/i, 0, "✳"]];

/** One color per person, the same everywhere, plus a mark so color never carries the meaning alone. */
export function faceOf(name: string, label: string | null | undefined, mode: "dark" | "light"): { color: string; mark: string } {
  const brand = BRANDS.find(([pattern]) => pattern.test(name)) ?? BRANDS.find(([pattern]) => pattern.test(label ?? ""));
  const hash = [...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) % 9973, 0);
  return { color: HUES[mode][brand ? brand[1] : hash % HUES[mode].length]!, mark: brand?.[2] ?? [...name][0]?.toUpperCase() ?? "?" };
}

/** The terminal's own background when it says so, or dark. */
export function defaultMode(): "dark" | "light" {
  const background = Number(process.env.COLORFGBG?.split(";").at(-1));
  return background === 7 || background === 15 ? "light" : "dark";
}

/** The web app's DM wordmark. */
export const LOGO = ["####  #     #", "#   # ##   ##", "#   # # # # #", "#   # #  #  #", "#   # #     #", "####  #     #"];
/** Two rows in one with half blocks, for a short or narrow window. */
export const LOGO_SMALL = [0, 2, 4].map((row) =>
  [...LOGO[row]!].map((top, i) => (top === "#" ? (LOGO[row + 1]![i] === "#" ? "█" : "▀") : LOGO[row + 1]![i] === "#" ? "▄" : " ")).join(""));
