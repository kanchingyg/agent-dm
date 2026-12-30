import { type Line, type Seg, width } from "./lines";
import type { Theme } from "./theme";

/** The moving parts, as plain functions of time, so they can be tested without a screen. */

const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
/** A color between two others. `part` goes from 0 to 1. */
export function mix(from: string, to: string, part: number): string {
  const end = channels(to);
  const k = Math.max(0, Math.min(1, part));
  return `#${channels(from).map((value, i) => Math.round(value + (end[i]! - value) * k).toString(16).padStart(2, "0")).join("")}`;
}

/** Glowing towers with sparks over them, as a PS2 shows while it starts. */
export function towers(size: number, height: number, tick: number, theme: Theme): Line[] {
  const steps = " ▁▂▃▄▅▆▇█";
  const t = tick * 0.07;
  const high = Array.from({ length: size }, (_, x) => {
    const tower = Math.floor(x / 4); // three wide, one apart
    return x % 4 === 3 ? 0 : (0.42 + 0.3 * Math.sin(tower * 0.9 + t) + 0.22 * Math.sin(tower * 2.3 - t * 1.7)) * height * 0.8;
  });
  return Array.from({ length: height }, (_, row): Line => {
    const floor = height - 1 - row;
    const text = high.map((top, x) => {
      const fill = Math.max(0, Math.min(8, Math.round((top - floor) * 8)));
      if (fill) return steps[fill];
      const seed = (x * 7919) % 101;
      return seed < 5 && (Math.floor(t * 4 + seed * 3) + row) % height === 0 ? (seed % 2 ? "·" : "✦") : " ";
    }).join("");
    return [{ t: text, c: theme.sky[Math.min(theme.sky.length - 1, Math.floor((floor / height) * theme.sky.length))] }];
  });
}

/** A line of border with a light running along it. */
export function sweep(text: string, from: number, total: number, tick: number, theme: Theme): Line {
  const light = (tick * 2) % (total + 30);
  const out: Line = [];
  for (let at = 0; at < text.length; at += 3) out.push({ t: text.slice(at, at + 3), c: mix(theme.link, theme.line, Math.abs(from + at - light) / 14) });
  return out;
}

/** The glow behind the item under the cursor: bright at the left, gone at the right. */
export function glow(line: Line, size: number, theme: Theme, ground: string): Line {
  const out: Line = [];
  let at = 0;
  const add = (seg: Seg) => {
    for (let i = 0; i < seg.t.length; ) {
      const piece = /^[\x20-\x7e]*$/.test(seg.t) ? seg.t.slice(i, i + 4 - (at % 4)) : seg.t; // wide letters stay whole
      out.push({ ...seg, t: piece, bg: theme.glow[Math.floor((at / size) * 3)] ?? ground });
      at += width(piece);
      i += piece.length;
    }
  };
  for (const seg of line) add(seg);
  if (at < size) add({ t: " ".repeat(size - at) });
  return out;
}

export type Look = { dx: number; dy: number; lid: number };
/** From an eye's middle to what it looks at, in pixels: a cell is one wide and two high. */
export function aim(eye: { x: number; y: number }, target: { x: number; y: number } | null, reach: number): { dx: number; dy: number } {
  if (!target) return { dx: 0, dy: 0 };
  const dx = target.x - eye.x;
  const dy = (target.y - eye.y) * 2;
  const far = Math.hypot(dx, dy);
  const k = far ? (Math.min(1, far / 16) * reach) / far : 0;
  return { dx: Math.round(dx * k), dy: Math.round(dy * k) };
}

export const EYE = 12;
/** One round eye, 12 columns by 6 rows, two pixels to a cell. `lid` closes it from 0 to 1. */
export function eye({ dx, dy, lid }: Look, theme: Theme): Line[] {
  const middle = (EYE - 1) / 2;
  const pixel = (x: number, y: number): string | undefined => {
    if (Math.hypot(x - middle, y - middle) > 5.9) return undefined;
    if (lid >= 1) return y === 6 ? theme.mark : theme.hover;
    if (y < lid * EYE) return theme.hover;
    const [px, py] = [x - middle - dx, y - middle - dy];
    if (px === -0.5 && py === -0.5) return "#ffffff";
    const far = Math.hypot(px, py);
    return far < 1.7 ? "#0b1020" : far < 3 ? theme.link : "#f5f0e8";
  };
  return Array.from({ length: EYE / 2 }, (_, row) =>
    Array.from({ length: EYE }, (_, x): Seg => {
      const top = pixel(x, row * 2);
      const under = pixel(x, row * 2 + 1);
      if (!top && !under) return { t: " " };
      if (!top) return { t: "▄", c: under };
      return { t: "▀", c: top, bg: under };
    }));
}

/** Both eyes in one row of ten columns, for the bar at the bottom. */
export function smallEyes({ dx, dy, lid }: Look): string {
  if (lid >= 0.5) return "(---)(---)";
  const pupil = dy < 0 ? "˙" : dy > 0 ? "." : "•";
  const one = `(${" ".repeat(1 + dx)}${pupil}${" ".repeat(1 - dx)})`;
  return one + one;
}

/** A bar like the ones on a Pi-hole. */
export const gauge = (part: number, size: number): [string, string] => {
  const full = Math.round(Math.max(0, Math.min(1, part)) * size);
  return ["■".repeat(full), "□".repeat(size - full)];
};
