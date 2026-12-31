import { fit, type Line, lineWidth, width, wrap } from "../lines";
import { type Rich, markdown } from "../markdown";
import type { Model } from "../model";
import type { Layout, Session } from "../session";
import { menuLines } from "./actions";
import { ago, clock, when } from "../time";
import { snippet } from "../clean";
import type { Approval, Ask, Compaction, Message, Task } from "../types";

export const richOf = (model: Model): Rich => ({ theme: model.theme, mode: model.mode, names: [...model.people.keys()], chats: model.chats.map((chat) => chat.title), colorOf: (name) => model.face(name).color });

export const isLong = (text: string): boolean => text.length > 900 || text.split("\n").length > 16;
const CLAMP = 14;

export function cardState(approval: Approval, task?: Task): "open" | "expired" | "yes" | "no" | "stopped" | "replaced" {
  if (approval.replaced_by) return "replaced";
  if (!approval.answer && task?.status === "stopped") return "stopped"; // before any answer, so it can no longer be started
  return approval.answer ?? (Date.parse(approval.expires_at) <= Date.now() ? "expired" : "open");
}
/** Owner may have a refused, expired or stopped card sent again. */
export const canResend = (state: ReturnType<typeof cardState>): boolean => state === "no" || state === "expired" || state === "stopped";
/** The newest state of a card: the marks know an answer given on another device. */
export const approvalOf = (session: Session, message: Message): Approval | undefined => message.approval && { ...message.approval, ...session.marks.approvals[message.id] };
export const taskOf = (session: Session, id: number): Task | undefined => session.marks.tasks.find((task) => task.message_id === id);

type Waiting = { target: string; state: Ask["state"] | "you"; since: string; session_url?: string };

/** Keeps the last answer for a chat until something it was made from changes, so scrolling and animations draw nothing again. */
function kept<T>(make: (session: Session, size: number) => T): (session: Session, size?: number) => T {
  const last = new WeakMap<Session, { from: unknown[]; value: T }>();
  return (session, size = 0) => {
    const { model } = session;
    const from = [size, session.messages, session.marks, session.titles, session.chat, model.people, model.mode, session.selected, session.approvalArmed, session.actionMenu, session.actionMenu?.pick, [...session.expanded].join(), Math.floor(Date.now() / 20_000)]; // the last, for "2 min ago"
    const now = last.get(session);
    if (now && from.every((part, i) => part === now.from[i])) return now.value;
    const value = make(session, size);
    last.set(session, { from, value });
    return value;
  };
}

/** Under each message: the answers still awaited, and who has read up to here and written nothing since. As in the web app. */
export const footers = kept((session): Map<number, { asks: Waiting[]; seen: string[]; missing: string[] }> => {
  const { messages, marks, model } = session;
  const out = new Map<number, { asks: Waiting[]; seen: string[]; missing: string[] }>();
  const at = (id: number) => out.get(id) ?? out.set(id, { asks: [], seen: [], missing: [] }).get(id)!;
  const ids = new Set(messages.map((m) => m.id));
  const newest = new Map(marks.asks.map((ask) => [ask.target, ask])); // an answer closes them all, so one line each is enough
  for (const ask of newest.values()) {
    const read = ask.state === "waiting" && (marks.seen[ask.target] ?? 0) >= ask.message_id;
    if (ids.has(ask.message_id)) at(ask.message_id).asks.push(read ? { ...ask, state: "read" } : ask);
  }
  for (const [name, last] of Object.entries(marks.seen)) {
    const message = messages.findLast((m) => m.id <= last);
    if (message && message.sender !== name && newest.get(name)?.message_id !== message.id) at(message.id).seen.push(name);
  }
  // A question to no agent, with nothing from Owner after it, is Owner's to answer.
  const names = [...model.people.keys()].map((name) => `@${name}`.toLowerCase());
  const yours = messages.slice(messages.findLastIndex((m) => m.sender === "Owner") + 1).findLast((m) => /^\s*QUESTION\b/i.test(m.text) && !names.some((name) => m.text.toLowerCase().includes(name)));
  if (yours) at(yours.id).asks.push({ target: yours.sender, state: "you", since: yours.created_at });
  const last = messages.at(-1);
  if (last) {
    const missing = (session.chat?.participants ?? []).filter((name) => name !== last.sender && model.people.get(name)?.kind === "agent" && !((marks.seen[name] ?? 0) >= last.id) && newest.get(name)?.message_id !== last.id);
    if (missing.length) at(last.id).missing = missing;
  }
  return out;
});

