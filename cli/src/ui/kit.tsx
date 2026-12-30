import { Box, type BoxProps, type DOMElement, Text, useInput, usePaste, useWindowSize } from "ink";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { describe } from "../api";
import { clean } from "../clean";
import { edit, type Edit, newLine, type Press, press, rowOf, rows } from "../edit";
import { cut, fit, ground, letters, type Line, lineWidth, paintLine, width, wrap } from "../lines";
import type { Model } from "../model";
import { glow, sweep, towers } from "../motion";
import { keyAt, bytesOf, type MouseEvent, rectOf } from "../mouse";

const ModelContext = createContext<Model>(null!);
export const ModelProvider = ModelContext.Provider;
/** The model, drawing again whenever it changes. */
export function useModel(): Model {
  const model = useContext(ModelContext);
  useSyncExternalStore(model.subscribe, () => model.version);
  return model;
}

/** Whether this component's screen is the one that gets keys. */
export const ActiveContext = createContext(true);

/** Keys for the screen in front. What Ink does not know, like a focus report, arrives empty and is no key. */
export function useKeys(handler: (input: string, key: Press) => void, active = true): void {
  const front = useContext(ActiveContext);
  const model = useContext(ModelContext);
  useInput(
    (input, key) => {
      if (!input && !Object.values(key).some((on) => on === true)) return;
      model?.keyPressed();
      handler(input, key);
    },
    { isActive: front && active },
  );
}
/** Pasted text, cleaned of control codes. */
export function usePasted(handler: (text: string) => void, active = true): void {
  const front = useContext(ActiveContext);
  usePaste((text) => handler(clean(text)), { isActive: front && active });
}

/** How long decoration moves after a key or the mouse. Then it holds still, so an open window costs nothing. */
export const PLAYS = 5_000;
/** A count that goes up while someone is looking, for animations. */
export function useTick(ms: number, on = true, plays?: number): number {
  const front = useContext(ActiveContext);
  const model = useContext(ModelContext);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on || !front) return;
    const timer = setInterval(() => model.lively(plays) && setTick((now) => now + 1), ms);
    return () => clearInterval(timer);
  }, [ms, on, front]);
  return tick;
}

/** A box that hears the mouse while its screen is in front. `place` gives its spot on the window. */
export function Zone({ onMouse, place, children, ...box }: BoxProps & { onMouse?: (event: MouseEvent) => void; place?: { current: DOMElement | null }; children: ReactNode }) {
  const model = useContext(ModelContext);
  const own = useRef<DOMElement>(null);
  const node = place ?? own;
  const now = useRef({ onMouse, front: true });
  now.current = { onMouse, front: useContext(ActiveContext) };
  useEffect(() => model.mouse.add({ node: () => node.current, front: () => now.current.front && !!now.current.onMouse, on: (event) => now.current.onMouse?.(event) }), []);
  return <Box ref={node as never} flexDirection="column" {...box}>{children}</Box>;
}

/** Hints like "Enter open · s save", where clicking one presses its key. */
export function hints(text: string, theme: Model["theme"]): Line {
  return text.split(" · ").flatMap((part, i): Line => {
    const name = part.split(" ").find((word) => bytesOf(word) !== undefined && (word.length > 1 || word === part.split(" ")[0]));
    const sign = name === "Enter" ? { t: "✕ ", c: theme.link } : name === "Esc" ? { t: "○ ", c: theme.err } : { t: "" };
    return [{ t: i ? "   " : "" }, { ...sign, b: true, k: name }, { t: part, c: theme.muted, k: name }];
  });
}

/** Lines filling exactly `width` columns, and `height` rows when given. */
export function Lines({ lines, width: size, height, fg, bg }: { lines: Line[]; width: number; height?: number; fg?: string; bg?: string }) {
  const { theme } = useModel();
  const shown = height === undefined ? lines : Array.from({ length: height }, (_, i) => lines[i] ?? []);
  if (!shown.length || size < 1) return null;
  return <Text wrap="truncate">{shown.map((line) => paintLine(line, size, fg ?? theme.fg, bg ?? theme.bg)).join("\n")}</Text>;
}

