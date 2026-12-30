import { type ReactNode, useState } from "react";
import { Notice } from "../api";
import { type Line, wrap } from "../lines";
import { copy } from "../mac/system";
import type { Model } from "../model";
import type { Row } from "../setup";
import { type Field, Form, type Item, Lines, List, Screen, useKeys, useModel, Zone } from "../ui/kit";

/** Closes this screen wherever it is, since another one may be over it by the time an answer arrives. */
export function close(model: Model, screen: ReactNode): void {
  model.screens = model.screens.filter((one) => one !== screen);
  model.changed();
}

/** Rows to copy, one by one. What they hold is only on this screen. */
export function showRows(model: Model, title: string, rows: Row[]): void {
  model.push(<Rows title={title} rows={rows} />);
}
function Rows({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <Screen title={title} keys="↑↓ · Enter copy · PgUp · PgDn" still>
      {({ width, height }) => <RowList rows={rows} width={width} height={height} />}
    </Screen>
  );
}
function RowList({ rows, width, height }: { rows: Row[]; width: number; height: number }) {
  const model = useModel();
  const { theme } = model;
  const [now, setNow] = useState(0);
  const [top, setTop] = useState(0);
  const lines: Line[] = [];
  const starts = rows.map(({ label, value, button = "Copy" }, i) => {
    const start = lines.length;
    const bar = { t: i === now ? "▌ " : "  ", c: theme.mark };
    lines.push(
      ...wrap([{ t: label, b: i === now }, ...(i === now ? [{ t: `  [Enter: ${button}]`, c: theme.ok }] : [])], width - 2).map((line): Line => [bar, ...line]),
      ...wrap([{ t: value, c: i === now ? theme.fg : theme.muted }], width - 2).map((line): Line => [bar, ...line]),
      [],
    );
    return start;
  });
  const warning = [...wrap([{ t: "Copy this now. It will not be shown again.", c: theme.warn, b: true }], width), []];
  const room = Math.max(1, height - warning.length);
  const last = Math.max(0, lines.length - room);
  const at = Math.min(top, last);
  useKeys((_, key) => {
    if (key.return) {
      copy(rows[now]!.value);
      return model.say(`Copied: ${rows[now]!.label}`);
    }
    const page = key.pageUp ? 1 - room : key.pageDown ? room - 1 : 0;
    if (page) return setTop(Math.max(0, Math.min(last, at + page)));
    const next = Math.max(0, Math.min(rows.length - 1, now + (key.upArrow ? -1 : key.downArrow ? 1 : 0)));
    if (next === now) return;
    setNow(next);
    setTop(starts[next]!);
  });
  return (
    <Zone onMouse={({ kind, y, by }) => {
      if (kind === "wheel") return setTop(Math.max(0, Math.min(last, at + by * 3)));
      const i = starts.findLastIndex((start) => start <= at + y - warning.length);
      if (kind !== "down" || y < warning.length || i < 0) return;
      setNow(i);
      copy(rows[i]!.value);
      model.say(`Copied: ${rows[i]!.label}`);
    }}>
      <Lines lines={[...warning, ...lines.slice(at, at + room)]} width={width} height={height} />
    </Zone>
  );
}

/** One form on its own screen. It closes when `run` is done, and stays with the error when it fails. */
export function openForm(model: Model, { title, text = "", fields, submit, optional = false, run }: { title: string; text?: string; fields: Field[]; submit: string; optional?: boolean; run: (values: Record<string, string>) => Promise<unknown> }): void {
  const send = async (typed: Record<string, string>) => {
    const values = Object.fromEntries(Object.entries(typed).map(([id, value]) => [id, value.trim()]));
    const missing = optional ? undefined : fields.find((field) => !values[field.id]);
    if (missing) throw new Notice(`Fill in: ${missing.label}`);
    await run(values);
    close(model, screen);
  };
  const screen = (
    <Screen title={title} keys="Tab moves · Ctrl+S sends">
      {({ width }) => (
        <>
          {text ? <Lines lines={[...wrap([{ t: text, c: model.theme.muted }], width), []]} width={width} /> : null}
          <Form fields={fields} submit={submit} onSubmit={send} width={width} />
        </>
      )}
    </Screen>
  );
  model.push(screen);
}

export type Choice = Item & { run: () => void };
/** A few things to do, under an explanation that gives way when the window is short. */
export function Menu({ title, text = "", choices }: { title: string; text?: string; choices: Choice[] }) {
  const { theme } = useModel();
  return (
    <Screen title={title} keys="↑↓ Enter">
      {({ width, height }) => {
        const wanted = choices.reduce((sum, choice) => sum + (choice.note ? 3 : 1), 1);
        const about = text ? [...wrap([{ t: text, c: theme.muted }], width).slice(0, Math.max(0, height - wanted)), []] : [];
        return (
          <>
            <Lines lines={about} width={width} />
            <List items={choices} width={width} height={height - about.length} onPick={(item) => choices.find((choice) => choice.id === item.id)?.run()} empty="Nothing to change here." />
          </>
        );
      }}
    </Screen>
  );
}
