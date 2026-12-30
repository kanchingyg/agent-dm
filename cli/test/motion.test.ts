import { expect, test } from "bun:test";
import { lineWidth, nearest } from "../src/lines";
import { aim, EYE, eye, glow, smallEyes, sweep, towers } from "../src/motion";
import { bytesOf } from "../src/mouse";
import { THEMES } from "../src/theme";

test("eyes turn to what they look at, and nothing changes width as it moves", () => {
  expect(aim({ x: 50, y: 10 }, { x: 90, y: 10 }, 3)).toEqual({ dx: 3, dy: 0 });
  expect(aim({ x: 50, y: 10 }, { x: 50, y: 0 }, 3).dy).toBe(-3);
  expect(aim({ x: 50, y: 10 }, null, 3)).toEqual({ dx: 0, dy: 0 });
  for (const theme of Object.values(THEMES)) {
    for (const lid of [0, 0.5, 1]) for (const d of [-3, 0, 3]) for (const line of eye({ dx: d, dy: -d, lid }, theme)) expect(lineWidth(line)).toBe(EYE);
    for (let tick = 0; tick < 200; tick += 7) {
      for (const line of towers(77, 9, tick, theme)) expect(lineWidth(line)).toBe(77);
      expect(lineWidth(sweep("─".repeat(50), 0, 50, tick, theme))).toBe(50);
    }
    expect(lineWidth(glow([{ t: "▸ COORDINACIÓN 日本 " }, { t: "note" }], 60, theme, theme.bg))).toBe(60);
  }
  for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) expect(smallEyes({ dx, dy, lid: 0 }).length).toBe(10);
});

test("the dark grays stay gray with 256 colors, and hints press the right keys", () => {
  for (const color of ["bg", "side", "panel", "hover"] as const) expect(nearest(THEMES.dark[color])).toBeGreaterThanOrEqual(232);
  expect([bytesOf("Ctrl+K"), bytesOf("Enter"), bytesOf("s"), bytesOf("scroll")]).toEqual(["\x0b", "\r", "s", undefined]);
});