/** What a text box draws: its rows with the caret, scrolled so the caret shows. `mask` hides a key as it is typed. */
export function boxLines(value: Edit, size: number, max: number, { focused, placeholder = "", mask = false, theme }: { focused: boolean; placeholder?: string; mask?: boolean; theme: Model["theme"] }): Line[] {
  const text = mask ? "•".repeat(value.text.length) : value.text;
  if (!text) return [focused ? [{ t: placeholder[0] ?? " ", inv: true }, { t: fit(placeholder.slice(1), size - 1), c: theme.muted }] : [{ t: fit(placeholder, size), c: theme.muted }]];
  const list = rows(text, Math.max(1, size - 1)); // one column is kept for the caret at the end
  const now = rowOf(list, value.at);
  const first = Math.max(0, Math.min(now - max + 1 > 0 ? now - max + 1 : 0, list.length - max));
  return list.slice(first, first + max).map(({ from, to }, i): Line => {
    if (!focused || first + i !== now) return [{ t: text.slice(from, to) }];
    const under = letters(text.slice(value.at, to))[0] ?? " ";
    return [{ t: text.slice(from, value.at) }, { t: under, inv: true }, { t: text.slice(value.at + (value.at < to ? under.length : 0), to) }];
  });
}

/** A screen over the chat: a title, its content and one line of keys. Esc closes it unless `onEscape` says otherwise. */
export function Screen({ title, keys = "", children, onEscape, again, still = false }: { title: string; keys?: string; /** The Ctrl letter that opened it, which also closes it. */ again?: string; /** No animation behind, for a screen full of text. */ still?: boolean; children: (size: { width: number; height: number }) => ReactNode; onEscape?: () => void }) {
  const model = useModel();
  const { theme } = model;
  const { columns, rows: high } = useWindowSize();
  useKeys((input, key) => {
    if (key.escape) (onEscape ?? (() => model.pop()))();
    else if (again && key.ctrl && input === again) model.pop();
  });
  const outer = Math.min(columns, 110);
  const wide = Math.max(10, outer - 4);
  const height = Math.max(3, high - 4 - (model.status.text ? 1 : 0));
  const border = { t: "│", c: theme.line };
  const top = `${"─".repeat(Math.max(0, outer - 5 - width(fit(title, outer - 6))))}╮`;
  const foot: Line = [{ t: "╰─ ", c: theme.line }, ...cut(hints([keys, "Esc back"].filter(Boolean).join(" · "), theme), outer - 5), { t: " " }];
  const under = `${"─".repeat(Math.max(0, outer - 1 - lineWidth(foot)))}╯`;
  const tick = useTick(110, !still, PLAYS);
  const opening = useOpening();
  const tall = Math.max(1, Math.ceil((height + 1) * opening));
  const side = Array.from({ length: tall }, (): Line => [border]);
  const sky = Math.min(9, height - 3);
  return (
    <Box width={columns} height={high} justifyContent="center" backgroundColor={ground(theme.bg)}>
      <Box flexDirection="column" width={outer}>
        <Lines lines={[[{ t: "╭─", c: theme.line }, { t: ` ${fit(title, outer - 6)} `, b: true, c: theme.accent }, ...(still ? [{ t: top, c: theme.line }] : sweep(top, width(title) + 4, outer, tick, theme))]]} width={outer} />
        <Box>
          <Lines lines={side} width={1} />
          <Box flexDirection="column" width={wide + 2} height={tall} paddingX={1} overflow="hidden" backgroundColor={ground(theme.bg)}>
            {still || sky < 3 || opening < 1 || !model.prefs.motion ? null : <Box position="absolute" top={height + 1 - sky} left={1}><Lines lines={towers(wide, sky, tick, theme)} width={wide} /></Box>}
            {children({ width: wide, height })}
          </Box>
          <Lines lines={side} width={1} />
        </Box>
        {model.status.text ? <Lines lines={[[border, { t: ` ${fit(model.status.text, wide)}`, c: model.status.bad ? theme.err : theme.ok }]]} width={outer} /> : null}
        <Zone onMouse={({ kind, x }) => kind === "down" && model.mouse.press(keyAt(foot, x) ?? "")}><Lines lines={[[...foot, { t: under, c: theme.line }]]} width={outer} /></Zone>
      </Box>
    </Box>
  );
}

