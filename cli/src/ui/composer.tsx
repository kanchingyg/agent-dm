import { fit, type Line, lineWidth } from "../lines";
import { typedMention } from "../edit";
import type { Model } from "../model";
import type { Session } from "../session";
import { snippet } from "../clean";
import { dictating } from "../screens/voice";
import { type Command, commandsFor } from "./commands";
import { boxLines, Lines, useModel } from "./kit";

export type Choice = { label: string; note: string; color?: string; run: () => void };

/** What to offer over the box: people after an @, commands after a / that starts the message. */
export function choicesFor(model: Model, session: Session): Choice[] {
  const slash = /^\/([\w-]*)$/.exec(session.box.text);
  if (slash) return commandsFor(session).filter((command: Command) => command.name.startsWith(slash[1]!.toLowerCase())).map((command) => ({ label: `/${command.name}`, note: command.about, run: () => runCommand(session, command, "") }));
  const typed = typedMention(session.box);
  if (!typed) return [];
  const members = new Set(session.chat?.participants ?? []);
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
  const text = boxLines(session.box, inner - 2, Math.max(1, Math.min(8, Math.floor(height * 0.35))), { focused: focused && !session.sending, placeholder: session.chatId ? "Message" : "Message your agents", theme });
  const label = session.sending ? " Sending… " : recording ? " ● Listening. Ctrl+R stops " : "";
  const from = Math.max(0, Math.min(chosen - 2, choices.length - 6));
  const lines: Line[] = [
    ...choices.slice(from, from + 6).map((choice, i): Line => {
      const on = from + i === chosen;
      return [{ t: on ? " ▌ " : "   ", c: theme.mark, bg: on ? theme.hover : theme.panel }, { t: choice.label, b: on, c: choice.color, bg: on ? theme.hover : theme.panel }, { t: `  ${fit(choice.note, size - lineWidth([{ t: choice.label }]) - 7)}`, c: theme.muted, bg: on ? theme.hover : theme.panel }];
    }),
    [{ t: "╭─", ...edge }, { t: label, c: recording ? theme.err : theme.muted, b: true }, { t: `${"─".repeat(Math.max(0, size - 3 - lineWidth([{ t: label }])))}╮`, ...edge }],
    ...(session.reply ? [row([{ t: fit(`↳ Replying to ${session.reply.sender === "Owner" ? "yourself" : session.reply.sender}: ${snippet(session.reply.text)}`, inner), c: theme.link }])] : []),
    ...(files.length ? [row([{ t: fit(files.join("  "), inner), c: theme.link }])] : []),
    ...text.map((line, i) => row([{ t: i ? "  " : "› ", c: theme.muted }, ...line.map((seg) => (session.sending ? { ...seg, c: theme.muted } : seg))])),
    [{ t: `╰${"─".repeat(Math.max(0, size - 2))}╯`, ...edge }],
  ];
  return <Lines lines={lines} width={size} />;
}
