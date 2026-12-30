import chalk from "chalk";
import stringWidth from "string-width";

/** A piece of one line, and a line of a screen. Everything drawn is made of these, so scrolling and wrapping are plain arithmetic. */
export type Seg = { t: string; c?: string; bg?: string; b?: boolean; i?: boolean; u?: boolean; inv?: boolean };
export type Line = Seg[];

export const width = (text: string): number => (/^[\t\x20-\x7e]*$/.test(text) ? text.length : stringWidth(text.replace(/\t/g, " ")));
export const lineWidth = (line: Line): number => line.reduce((sum, seg) => sum + width(seg.t), 0);
const graphemes = new Intl.Segmenter();
export const letters = (text: string): string[] => (/^[\x20-\x7e\n]*$/.test(text) ? [...text] : Array.from(graphemes.segment(text), (s) => s.segment));

/** Cut to `max` columns, with an ellipsis when something is lost. */
export function fit(text: string, max: number): string {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const letter of letters(text)) {
    const size = width(letter);
    if (used + size > max - 1) break;
    out += letter;
    used += size;
  }
  return `${out}…`;
}

export const pad = (text: string, size: number): string => text + " ".repeat(Math.max(0, size - width(text)));

/** Break at spaces, or inside a word longer than a line. A "\n" always breaks. `hang` goes before every line but the first. */
export function wrap(line: Line, max: number, hang: Line = []): Line[] {
  const room = Math.max(1, max);
  const out: Line[] = [[]];
  const start = lineWidth(hang) < room ? hang : [];
  const base = lineWidth(start);
  let used = 0;
  let gap: Seg | null = null; // spaces wait, so none ends a line
  const next = () => {
    out.push([...start]);
    used = base;
    gap = null;
  };
  const put = (seg: Seg) => {
    const last = out.at(-1)!;
    const before = last.at(-1);
    if (before && before.c === seg.c && before.bg === seg.bg && before.b === seg.b && before.i === seg.i && before.u === seg.u && before.inv === seg.inv) last[last.length - 1] = { ...before, t: before.t + seg.t };
    else last.push(seg);
    used += width(seg.t);
  };
  for (const seg of line) {
    for (const part of seg.t.replace(/\t/g, "  ").split(/(\n| +)/)) {
      if (!part) continue;
      if (part === "\n") {
        next();
        continue;
      }
      if (part[0] === " ") {
        if (used === 0 || used + part.length <= room) gap = { ...seg, t: ((gap as Seg | null)?.t ?? "") + part };
        else next();
        continue;
      }
      const wanted = width(part);
      const space: Seg | null = gap;
      if (used > (out.length > 1 ? base : 0) && used + (space ? width(space.t) : 0) + wanted > room) next();
      else if (space && used + width(space.t) < room) put(space);
      gap = null;
      if (used + wanted <= room) put({ ...seg, t: part });
      else {
        for (const letter of letters(part)) {
          if (used + width(letter) > room) next();
          put({ ...seg, t: letter });
        }
      }
    }
  }
  return out;
}

/** Cut a line to `max` columns, keeping its styles. */
export function cut(line: Line, max: number): Line {
  if (lineWidth(line) <= max) return line;
  const out: Line = [];
  let left = max;
  for (const seg of line) {
    const size = width(seg.t);
    if (size < left) {
      out.push(seg);
      left -= size;
      continue;
    }
    out.push({ ...seg, t: fit(`${seg.t}  `, left) });
    break;
  }
  return out;
}

export function paint({ t, c, bg, b, i, u, inv }: Seg): string {
  let out = t.replace(/\t/g, " "); // a tab moves the cursor by an unknown amount
  if (c) out = chalk.hex(c)(out);
  if (bg) out = chalk.bgHex(bg)(out);
  if (b) out = chalk.bold(out);
  if (i) out = chalk.italic(out);
  if (u) out = chalk.underline(out);
  if (inv) out = chalk.inverse(out);
  return out;
}

/** Exactly `size` columns, so what was drawn before is always covered. */
export function paintLine(line: Line, size: number, fg?: string, bg?: string): string {
  const shown = cut(line, size);
  const rest = size - lineWidth(shown);
  return [...shown, ...(rest > 0 ? [{ t: " ".repeat(rest) }] : [])].map((seg) => paint({ ...seg, c: seg.c ?? fg, bg: seg.bg ?? bg })).join("");
}

export const plainText = (lines: Line[]): string => lines.map((line) => line.map((seg) => seg.t).join("").trimEnd()).join("\n");