/** From 0 to 1 as a screen opens. */
function useOpening(): number {
  const { motion } = useModel().prefs;
  const [step, setStep] = useState(motion ? 1 : 5);
  useEffect(() => {
    if (step >= 5) return;
    const timer = setTimeout(() => setStep(step + 1), 35);
    return () => clearTimeout(timer);
  }, [step]);
  return 1 - (1 - step / 5) ** 2;
}

/** Scrollable lines. `make` gets the width, so they wrap again on a resize. */
export function Scroll({ make, width: size, height, active = true, end = false }: { make: (width: number) => Line[]; width: number; height: number; active?: boolean; end?: boolean }) {
  const { theme } = useModel();
  const lines = make(size - 2);
  const last = Math.max(0, lines.length - height);
  const [top, setTop] = useState(end ? Number.MAX_SAFE_INTEGER : 0);
  const at = Math.min(top, last);
  const place = useRef(at); // several keys can arrive before the next drawing
  place.current = at;
  const move = (by: number) => setTop((place.current = Math.max(0, Math.min(last, place.current + by))));
  useKeys((input, key) => {
    const at = place.current;
    const by = key.upArrow || input === "k" ? -1 : key.downArrow || input === "j" ? 1 : key.pageUp || input === "b" ? -(height - 1) : key.pageDown || input === " " ? height - 1 : key.home || input === "g" ? -at : key.end || input === "G" ? last - at : 0;
    if (by) move(by);
  }, active);
  const thumb = last ? Math.max(1, Math.round((height * height) / lines.length)) : 0;
  const from = last ? Math.round((at / last) * (height - thumb)) : 0;
  return (
    <Zone flexDirection="row" onMouse={({ kind, by }) => kind === "wheel" && move(by * 3)}>
      <Lines lines={lines.slice(at, at + height)} width={size - 1} height={height} />
      <Lines lines={Array.from({ length: height }, (_, i): Line => (thumb ? [{ t: i >= from && i < from + thumb ? "┃" : "│", c: i >= from && i < from + thumb ? theme.mark : theme.line }] : []))} width={1} />
    </Zone>
  );
}

