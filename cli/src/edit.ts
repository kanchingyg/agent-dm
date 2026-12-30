import { letters, width } from "./lines";

/** A text box: its text and the caret, as an index into the text. Pure, so every rule here is tested without a screen. */
export type Edit = { text: string; at: number };
/** The parts of Ink's key that a text box cares about. */
export type Press = Partial<Record<"upArrow" | "downArrow" | "leftArrow" | "rightArrow" | "home" | "end" | "return" | "backspace" | "delete" | "ctrl" | "meta" | "shift" | "tab" | "escape" | "super" | "pageUp" | "pageDown", boolean>>;

export const insert = ({ text, at }: Edit, more: string): Edit => ({ text: text.slice(0, at) + more + text.slice(at), at: at + more.length });
export const edit = (text: string): Edit => ({ text, at: text.length });

const before = ({ text, at }: Edit) => at - (letters(text.slice(0, at)).at(-1)?.length ?? 0);
const after = ({ text, at }: Edit) => at + (letters(text.slice(at, at + 40))[0]?.length ?? 0);
const wordBefore = ({ text, at }: Edit) => at - (/\S*\s*$/.exec(text.slice(0, at))?.[0].length ?? 0);
const wordAfter = ({ text, at }: Edit) => at + (/^\s*\S*/.exec(text.slice(at))?.[0].length ?? 0);
const lineStart = ({ text, at }: Edit) => (at ? text.lastIndexOf("\n", at - 1) + 1 : 0);
const lineEnd = ({ text, at }: Edit) => (text.indexOf("\n", at) + 1 || text.length + 1) - 1;
const erase = ({ text }: Edit, from: number, to: number): Edit => ({ text: text.slice(0, from) + text.slice(to), at: from });

/** A new line in a list starts with the next number or the same bullet; on an empty item it ends the list. */
export function newLine(value: Edit): Edit {
  const lines = value.text.slice(0, value.at).split("\n");
  const line = lines.pop()!;
  const found = /^([ \t]*)((\d{1,3})([.)])(?=\s|$)|[-*•](?=\s))\s*(.*)$/.exec(line);
  if (!found) return insert(value, "\n");
  const [, indent, mark, number, dot, rest] = found;
  const inList = /^[ \t]*(\d{1,3}[.)]|[-*•])\s/.test(lines.at(-1) ?? "");
  if (!rest && (inList || !number)) return erase(value, value.at - line.length, value.at);
  return insert(value, `\n${indent}${number ? Number(number) + 1 + dot! : mark} `);
}

/** The rows a text takes at a width, as [start, end) ranges, so the caret moves by what is seen. */
export function rows(text: string, max: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from = 0;
  for (const line of text.split("\n")) {
    let start = from;
    let used = 0;
    let space = -1;
    let at = from;
    for (const letter of letters(line)) {
      const size = width(letter);
      if (used + size > max) {
        const cutAt = space > start ? space : at;
        out.push({ from: start, to: cutAt });
        start = cutAt;
        used = width(text.slice(start, at));
        space = -1;
      }
      used += size;
      at += letter.length;
      if (letter === " ") space = at;
    }
    out.push({ from: start, to: from + line.length });
    from += line.length + 1;
  }
  return out;
}

/** Which row the caret is on. At a soft break it belongs to the row that follows. */
export const rowOf = (list: { from: number; to: number }[], at: number): number => list.findLastIndex((row) => row.from <= at);

function moveRow(value: Edit, by: number, max: number): Edit {
  const list = rows(value.text, max);
  const now = rowOf(list, value.at);
  const target = list[now + by];
  if (!target) return { ...value, at: by < 0 ? 0 : value.text.length };
  const column = width(value.text.slice(list[now]!.from, value.at));
  let at = target.from;
  let used = 0;
  for (const letter of letters(value.text.slice(target.from, target.to))) {
    used += width(letter);
    if (used > column) break;
    at += letter.length;
  }
  // The end of a soft-wrapped row is the start of the next one.
  if (at === target.to && list[now + by + 1]?.from === at && at > target.from) at = before({ text: value.text, at });
  return { text: value.text, at };
}

/** What Option types on a Mac's Spanish and Latin American keyboards. With "Use Option as Meta key" on, Terminal sends Esc and the bare key instead. */
export const OPTION: Record<string, string> = { "1": "|", "2": "@", q: "@", "3": "#", "º": "\\", "'": "\\", "ñ": "~", "`": "[", "+": "]", "´": "{", "ç": "}" };

/** The box after a key, or null when the key is not for a text box. Enter is the caller's. */
export function press(value: Edit, input: string, key: Press, max = 80): Edit | null {
  const { text } = value;
  if (key.return || key.escape || key.tab || key.pageUp || key.pageDown || key.super) return null;
  if (key.leftArrow) return { text, at: key.meta || key.ctrl ? wordBefore(value) : before(value) };
  if (key.rightArrow) return { text, at: key.meta || key.ctrl ? wordAfter(value) : after(value) };
  if (key.upArrow) return moveRow(value, -1, max);
  if (key.downArrow) return moveRow(value, 1, max);
  if (key.home) return { text, at: lineStart(value) };
  if (key.end) return { text, at: lineEnd(value) };
  // A Mac's Backspace key arrives as either name; Fn+Delete is told apart by the terminal's own sequence.
  if (key.backspace) return erase(value, key.meta ? wordBefore(value) : before(value), value.at);
  if (key.delete) return erase(value, value.at, after(value));
  if (key.ctrl) {
    if (input === "a") return { text, at: lineStart(value) };
    if (input === "e") return { text, at: lineEnd(value) };
    if (input === "u") return erase(value, lineStart(value), value.at);
    if (input === "w") return erase(value, wordBefore(value), value.at);
    return null;
  }
  if (key.meta) {
    if (input === "b") return { text, at: wordBefore(value) };
    if (input === "f") return { text, at: wordAfter(value) };
    return Object.hasOwn(OPTION, input) ? insert(value, OPTION[input]!) : null;
  }
  return input && !/[\x00-\x08\x0b-\x1f\x7f]/.test(input) ? insert(value, input) : null;
}

/** The @ being typed, up to the caret. */
export function typedMention({ text, at }: Edit): { query: string; from: number } | null {
  const found = /(?:^|[\s(])@([^\n@]{0,40})$/u.exec(text.slice(0, at));
  return found && { query: found[1]!.toLowerCase(), from: at - found[1]!.length - 1 };
}

/** The # being typed, up to the caret. "# " starts a heading instead. */
export function typedChat({ text, at }: Edit): { query: string; from: number } | null {
  const found = /(?:^|[\s(])#((?!\s)[^\n#]{0,60})$/u.exec(text.slice(0, at));
  return found && { query: found[1]!.toLowerCase(), from: at - found[1]!.length - 1 };
}
