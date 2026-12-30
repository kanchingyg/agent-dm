import { useEffect, useState } from "react";
import type { Line } from "../lines";
import type { Model } from "../model";
import { gauge } from "../motion";
import type { Session } from "../session";
import type { Theme } from "../theme";
import { when } from "../time";
import type { ContextSize } from "../types";
import { Screen, Scroll, useKeys, useLoad, useModel, Waiting } from "../ui/kit";
import { undoCompaction } from "../ui/actions";
import { openCompact } from "./room";

const count = (n: number) => n.toLocaleString("en");
/** The server measures characters. Four to a token is the usual estimate, so it always carries a "~". */
export function tokens(chars: number): string {
  const n = chars / 4;
  return `~${n < 1000 ? Math.round(n) : n < 10_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : `${Math.round(n / 1000)}k`} tokens`;
}
/** How near the next automatic summary is, from 0 to 1. */
export const toSummary = ({ gathered, auto }: ContextSize): number => Math.min(1, Math.max(gathered.messages / auto.messages, gathered.chars / auto.chars));

const PARTS: Record<string, [string, keyof Theme & ("fg" | "link" | "warn" | "ok" | "err" | "accent" | "muted" | "mark")]> = {
  fixed: ["Decisions, tasks, lessons", "fg"], messages: ["Recent messages", "link"], files: ["Attached files", "warn"], summary: ["Summary", "ok"], memory: ["Closest facts", "err"],
  rules: ["Rules", "mark"], saved_context: ["Chat context", "accent"], room: ["Room details", "muted"],
};

/** What a new session reads, drawn. `grown` goes from 0 to 1 as the bars fill. */
export function sizeLines({ parts, total, messages, images, gathered, auto }: ContextSize, session: Session, width: number, grown: number): Line[] {
  const { theme } = session.model;
  const shown = parts.filter((part) => part.chars).sort((a, b) => b.chars - a.chars);
  const color = (name: string) => theme[PARTS[name]?.[1] ?? "muted"];
  const bar = Math.max(6, Math.min(30, width - 50));
  const part = toSummary({ gathered, auto } as ContextSize);
  const [full, rest] = gauge(part * grown, bar);
  // Rounding each end, not each piece, keeps the pieces together as wide as the whole.
  let sum = 0;
  const strip = shown.map(({ name, chars }) => {
    const from = Math.round((sum / total) * width * grown);
    sum += chars;
    return { t: "█".repeat(Math.round((sum / total) * width * grown) - from), c: color(name) };
  });
  const { compactions } = session.marks;
  return [
    [{ t: tokens(total), b: true, c: theme.accent }, { t: "  a new agent session reads this before it starts", c: theme.muted }],
    [{ t: `${count(total)} characters${images ? `, plus ${images} image${images > 1 ? "s" : ""}` : ""}. Tokens are an estimate.`, c: theme.muted }],
    [],
    strip,
    [],
    ...shown.map(({ name, chars }): Line => {
      const [on, off] = gauge((chars / total) * grown, bar);
      return [{ t: "● ", c: color(name) }, { t: `${PARTS[name]?.[0] ?? name}${name === "messages" ? ` (${messages})` : ""}`.padEnd(25) }, { t: on, c: color(name) }, { t: off, c: theme.line }, { t: ` ${`${Math.round((100 * chars) / total)}%`.padStart(4)}` }, { t: `  ${tokens(chars)}`, c: theme.muted }];
    }),
    [],
    [{ t: "Next automatic summary", b: true }],
    [{ t: full, c: part < 0.75 ? theme.ok : theme.warn }, { t: rest, c: theme.line }, { t: ` ${Math.round(part * 100)}%` }],
    [{ t: `${count(gathered.messages)} of ${auto.messages} messages, or ${count(gathered.chars)} of ${count(auto.chars)} characters`, c: theme.muted }],
    [],
    [{ t: "Summaries so far", b: true }],
    ...(compactions.length ? compactions.slice(-6).reverse().map((c): Line => [{ t: "✓ ", c: theme.ok }, { t: `Messages ${c.from_id} to ${c.upto_id}` }, { t: `  ${c.by} · ${when(c.at)}`, c: theme.muted }]) : [[{ t: "None yet.", c: theme.muted }]]),
  ];
}

export function openSize(session: Session): void {
  session.model.push(<Size session={session} model={session.model} />);
}
function Size({ session, model }: { session: Session; model: Model }) {
  useModel();
  const { data, error } = useLoad(() => session.measure(true));
  const [step, setStep] = useState(model.prefs.motion ? 0 : 12);
  useEffect(() => {
    if (!data || step >= 12) return;
    const timer = setTimeout(() => setStep(step + 1), 40);
    return () => clearTimeout(timer);
  }, [step, !data]);
  useKeys((input, key) => {
    if (key.ctrl || key.meta) return;
    const last = session.marks.compactions.at(-1);
    if (input === "c") openCompact(session);
    if (input === "v" && last) {
      model.pop();
      void session.showSummary(last);
    }
    if (input === "u" && last) undoCompaction(session, last);
  });
  return (
    <Screen title="Context" again="x" keys={`c compact now${session.marks.compactions.length ? " · v last summary · u undo it" : ""}`} still>
      {(size) => (data ? <Scroll {...size} make={(width) => sizeLines(data, session, width, 1 - (1 - step / 12) ** 2)} /> : <Waiting error={error} width={size.width} />)}
    </Screen>
  );
}