export type Item = {
  /** Stays the same across redraws. */
  id: string;
  title: string;
  /** Muted, after or under the title. */
  note?: string;
  /** A heading over this item. */
  group?: string;
  color?: string;
};
/** A list to choose from. Arrows move, Enter picks; `onKey` gets every other key with the item under the cursor. */
export function List({ items, width: size, height, onPick, onKey, empty = "Nothing here.", active = true, bg: ground, start = 0, table = false }: { /** Notes in a column of their own, bold titles and a solid cursor, to read over a see-through window. */ table?: boolean; bg?: string; /** Where the cursor begins. */ start?: number; items: Item[]; width: number; height: number; onPick?: (item: Item) => void; onKey?: (input: string, key: Press, item: Item | undefined) => void; empty?: string; active?: boolean }) {
  const model = useModel();
  const { theme } = model;
  const [at, setAt] = useState<string | null>(null);
  const found = items.findIndex((item) => item.id === at);
  // Where the cursor is: for when its item goes away, and for several keys arriving before the next drawing.
  const place = useRef(start);
  const now = found >= 0 ? found : Math.min(place.current, Math.max(0, items.length - 1));
  place.current = now;
  const node = useRef<DOMElement>(null);
  const [over, setOver] = useState<string | null>(null); // under the pointer in a list that does not have the keys
  // The first line shown. It follows the cursor, except after the mouse: a list must not move under the pointer.
  const looked = useRef(0); // the cursor's row, for the eyes
  const view = useRef({ top: 0, follow: true, look: false });
  useKeys((input, key) => {
    const now = place.current;
    view.current.follow = view.current.look = true;
    const page = Math.max(1, (height >> 1) - 1);
    const by = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -page : key.pageDown ? page : key.home ? -now : key.end ? items.length : 0;
    if (by) {
      place.current = Math.max(0, Math.min(items.length - 1, now + by));
      setAt(items[place.current]?.id ?? null);
    } else if (key.return) {
      const item = items[now];
      if (item) onPick?.(item);
    } else onKey?.(input, key, items[now]);
  }, active);
  useEffect(() => {
    const rect = view.current.look && active ? rectOf(node.current) : null;
    view.current.look = false;
    if (rect) model.mouse.look(rect.x + 8, rect.y + looked.current);
  }, [now, active]);
  if (!items.length) return <Lines lines={wrap([{ t: empty, c: theme.muted }], size)} width={size} bg={ground} />;
  const lines: Line[] = [];
  const owner: number[] = []; // which item each line belongs to
  let from = 0;
  let to = 0;
  const column = table ? Math.max(...items.map((item) => width(item.title))) : 0;
  items.forEach((item, i) => {
    if (i === now) from = lines.length;
    if (item.group && item.group !== items[i - 1]?.group) lines.push(...(lines.length ? [[]] : []), [{ t: table ? `  ${item.group}` : item.group, c: table ? theme.link : theme.muted, b: true }]);
    const start = lines.length;
    const mark = i === now && active;
    const bg = item.id === over && !mark ? theme.hover : undefined;
    const title = fit(item.title, size - 2);
    const inline = item.note && width(title) + width(item.note) + 5 <= size;
    if (table) {
      const gap = " ".repeat(Math.max(2, Math.min(column, size - 5 - width(item.note ?? "")) - width(title) + 3));
      const on = mark ? { bg: theme.glow[0], c: theme.fg } : { bg }; // still readable when the terminal thins the background
      const row: Line = [{ t: mark ? "▌ " : "  ", c: theme.mark, ...on }, { t: title, b: true, c: item.color, ...on }, { t: gap, ...on }, { t: item.note ?? "", c: theme.warn, ...on }];
      lines.push([...row, { t: " ".repeat(Math.max(0, size - lineWidth(row))), ...on }]);
      if (i === now) to = lines.length;
      owner[start] = i;
      return;
    }
    const row: Line = [{ t: mark ? "▌ " : "  ", c: theme.mark, bg }, { t: title, b: mark, c: item.color, bg }, ...(inline ? [{ t: `  ${item.note}`, c: theme.muted, bg }] : []), ...(bg ? [{ t: " ".repeat(Math.max(0, size - 2 - width(title) - (inline ? width(item.note!) + 2 : 0))), bg }] : [])];
    lines.push(mark ? glow(row, size, theme, ground ?? theme.bg) : row);
    if (item.note && !inline) lines.push(...wrap([{ t: size < 40 ? fit(item.note, size - 4) : item.note, c: theme.muted }], size - 4).slice(0, 2).map((line): Line => [{ t: mark ? "▌   " : "    ", c: theme.mark }, ...line]));
    if (i === now) to = lines.length;
    for (let line = start; line < lines.length; line++) owner[line] = i;
  });
  const last = Math.max(0, lines.length - height);
  let top = view.current.top;
  if (view.current.follow) top = Math.max(Math.min(top, from), to - height);
  top = view.current.top = Math.max(0, Math.min(top, last));
  looked.current = from - top;
  const onMouse = ({ kind, y, by }: MouseEvent) => {
    if (kind === "leave") return setOver(null);
    view.current.follow = false;
    if (kind === "wheel") {
      view.current.top = Math.max(0, Math.min(last, view.current.top + by * 3)); // several can arrive before the next drawing
      return model.changed();
    }
    const i = owner[top + y];
    const item = i === undefined ? undefined : items[i];
    if (!active) setOver(item?.id ?? null);
    if (!item) return;
    if (active && i !== place.current) {
      place.current = i!;
      setAt(item.id);
    }
    if (kind === "down") onPick?.(item);
  };
  return (
    <Zone onMouse={onMouse} place={node}>
      <Lines lines={lines.slice(top, top + height)} width={size} bg={ground} />
    </Zone>
  );
}

export type Field =
  | { id: string; label: string; type?: "text" | "secret"; value?: string; placeholder?: string; max?: number; hint?: string; /** Said under the field as it is typed, instead of the hint. */ check?: (text: string) => { ok: boolean; text: string } | null }
  | { id: string; label: string; type: "long"; value?: string; placeholder?: string; max?: number; hint?: string; rows?: number }
  | { id: string; label: string; type: "toggle"; value?: string; hint?: string } // "1" or ""
  | { id: string; label: string; type: "choice"; value?: string; options: { value: string; label: string }[]; hint?: string };

