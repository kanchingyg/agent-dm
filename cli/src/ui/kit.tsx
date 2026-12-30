import { Box, Text, useInput, usePaste, useWindowSize } from "ink";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { describe } from "../api";
import { clean } from "../clean";
import { edit, type Edit, newLine, type Press, press, rowOf, rows } from "../edit";
import { fit, letters, type Line, paintLine, width, wrap } from "../lines";
import type { Model } from "../model";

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
export function Screen({ title, keys = "", children, onEscape }: { title: string; keys?: string; children: (size: { width: number; height: number }) => ReactNode; onEscape?: () => void }) {
  const model = useModel();
  const { theme } = model;
  const { columns, rows: high } = useWindowSize();
  useKeys((_, key) => {
    if (key.escape) (onEscape ?? (() => model.pop()))();
  });
  const outer = Math.min(columns, 110);
  const wide = Math.max(10, outer - 4);
  const height = Math.max(3, high - 4 - (model.status.text ? 1 : 0));
  const border = { t: "│", c: theme.line };
  const edge = (left: string, text: string, right: string): Line => {
    const label = text ? ` ${fit(text, outer - 6)} ` : "";
    return [{ t: `${left}─`, c: theme.line }, { t: label, b: true, c: left === "╭" ? theme.accent : theme.muted }, { t: `${"─".repeat(Math.max(0, outer - 3 - width(label)))}${right}`, c: theme.line }];
  };
  const side = Array.from({ length: height + 1 }, (): Line => [border]);
  return (
    <Box width={columns} height={high} justifyContent="center" backgroundColor={theme.bg}>
      <Box flexDirection="column" width={outer}>
        <Lines lines={[edge("╭", title, "╮")]} width={outer} />
        <Box>
          <Lines lines={side} width={1} />
          <Box flexDirection="column" width={wide + 2} height={height + 1} paddingX={1} overflow="hidden" backgroundColor={theme.bg}>
            {children({ width: wide, height })}
          </Box>
          <Lines lines={side} width={1} />
        </Box>
        {model.status.text ? <Lines lines={[[border, { t: ` ${fit(model.status.text, wide)}`, c: model.status.bad ? theme.err : theme.ok }]]} width={outer} /> : null}
        <Lines lines={[edge("╰", [keys, "Esc back"].filter(Boolean).join(" · "), "╯")]} width={outer} />
      </Box>
    </Box>
  );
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
  useKeys((input, key) => {
    const at = place.current;
    const by = key.upArrow || input === "k" ? -1 : key.downArrow || input === "j" ? 1 : key.pageUp || input === "b" ? -(height - 1) : key.pageDown || input === " " ? height - 1 : key.home || input === "g" ? -at : key.end || input === "G" ? last - at : 0;
    if (by) setTop((place.current = Math.max(0, Math.min(last, at + by))));
  }, active);
  const thumb = last ? Math.max(1, Math.round((height * height) / lines.length)) : 0;
  const from = last ? Math.round((at / last) * (height - thumb)) : 0;
  return (
    <Box>
      <Lines lines={lines.slice(at, at + height)} width={size - 1} height={height} />
      <Lines lines={Array.from({ length: height }, (_, i): Line => (thumb ? [{ t: i >= from && i < from + thumb ? "┃" : "│", c: i >= from && i < from + thumb ? theme.mark : theme.line }] : []))} width={1} />
    </Box>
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
export function List({ items, width: size, height, onPick, onKey, empty = "Nothing here.", active = true, bg: ground }: { bg?: string; items: Item[]; width: number; height: number; onPick?: (item: Item) => void; onKey?: (input: string, key: Press, item: Item | undefined) => void; empty?: string; active?: boolean }) {
  const { theme } = useModel();
  const [at, setAt] = useState<string | null>(null);
  const found = items.findIndex((item) => item.id === at);
  // Where the cursor is: for when its item goes away, and for several keys arriving before the next drawing.
  const place = useRef(0);
  const now = found >= 0 ? found : Math.min(place.current, Math.max(0, items.length - 1));
  place.current = now;
  useKeys((input, key) => {
    const now = place.current;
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
  if (!items.length) return <Lines lines={wrap([{ t: empty, c: theme.muted }], size)} width={size} bg={ground} />;
  const lines: Line[] = [];
  let from = 0;
  let to = 0;
  items.forEach((item, i) => {
    if (item.group && item.group !== items[i - 1]?.group) lines.push(...(lines.length ? [[]] : []), [{ t: item.group, c: theme.muted, b: true }]);
    if (i === now) from = lines.length;
    const mark = i === now && active;
    const bg = mark ? theme.hover : undefined;
    const title = fit(item.title, size - 2);
    const inline = item.note && width(title) + width(item.note) + 5 <= size;
    lines.push([{ t: mark ? "▌ " : "  ", c: theme.mark, bg }, { t: title, b: mark, c: item.color, bg }, ...(inline ? [{ t: `  ${item.note}`, c: theme.muted, bg }] : []), ...(mark ? [{ t: " ".repeat(Math.max(0, size - 2 - width(title) - (inline ? width(item.note!) + 2 : 0))), bg }] : [])]);
    if (item.note && !inline) lines.push(...wrap([{ t: size < 40 ? fit(item.note, size - 4) : item.note, c: theme.muted }], size - 4).slice(0, 2).map((line): Line => [{ t: mark ? "▌   " : "    ", c: theme.mark }, ...line]));
    if (i === now) to = lines.length;
  });
  const top = Math.max(0, Math.min(from - Math.max(1, (height - (to - from)) >> 1), lines.length - height));
  return <Lines lines={lines.slice(top, top + height)} width={size} height={height} bg={ground} />;
}

export type Field =
  | { id: string; label: string; type?: "text" | "secret"; value?: string; placeholder?: string; max?: number; hint?: string }
  | { id: string; label: string; type: "long"; value?: string; placeholder?: string; max?: number; hint?: string; rows?: number }
  | { id: string; label: string; type: "toggle"; value?: string; hint?: string } // "1" or ""
  | { id: string; label: string; type: "choice"; value?: string; options: { value: string; label: string }[]; hint?: string };

/** Fields and one button. Tab moves, Ctrl+S sends from anywhere. The answer to a failed `onSubmit` shows under the button. */
export function Form({ fields, submit, onSubmit, width: size, active = true }: { fields: Field[]; submit: string; onSubmit: (values: Record<string, string>) => Promise<void> | void; width: number; active?: boolean }) {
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
      if (key.return) return move(1);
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
  fields.forEach((one, i) => {
    const value = values[one.id]!;
    const focused = i === shown && active;
    const bar = { t: focused ? "▌ " : "  ", c: theme.mark };
    if (one.type === "toggle") lines.push([bar, { t: `${value.text ? "[x]" : "[ ]"} ${one.label}`, b: focused }]);
    else {
      lines.push([bar, { t: one.label, c: theme.muted }]);
      if (one.type === "choice") lines.push(...wrap(one.options.flatMap((option) => [{ t: `${option.value === value.text ? "●" : "○"} ${option.label}`.replace(/ /g, "\u00a0"), b: option.value === value.text, c: option.value === value.text ? theme.accent : theme.muted }, { t: "   " }]), size - 2).map((line): Line => [bar, ...line.map((seg) => ({ ...seg, t: seg.t.replace(/\u00a0/g, " ") }))]));
      else {
        const shown = boxLines(value, size - 4, one.type === "long" ? (one.rows ?? 5) : 1, { focused, placeholder: one.placeholder, mask: one.type === "secret", theme });
        for (const line of shown) {
          const used = line.reduce((sum, seg) => sum + width(seg.t), 0);
          lines.push([bar, { t: " ", bg: theme.panel }, ...line.map((seg) => ({ ...seg, bg: theme.panel })), { t: " ".repeat(Math.max(0, size - 3 - used)), bg: theme.panel }]);
        }
      }
    }
    if (one.hint) lines.push(...wrap([{ t: one.hint, c: theme.muted }], size - 4).map((line): Line => [{ t: "  " }, ...line]));
    lines.push([]);
  });
  const onButton = shown === fields.length && active;
  lines.push([{ t: onButton ? "▌ " : "  ", c: theme.mark }, { t: ` ${state.busy ? "Working…" : submit} `, b: true, ...(onButton ? { bg: theme.accent, c: theme.onAccent } : { bg: theme.hover }) }]);
  if (state.error) lines.push(...wrap([{ t: state.error, c: theme.err }], size - 2).map((line): Line => [{ t: "  " }, ...line]));
  return <Lines lines={lines} width={size} />;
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