function askText(model: Model, { target, state, since }: Waiting): string {
  if (state === "you") return "is waiting for your answer";
  if (state === "stalled") return "has not answered";
  if (state === "working") return `is on it, since ${when(since)}`;
  if (state === "read") return `read it, no answer yet · ${ago(since)}`;
  const person = model.people.get(target);
  const pause = person?.wake_gap_min ? ` · pausa auto ${person.wake_gap_min} min` : "";
  if (person?.wake_retry_at) return `rate limited until ${when(person.wake_retry_at)}${pause}`;
  if (person?.next_wake_at) return `next wake ${clock(person.next_wake_at)}${pause}`;
  if (person?.wake_failed) return `wake failed, retrying${pause}`;
  return (person?.wakes ? "wake pending" : "must be told to check its inbox") + pause;
}

/** Owner can start it again: it stalled, or it waits for a lesson. */
export const canRetry = (task: Task): boolean => task.steps.some((step) => step.status === "stalled" || step.status === "held");
const STEP = { todo: "", doing: "Working", held: "Waiting for a lesson", done: "Done", stalled: "No answer", owner: "Waiting for you" };

function card(session: Session, message: Message, size: number, selected: boolean): Line[] {
  const { theme } = session.model;
  const approval = approvalOf(session, message)!;
  const task = taskOf(session, message.id);
  const state = cardState(approval, task);
  const inner = Math.min(size, 76) - 4;
  const line = { c: state === "open" ? theme.warn : theme.line };
  const body: Line[] = wrap([{ t: approval.action, b: true }], inner);
  const detail = [approval.kind === "task" || approval.kind === "leader" ? "" : approval.kind, approval.repo, approval.branch, approval.force === true ? "force" : approval.force === false ? "normal" : ""].filter(Boolean).join(" · ");
  if (!task) body.push(...wrap([{ t: approval.target }], inner));
  for (const text of [approval.undo && `Undo: ${approval.undo}`, detail]) if (text) body.push(...wrap([{ t: text, c: theme.muted }], inner));
  if (task) {
    const at = task.steps.findIndex((step) => step.status !== "todo" && step.status !== "done") + 1;
    for (const step of task.steps) {
      const mark = { todo: "○", doing: "◐", held: "!", done: "●", stalled: "!", owner: "→" }[step.status];
      body.push(...wrap([{ t: `${mark} ${step.n}. ${step.title}`, c: mark === "!" ? theme.err : undefined }, { t: `  ${[step.who, STEP[step.status], step.failed && `failed ${step.failed}×`, step.recurred && `${step.recurred} after a lesson`, step.result && "has a result"].filter(Boolean).join(" · ")}`, c: theme.muted }], inner, [{ t: "     " }]));
    }
    if (task.status === "active") body.push([{ t: `Step ${at} of ${task.steps.length}`, c: theme.muted }, ...(selected ? [{ t: `   ${canRetry(task) ? "t try again" : ""}`, c: theme.link, k: "t" }, { t: "  " }, { t: "x stop", c: theme.link, k: "x" }] : [])]);
    else if (task.status !== "proposed" && !(task.status === "stopped" && state !== "yes")) body.push([{ t: task.status === "done" ? "Done" : "Stopped", c: theme.muted }]);
  }
  if (state === "open") {
    const pending = session.approvalArmed;
    const armYes = pending?.messageId === message.id && pending.choice === "y";
    const armNo = pending?.messageId === message.id && pending.choice === "n";
    body.push([], [{ t: armYes ? " y Yes " : selected ? " y Yes " : "  Yes  ", bg: armYes ? theme.warn : theme.accent, c: theme.onAccent, b: true, k: "y" }, { t: "  " }, { t: armNo ? " n No " : selected ? " n No " : "  No  ", bg: armNo ? theme.warn : theme.hover, b: true, k: "n" }, { t: armYes || armNo ? "  Press again to send" : "  Asks twice", c: armYes || armNo ? theme.warn : theme.muted }]);
  }
  else body.push([{ t: state === "expired" ? "Expired" : state === "stopped" ? "Stopped" : state === "replaced" ? "Replaced by a newer card" : approval.approved_by ? "Approved by rule" : `You said ${state}${approval.answered_at ? `, ${when(approval.answered_at)}` : ""}`, c: theme.muted }, ...(selected && canResend(state) ? [{ t: "   a ask again", c: theme.link, k: "a" }] : [])]);
  return [
    [{ t: `╭${"─".repeat(inner + 2)}╮`, ...line }],
    ...body.map((row): Line => [{ t: "│ ", ...line }, ...row, { t: " ".repeat(Math.max(0, inner - lineWidth(row))) }, { t: " │", ...line }]),
    [{ t: `╰${"─".repeat(inner + 2)}╯`, ...line }],
  ];
}