/** Fields and one button. Tab moves, Ctrl+S sends from anywhere. The answer to a failed `onSubmit` shows under the button. */
export function Form({ fields, submit, onSubmit, width: size, active = true, enterSends = false }: { /** Enter in a text field sends, for a form with one. */ enterSends?: boolean; fields: Field[]; submit: string; onSubmit: (values: Record<string, string>) => Promise<void> | void; width: number; active?: boolean }) {
  const { theme } = useModel();
  const [drawn, setValues] = useState<Record<string, Edit>>(() => Object.fromEntries(fields.map((field) => [field.id, edit(field.value ?? (field.type === "choice" ? field.options[0]!.value : ""))])));
  const [shown, setAt] = useState(0);
  // Keys change these at once, because several can arrive before the next drawing.
  const values = useRef(drawn).current;
  const place = useRef(shown);
  const [state, setState] = useState<{ busy: boolean; error: string }>({ busy: false, error: "" });
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const change = (id: string, next: Edit, max = 20_000) => {
    values[id] = next.text.length > max ? edit(next.text.slice(0, max)) : next;
    setValues({ ...values });
  };
  const busy = useRef(false);
  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ busy: true, error: "" });
    let error = "";
    try {
      await onSubmit(Object.fromEntries(Object.entries(values).map(([id, value]) => [id, value.text])));
    } catch (problem) {
      error = describe(problem);
    }
    busy.current = false;
    if (alive.current) setState({ busy: false, error });
  };
  const move = (by: number) => setAt((place.current = (place.current + by + fields.length + 1) % (fields.length + 1)));
  useKeys((input, key) => {
    const field = fields[place.current];
    if (key.ctrl && input === "s") return void send();
    if (key.tab) return move(key.shift ? -1 : 1);
    if (!field) {
      if (key.return) void send();
      else if (key.upArrow) move(-1);
      else if (key.downArrow) move(1);
      return;
    }
    const value = values[field.id]!;
    if (field.type === "toggle") {
      if (key.return || input === " ") return change(field.id, edit(value.text ? "" : "1"));
    } else if (field.type === "choice") {
      const now = field.options.findIndex((option) => option.value === value.text);
      const by = key.leftArrow ? -1 : key.rightArrow || input === " " ? 1 : 0;
      if (by) return change(field.id, edit(field.options[(now + by + field.options.length) % field.options.length]!.value));
      if (key.return) return move(1);
    } else {
      if (field.type === "long" && (key.return || (key.ctrl && input === "j") || input === "\n")) return change(field.id, newLine(value), field.max);
      if (key.return) return enterSends ? void send() : move(1);
      if (field.type === "long" || !(key.upArrow || key.downArrow)) {
        const next = press(value, input.replace(/\n/g, field.type === "long" ? "\n" : " "), key, size - 5);
        if (next && !(key.upArrow && value.at === 0) && !(key.downArrow && value.at === value.text.length)) return change(field.id, next, field.max);
      }
    }
    if (key.upArrow) move(-1);
    if (key.downArrow) move(1);
  }, active);
  usePasted((text) => {
    const field = fields[place.current];
    if (!field || field.type === "toggle" || field.type === "choice") return;
    const { text: old, at: caret } = values[field.id]!;
    const more = field.type === "long" ? text : text.trim().replace(/\s*\n\s*/g, " ");
    change(field.id, { text: old.slice(0, caret) + more + old.slice(caret), at: caret + more.length }, field.max);
  }, active);
  const lines: Line[] = [];
  const owner: number[] = []; // which field each line belongs to
  fields.forEach((one, i) => {
    const start = lines.length;
    const value = values[one.id]!;
    const focused = i === shown && active;
    const bar = { t: focused ? "▌ " : "  ", c: theme.mark };
    if (one.type === "toggle") lines.push([bar, { t: `${value.text ? "[x]" : "[ ]"} ${one.label}`, b: focused }]);
    else {
      lines.push([bar, { t: one.label, c: theme.muted }]);
      if (one.type === "choice") lines.push(...wrap(one.options.flatMap((option) => [{ t: `${option.value === value.text ? "●" : "○"} ${option.label}`.replace(/ /g, "\u00a0"), b: option.value === value.text, c: option.value === value.text ? theme.accent : theme.muted, k: option.value }, { t: "   " }]), size - 2).map((line): Line => [bar, ...line.map((seg) => ({ ...seg, t: seg.t.replace(/\u00a0/g, " ") }))]));
      else {
        const shown = boxLines(value, size - 4, one.type === "long" ? (one.rows ?? 5) : 1, { focused, placeholder: one.placeholder, mask: one.type === "secret", theme });
        for (const line of shown) {
          const used = line.reduce((sum, seg) => sum + width(seg.t), 0);
          lines.push([bar, { t: " ", bg: theme.panel }, ...line.map((seg) => ({ ...seg, bg: theme.panel })), { t: " ".repeat(Math.max(0, size - 3 - used)), bg: theme.panel }]);
        }
      }
    }
    const said = "check" in one ? one.check?.(value.text) : null;
    if (said) lines.push(...wrap([{ t: `${said.ok ? "✓" : "✕"} ${said.text}`, c: said.ok ? theme.ok : theme.err }], size - 4).map((line): Line => [{ t: "  " }, ...line]));
    else if (one.hint) lines.push(...wrap([{ t: one.hint, c: theme.muted }], size - 4).map((line): Line => [{ t: "  " }, ...line]));
    for (let line = start; line < lines.length; line++) owner[line] = i;
    lines.push([]);
  });
  const onButton = shown === fields.length && active;
  owner[lines.length] = fields.length;
  lines.push([{ t: onButton ? "▌ " : "  ", c: theme.mark }, { t: ` ${state.busy ? "Working…" : submit} `, b: true, ...(onButton ? { bg: theme.accent, c: theme.onAccent } : { bg: theme.hover }) }]);
  if (state.error) lines.push(...wrap([{ t: state.error, c: theme.err }], size - 2).map((line): Line => [{ t: "  " }, ...line]));
  const onMouse = ({ kind, x, y }: MouseEvent) => {
    const i = owner[y];
    if (kind !== "down" || i === undefined) return;
    setAt((place.current = i));
    const field = fields[i];
    if (!field) return void send();
    if (field.type === "toggle") change(field.id, edit(values[field.id]!.text ? "" : "1"));
    const option = field.type === "choice" ? keyAt(lines[y], x) : undefined;
    if (option !== undefined) change(field.id, edit(option));
  };
  return <Zone onMouse={onMouse}><Lines lines={lines} width={size} /></Zone>;
}

