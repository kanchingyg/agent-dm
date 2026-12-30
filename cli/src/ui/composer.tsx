import { fit, letters, type Line, lineWidth, width } from "../lines";
import { edit, typedChat, typedMention } from "../edit";
import type { Model } from "../model";
import type { Session } from "../session";
import { snippet } from "../clean";
import { openSize, tokens, toSummary } from "../screens/context";
import { gauge } from "../motion";
import { dictating } from "../screens/voice";
import { type Command, commandsFor } from "./commands";
import { rowOf, rows } from "../edit";
import { keyAt, type MouseEvent, rectOf } from "../mouse";
import type { DOMElement } from "ink";
import { useEffect, useRef } from "react";
import { boxLines, Lines, useModel, Zone } from "./kit";

export type Choice = { label: string; note: string; color?: string; run: () => void; /** What Tab does, when it is not the same as Enter. */ complete?: () => void };

/** What to offer over the box: people after an @, commands after a / that starts the message. */
export function choicesFor(model: Model, session: Session): Choice[] {
  const slash = /^\/([\w-]*)$/.exec(session.box.text);
  if (slash) return commandsFor(session).filter((command: Command) => command.name.startsWith(slash[1]!.toLowerCase())).map((command) => ({ label: `/${command.name}`, note: command.about, run: () => runCommand(session, command, ""), complete: () => session.setBox(edit(`/${command.name} `)) }));
  const typed = typedMention(session.box);
  const members = new Set(session.chat?.participants ?? []);
  const link = typed ? null : typedChat(session.box);
  if (link) {
    return model.chats.filter((chat) => chat.id !== session.chatId && !chat.archived && chat.title.toLowerCase().includes(link.query)).map((chat) => {
      const out = [...members].filter((name) => model.people.get(name)?.kind === "agent" && !chat.participants.includes(name));
      const { text, at } = session.box;
      const word = `#${chat.title} `;
      return { label: word.trimEnd(), note: out.length ? `Not in it: ${out.join(", ")}` : "Adds its context", run: () => session.setBox({ text: text.slice(0, link.from) + word + text.slice(at), at: link.from + word.length }) };
    });
  }
  if (!typed) return [];
  return [...model.people.values()]
    .filter((person) => (members.has(person.name) || !person.seat) && person.name.toLowerCase().includes(typed.query))
    .sort((a, b) => Number(members.has(b.name)) - Number(members.has(a.name)) || Number(b.name.toLowerCase().startsWith(typed.query)) - Number(a.name.toLowerCase().startsWith(typed.query)))
    .map((person) => ({
      label: `@${person.name}`,
      note: session.chatId && !members.has(person.name) ? "Adds to this chat" : person.kind === "human" ? "Person" : session.chat?.areas[person.name] || person.label || (person.wakes ? "Wakes" : "No pings"),
      color: model.face(person.name).color,
      run: () => mention(session, person.name),
    }));
}

export function runCommand(session: Session, command: Command, argument: string): void {
  session.setBox({ text: "", at: 0 });
  command.run(session, argument);
}

/** Puts the name at the @ being typed. Someone who is not in the chat is added to it, as in the web app. */
function mention(session: Session, name: string): void {
  const { text, at } = session.box;
  const from = typedMention(session.box)?.from ?? at;
  const word = `@${name} `;
  session.setBox({ text: text.slice(0, from) + word + text.slice(at), at: from + word.length });
  if (!session.chatId) session.skipped.delete(name);
  else if (!session.chat?.participants.includes(name)) void session.model.change([session.chatId], (id) => session.model.api.addToChat(id, name));
}

export function composerHeight(session: Session, size: number, height: number, choices: number): number {
  const text = boxLines(session.box, size - 6, Math.max(1, Math.min(8, Math.floor(height * 0.35))), { focused: true, theme: session.model.theme }).length;
  return text + 2 + (session.reply ? 1 : 0) + (session.shots.length || session.notes.length ? 1 : 0) + Math.min(6, choices);
}