// Markdown is the slow part and a message's text never changes, so it is kept per width and theme.
const bodies = new WeakMap<Message, { key: string; lines: Line[] }>();
function body(session: Session, message: Message, size: number): Line[] {
  const { model } = session;
  const key = `${size} ${model.mode} ${model.people.size}`;
  const kept = bodies.get(message);
  if (kept?.key === key) return kept.lines;
  const lines = markdown(message.text, size, richOf(model));
  bodies.set(message, { key, lines });
  return lines;
}

function draw(session: Session, message: Message, size: number, foot: ReturnType<typeof footers>): Line[] {
  const { model, marks } = session;
  const { theme } = model;
  const mine = message.sender === "Owner";
  const selected = session.selected === message.id;
  const room = Math.max(8, Math.min(size - (mine ? 6 : 3), 88));
  const face = model.face(message.sender);
  const person = model.people.get(message.sender);
  const label = message.sender_kind === "agent" ? (person?.label && !person.label.toLowerCase().includes(message.sender.toLowerCase()) && !message.sender.toLowerCase().includes(person.label.toLowerCase()) ? person.label : "") : message.sender_kind;
  const content: Line[] = [];
  const above = session.messages[session.messages.indexOf(message) - 1]?.id;
  if (message.reply_to && message.reply_to !== above) { // right under it, the quote only repeats it
    const to = session.message(message.reply_to);
    content.push([{ t: `↳ ${fit(to ? `${to.sender === "Owner" ? "You" : to.sender}: ${snippet(to.text) || "Image"}` : "An earlier message", Math.min(60, room - 2))}`, c: theme.muted, i: true }]);
  }
  for (const image of message.images ?? []) {
    const kb = Math.max(1, Math.round(image.size / 1024));
    content.push([{ t: `▧ ${fit(image.name, room - 8)} ${kb} KB`, c: theme.link, k: "o" }]);
  }
  for (const file of message.files ?? []) content.push([{ t: `▤ ${fit(file.name, room - 2)}`, c: theme.link, k: "o" }]);
  if (message.text) {
    const lines = body(session, message, room);
    if (isLong(message.text) && lines.length > CLAMP + 2 && !session.expanded.has(message.id)) content.push(...lines.slice(0, CLAMP), [{ t: `Show ${lines.length - CLAMP} more lines${selected ? " (Space)" : ""}`, c: theme.link, k: " " }]);
    else content.push(...lines);
  }
  if (message.approval) content.push(...card(session, message, room, selected));

  const out: Line[] = [];
  const bar = { t: selected ? "█ " : "▌ ", c: mine ? theme.mark : face.color };
  if (mine) {
    const wide = Math.min(room, Math.max(...content.map(lineWidth), 1));
    const left = { t: " ".repeat(Math.max(0, size - wide - 4)) };
    const time = `${selected ? "▸ " : ""}You · ${when(message.created_at)}`;
    out.push([{ t: " ".repeat(Math.max(0, size - width(time) - 1)) }, { t: time, c: selected ? theme.accent : theme.muted, b: selected }]);
    const bg = selected ? theme.hover : theme.panel;
    for (const line of content) out.push([left, { t: " ", bg }, ...line.map((seg) => ({ ...seg, bg: seg.bg ?? bg })), { t: " ".repeat(Math.max(0, wide - lineWidth(line) + 1)), bg }, { t: "▐", c: theme.mark }]);
  } else {
    out.push([bar, { t: `${face.mark} `, c: face.color, b: true }, { t: message.sender, c: face.color, b: true }, { t: `  ${[label, when(message.created_at)].filter(Boolean).join(" · ")}`, c: theme.muted }]);
    for (const line of content) out.push([bar, ...line]);
  }

  const { asks, seen, missing } = foot.get(message.id) ?? { asks: [], seen: [], missing: [] };
  const under: Line[] = [];
  const reactions = Object.entries(marks.reactions[message.id] ?? {});
  if (reactions.length) under.push(reactions.map(([emoji, who]) => ({ t: `${emoji} ${who.map((name) => (name === "Owner" ? "You" : name)).join(", ")}   `, c: theme.muted })));
  for (const ask of asks) {
    const sign = { waiting: "○", read: "◔", working: "◐", stalled: "!", you: "→" }[ask.state];
    under.push([{ t: `${sign} ${ask.target} `, c: model.face(ask.target).color }, { t: askText(model, ask), c: ask.state === "stalled" ? theme.err : ask.state === "you" ? theme.warn : theme.muted }, ...(selected && ask.state === "stalled" ? [{ t: " · a ask again", c: theme.link, k: "a" }] : [])]);
  }
  if (!asks.length && (missing.length || seen.length)) under.push([{ t: `${missing.length ? "○ Not seen yet by" : "✓ Seen by"} ${(missing.length ? missing : seen.sort()).join(", ")}`, c: theme.muted }]);
  for (const line of under.flatMap((row) => wrap(row, room))) out.push(mine ? [{ t: " ".repeat(Math.max(0, size - lineWidth(line) - 1)) }, ...line] : [{ t: "  " }, ...line]);
  if (selected) out.push(...menuLines(session, message, room));
  out.push([]);
  return out;
}