/** Asks before something that cannot be taken back. No is what Enter does first. */
export function confirm(model: Model, question: string, yes: string, run: () => Promise<unknown> | void): void {
  model.push(<Confirm question={question} yes={yes} run={run} />);
}
function Confirm({ question, yes, run }: { question: string; yes: string; run: () => Promise<unknown> | void }) {
  const model = useModel();
  return (
    <Screen title="Are you sure?" keys="↑↓ Enter">
      {({ width: size, height }) => {
        const lines = wrap([{ t: question }], size);
        return (
          <>
            <Lines lines={[...lines, []]} width={size} />
            <List width={size} height={height - lines.length - 1} items={[{ id: "no", title: "No, go back" }, { id: "yes", title: yes, color: model.theme.err }]}
              onPick={(item) => {
                model.pop();
                if (item.id === "yes") void Promise.resolve(run()).catch((error) => model.say(describe(error), true));
              }} />
          </>
        );
      }}
    </Screen>
  );
}

/** Loads once and draws again; `reload` keeps what is shown until the new answer is there. */
export function useLoad<T>(load: () => Promise<T>): { data: T | null; error: string; reload: () => Promise<void> } {
  const [state, setState] = useState<{ data: T | null; error: string }>({ data: null, error: "" });
  const alive = useRef(true);
  const latest = useRef(load);
  latest.current = load;
  const reload = async () => {
    try {
      const data = await latest.current();
      if (alive.current) setState({ data, error: "" });
    } catch (error) {
      if (alive.current) setState((old) => ({ ...old, error: describe(error) }));
    }
  };
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => void (alive.current = false);
  }, []);
  return { ...state, reload };
}
/** What to show while `useLoad` has nothing: loading, or why it failed. */
export function Waiting({ error, width: size }: { error: string; width: number }) {
  const { theme } = useModel();
  return <Lines lines={wrap([{ t: error || "Loading…", c: error ? theme.err : theme.muted }], size)} width={size} />;
}