export function Composer({ session, width: size, height, focused, choices, chosen }: { session: Session; width: number; height: number; focused: boolean; choices: Choice[]; chosen: number }) {
  const { theme } = useModel();
  const inner = size - 4;
  const recording = dictating();
  const edge = { c: focused ? theme.mark : theme.line };
  const row = (line: Line): Line => [{ t: "│ ", ...edge }, ...line, { t: " ".repeat(Math.max(0, inner - lineWidth(line))) }, { t: " │", ...edge }];
  const files = [...session.shots.map((shot, i) => `▧ ${shot.name || `Image ${i + 1}`}${shot.marks?.length ? " (marked)" : ""}`), ...session.notes.map((note) => `▤ ${note.name}`)];
  const most = Math.max(1, Math.min(8, Math.floor(height * 0.35)));
  const text = boxLines(session.box, inner - 2, most, { focused: focused && !session.sending, placeholder: session.chatId ? "Message" : "Message your agents", theme });
  const label = session.sending ? " Sending… " : recording ? " ● Listening. Ctrl+R stops " : "";
  // What a new agent session reads, always in sight. It drops its second half, then itself, as the window narrows.
  const near = session.size ? toSummary(session.size) : 0;
  const [on, off] = gauge(near, 8);
  const count: Line = session.size ? [{ t: ` ${tokens(session.size.total)} `, c: theme.fg, k: "context" }] : [];
  const next: Line = session.size ? [{ t: "· next summary ", c: theme.muted, k: "context" }, { t: on, c: near < 0.75 ? theme.ok : theme.warn, k: "context" }, { t: off, c: theme.line, k: "context" }, { t: ` ${Math.round(near * 100)}% `, c: theme.muted, k: "context" }] : [];
  const space = size - 6 - lineWidth([{ t: label }]);
  const meter: Line = lineWidth([...count, ...next]) <= space ? [...count, ...next] : lineWidth(count) <= space ? count : [];
  const from = Math.max(0, Math.min(chosen - 2, choices.length - 6));
  const roomy = size >= 44;
  const buttons: Line = roomy ? [{ t: " + Attach ", c: theme.muted, k: "Ctrl+Y" }, { t: "─", ...edge }, { t: recording ? " ■ Stop " : " ● Dictate ", c: recording ? theme.err : theme.muted, k: "Ctrl+R" }] : [];
  const send: Line = roomy ? [{ t: " ▶ Send ", c: theme.link, b: true, k: "Ctrl+S" }] : [];
  const lines: Line[] = [
    ...choices.slice(from, from + 6).map((choice, i): Line => {
      const on = from + i === chosen;
      return [{ t: on ? " ▌ " : "   ", c: theme.mark, bg: on ? theme.hover : theme.panel }, { t: choice.label, b: on, c: choice.color, bg: on ? theme.hover : theme.panel }, { t: `  ${fit(choice.note, size - lineWidth([{ t: choice.label }]) - 7)}`, c: theme.muted, bg: on ? theme.hover : theme.panel }];
    }),
    [{ t: "╭─", ...edge }, { t: label, c: recording ? theme.err : theme.muted, b: true }, { t: "─".repeat(Math.max(0, size - 4 - lineWidth([{ t: label }]) - lineWidth(meter))), ...edge }, ...meter, { t: "─╮", ...edge }],
    ...(session.reply ? [row([{ t: fit(`↳ Replying to ${session.reply.sender === "Owner" ? "yourself" : session.reply.sender}: ${snippet(session.reply.text)}`, inner - 2), c: theme.link }, { t: " ✕", c: theme.err, k: "unreply" }])] : []),
    ...(files.length ? [row([{ t: fit(files.join("  "), inner), c: theme.link, k: "Ctrl+Y" }])] : []),
    ...text.map((line, i) => row([{ t: i ? "  " : "› ", c: theme.muted }, ...line.map((seg) => (session.sending ? { ...seg, c: theme.muted } : seg))])),
    [{ t: "╰─", ...edge }, ...buttons, { t: "─".repeat(Math.max(0, size - 4 - lineWidth(buttons) - lineWidth(send))), ...edge }, ...send, { t: "─╯", ...edge }],
  ];
  const node = useRef<DOMElement>(null);
  const list = rows(session.box.text, Math.max(1, inner - 3)); // as boxLines cuts it
  const caret = rowOf(list, session.box.at);
  const top = Math.max(0, caret - most + 1);
  const textFrom = lines.length - 1 - text.length;
  useEffect(() => {
    const rect = focused && session.box.text ? rectOf(node.current) : null;
    if (rect) session.model.mouse.look(rect.x + 4 + session.box.at - (list[caret]?.from ?? 0), rect.y + textFrom + caret - top);
  }, [session.box]);
  const onMouse = ({ kind, x, y }: MouseEvent) => {
    const { model } = session;
    if (kind !== "down") return;
    model.active = Math.max(0, model.panes.indexOf(session));
    if (y < Math.min(6, choices.length)) return choices[from + y]?.run();
    model.focus = "box";
    session.selected = null;
    model.changed();
    const key = keyAt(lines[y], x);
    if (key === "unreply") return session.setReply(null);
    if (key === "context") return openSize(session);
    if (key) return model.mouse.press(key);
    const row = list[top + y - textFrom];
    if (y < textFrom || !row) return;
    let at = row.from;
    for (const letter of letters(session.box.text.slice(row.from, row.to))) {
      if (width(session.box.text.slice(row.from, at) + letter) > x - 4) break;
      at += letter.length;
    }
    session.setBox({ ...session.box, at });
  };
  return <Zone onMouse={onMouse} place={node}><Lines lines={lines} width={size} /></Zone>;
}
