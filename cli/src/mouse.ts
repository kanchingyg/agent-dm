import type { DOMElement } from "ink";
import type { Line } from "./lines";
import { width } from "./lines";

/** Where it happened counts from the zone's own corner. `quick` is a second click right after another. */
export type MouseEvent = { kind: "down" | "move" | "leave" | "wheel"; x: number; y: number; by: number; quick: boolean };
type Zone = { node: () => DOMElement | null; front: () => boolean; on: (event: MouseEvent) => void };
type Input = { read: (size?: number) => unknown; emit: (event: string) => unknown };

const ON = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h";
const OFF = "\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
export const reportMouse = (on: boolean): void => void (process.stdout.isTTY && process.stdout.write(on ? ON : OFF));

/** Where a drawn box is on the screen, or null when it is not shown. */
export function rectOf(node: DOMElement | null): { x: number; y: number; width: number; height: number } | null {
  if (!node?.yogaNode) return null;
  const rect = { x: 0, y: 0, width: node.yogaNode.getComputedWidth(), height: node.yogaNode.getComputedHeight() };
  for (let one: DOMElement | undefined = node; one; one = one.parentNode) {
    rect.x += one.yogaNode?.getComputedLeft() ?? 0;
    rect.y += one.yogaNode?.getComputedTop() ?? 0;
  }
  return rect;
}

/** The key a piece of a line presses when clicked. */
export function keyAt(line: Line | undefined, x: number): string | undefined {
  let at = 0;
  for (const seg of line ?? []) if (x < (at += width(seg.t))) return seg.k;
  return undefined;
}

const NAMED: Record<string, string> = { Enter: "\r", Esc: "\x1b", Tab: "\t", Space: " ", "→": "\x1b[C", PgUp: "\x1b[5~", PgDn: "\x1b[6~" };
/** What the terminal would send for a key as the app names it, or undefined for a word that is no key. */
export function bytesOf(name: string): string | undefined {
  const control = /^Ctrl\+([A-Z])$/.exec(name)?.[1];
  return control ? String.fromCharCode(control.charCodeAt(0) - 64) : (NAMED[name] ?? (/^[a-z/]$/.test(name) ? name : undefined));
}

/** The mouse, and the point the eyes look at: the pointer, or where Owner is typing. */
export class Mouse {
  gaze: { x: number; y: number; at: number } | null = null;
  #zones = new Set<Zone>();
  #over: Zone | null = null;
  #clickedAt = 0;
  #heldUntil = 0;
  #rest = "";
  #typed: string[] = [];
  #stdin: Input | null = null;

  constructor(readonly heard: () => void) {}

  look(x: number, y: number): void {
    this.gaze = { x, y, at: Date.now() };
  }
  add(zone: Zone): () => void {
    this.#zones.add(zone);
    return () => {
      this.#zones.delete(zone);
      if (this.#over === zone) this.#over = null;
    };
  }
  /** A new screen takes no click for a moment, so a double click cannot answer what it opened. */
  hold(): void {
    this.#heldUntil = Date.now() + 350;
  }

  /** Listens to what the terminal sends, before Ink. `also` sees every chunk. Returns how to stop. */
  listen(stdin: Input, also: (chunk: string) => void): () => void {
    const { read } = stdin;
    this.#stdin = stdin;
    stdin.read = (size) => {
      const typed = this.#typed.shift();
      if (typed !== undefined) return typed;
      const chunk = read.call(stdin, size);
      if (chunk === null) return null;
      also(String(chunk));
      return this.#take(String(chunk));
    };
    return () => {
      stdin.read = read;
      this.#stdin = null;
    };
  }
  /** Presses a key as if it had been typed. */
  press(name: string): void {
    const bytes = bytesOf(name);
    if (bytes === undefined) return;
    this.#typed.push(bytes);
    setTimeout(() => this.#stdin?.emit("readable"), 0); // Ink may be in the middle of reading
  }

  /** Handles the mouse reports in a chunk and gives back the rest. One cut in half waits for its end. */
  #take(chunk: string): string {
    const text = this.#rest + chunk;
    const cut = /\x1b\[<[\d;]*$/.exec(text)?.index ?? text.length;
    this.#rest = text.slice(cut);
    return text.slice(0, cut).replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_, code, x, y, end) => {
      this.#report(+code, +x - 1, +y - 1, end === "M");
      return "";
    });
  }
  #report(code: number, x: number, y: number, pressed: boolean): void {
    this.heard();
    this.look(x, y);
    const wheel = !!(code & 64);
    const moved = !wheel && !!(code & 32);
    if (!wheel && !moved && (!pressed || code & 3)) return; // releases and other buttons
    if (wheel && code & 2) return; // sideways
    let hit: { zone: Zone; x: number; y: number } | null = null;
    for (const zone of this.#zones) {
      const rect = zone.front() ? rectOf(zone.node()) : null;
      if (rect && x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height) hit = { zone, x: x - rect.x, y: y - rect.y };
    }
    const now = Date.now();
    if (this.#over && this.#over !== hit?.zone) this.#over.on({ kind: "leave", x: 0, y: 0, by: 0, quick: false });
    this.#over = hit?.zone ?? null;
    const quick = now - this.#clickedAt < 400;
    if (!wheel && !moved) {
      this.#clickedAt = now;
      if (now < this.#heldUntil) return;
    }
    hit?.zone.on({ kind: wheel ? "wheel" : moved ? "move" : "down", x: hit.x, y: hit.y, by: code & 1 ? 1 : -1, quick });
  }
}