export const compactionAt = (session: Session, id: number): Compaction | undefined => session.marks.compactions.find((c) => c.upto_id === id);

/** Under the last message a summary covers: who wrote it and when, and its text when open. */
function divider(session: Session, id: number, size: number): Line[] {
  const { model, marks, sections } = session;
  const { theme } = model;
  const out: Line[] = [];
  const rule = (text: string, k?: string): Line[] => wrap([{ t: "━━ ", c: theme.ok }, { t: text, c: k ? theme.link : theme.muted, k }], size);
  const done = compactionAt(session, id);
  if (done) {
    const open = session.expanded.has(-id);
    out.push(...rule(`${open ? "▾" : "▸"} ${done.by} summarised messages ${done.from_id} to ${id} · ${when(done.at)}${session.selected === id ? " (v)" : ""}`, "v"));
    if (open) {
      const inside = sections.filter((s) => s.from_id! >= done.from_id && s.to_id! <= id);
      out.push([], ...markdown(sectionsMarkdown(inside), Math.min(size - 3, 88), richOf(model)).map((line): Line => [{ t: "   " }, ...line]), [], [{ t: "   " }, { t: "u undo", c: theme.link, k: "u" }, { t: "  Messages stay", c: theme.muted }]);
    }
    out.push([]);
  }
  const { compacting } = marks;
  if (compacting?.upto_id === id) out.push(...rule(`${compacting.who ? `${compacting.who} is summarising` : "The next agent that answers will summarise"} up to message ${id}${compacting.focus ? ` · ${compacting.focus}` : ""}`), []);
  return out;
}
export const sectionsMarkdown = (sections: Session["sections"]): string => sections.map((s) => `### ${s.title}\n\n${s.text}${(s.owner_said ?? []).map((o) => `\n\nYou, message ${o.id}: ${o.text}`).join("")}`).join("\n\n");

/** Every loaded message as lines, and where each one starts. */
export const layoutOf = (session: Session, size: number, height: number): Layout => ({ ...blocksOf(session, size), height });
const blocksOf = kept((session, size): Omit<Layout, "height"> => {
  const foot = footers(session);
  const lines: Line[] = [];
  const starts: Layout["starts"] = [];
  for (const message of session.messages) {
    const drawn = draw(session, message, size, foot);
    const block = [...drawn, ...divider(session, message.id, size)];
    starts.push({ id: message.id, from: lines.length, to: lines.length + block.length, rule: lines.length + drawn.length });
    lines.push(...block);
  }
  return { lines, starts };
});

/** Owner's messages as steps. Those with no reply between them share one, and so do neighbors about one subject. */
export const turnsOf = kept((session): { id: number; last: number; title: string }[] => {
  const steps: { id: number; last: number; title: string; short?: string }[] = [];
  let open = false; // no reply yet since the last one of Owner's
  for (const message of session.messages) {
    if (message.sender !== "Owner") {
      open = false;
      continue;
    }
    const short = session.titles[message.id];
    const words = snippet(message.text, 80) || "Image";
    const last = steps.at(-1);
    if (last && (open || (short && last.short?.toLowerCase() === short.toLowerCase()))) {
      last.last = message.id;
      last.short ??= short;
      last.title = last.short ?? `${last.title} · ${words}`;
    } else steps.push({ id: message.id, last: message.id, short, title: short ?? words });
    open = true;
  }
  return steps;
});
