import { Box, render, useWindowSize } from "ink";
import { useState } from "react";
import type { Api } from "../api";
import { insert, newLine, press, rowOf, rows } from "../edit";
import { fit, ground, type Line, lineWidth, width } from "../lines";
import { attach, pasteImage, pathsIn } from "../mac/media";
import { Model } from "../model";
import { toggleDictation } from "../screens/voice";
import type { Session } from "../session";
import type { Prefs } from "../store";
import { messageKey } from "./actions";
import { ChatList, openChats } from "./chats";
import { COMMANDS, commandsFor, openMenu } from "./commands";
import { choicesFor, Composer, composerHeight, runCommand } from "./composer";
import { SMALL_EYES, SmallEyes } from "./eyes";
import { Home } from "./home";
import { keyAt, reportMouse } from "../mouse";
import { openRename } from "../screens/room";
import { openPeople } from "../screens/people";
import { ActiveContext, Lines, ModelProvider, useKeys, useModel, usePasted, useTick, Zone } from "./kit";
import { approvalOf, cardState, footers, taskOf, turnsOf } from "./message";
import { Thread, Turns } from "./thread";

const SIDE = 30;
const TURNS = 24;

/** Which panes fit. The chat list is always one key away: Ctrl+K moves to it or opens it as a screen. */
export function mask(columns: number, panes: number, sidebar: boolean): { side: number; turns: number; split: boolean } {
  const side = sidebar && columns >= 100 ? SIDE : 0;
  const split = panes > 1 && columns - side >= 80;
  return { side, split, turns: !split && columns - side >= 90 ? TURNS : columns - side >= 70 && columns >= 100 && !split ? 18 : 0 };
}

export function App() {
  const model = useModel();
  // Out here it works over any screen. One with unsaved text asks first.
  useKeys((input, key) => {
    if (key.ctrl && input === "c" && !model.asksFirst?.()) model.quit();
  });
  return (
    <>
      <ActiveContext value={!model.screens.length}>
        <Box display={model.screens.length ? "none" : "flex"}><Main /></Box>
      </ActiveContext>
      {model.screens.map((screen, i) => (
        <ActiveContext key={i} value={i === model.screens.length - 1}>
          <Box display={i === model.screens.length - 1 ? "flex" : "none"}>{screen}</Box>
        </ActiveContext>
      ))}
    </>
  );
}

function Main() {
  const model = useModel();
  const { columns, rows: high } = useWindowSize();
  const { session, theme } = model;
  const { side, turns: room, split } = mask(columns, model.panes.length, model.prefs.sidebar);
  const turns = turnsOf(session).length > 1 ? room : 0;
  if (model.focus === "chats" && !side) model.focus = "box"; // the column went away in a resize
  const middle = columns - side - turns;
  const half = split ? Math.floor(middle / 2) : middle;
  const [chosen, setChosen] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const choices = model.focus === "box" && dismissed !== session.box.text ? choicesFor(model, session) : [];
  const pick = Math.min(chosen, Math.max(0, choices.length - 1));
  const boxWidth = (split ? (model.active ? middle - half : half) : middle) - 6;

  const submit = () => {
    const command = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(session.box.text.trim());
    if (command) {
      const found = commandsFor(session).find((one) => one.name === command[1]);
      if (found) return runCommand(session, found, command[2]?.trim() ?? "");
      if (!command[1]!.includes("/")) return model.say(COMMANDS.some((one) => one.name === command[1]) ? "Open a chat first." : `There is no /${command[1]}. Press Ctrl+O for the menu.`, true);
    }
    void session.send();
  };

  useKeys((input, key) => {
    if (key.ctrl) {
      if (input === "k") {
        if (!side) return openChats(model);
        model.focus = model.focus === "chats" ? "box" : "chats";
        return model.changed();
      }
      if (input === "o") return openMenu(session);
      if (input === "l") return model.switchPane();
      if (input === "s") return submit();
      if (input === "v") return void pasteImage(session);
      if (input === "r") return void toggleDictation(session);
      const command = commandsFor(session).find((one) => one.key === `Ctrl+${input.toUpperCase()}`);
      if (command) return void command.run(session, "");
    }
    const page = Math.max(1, session.layout.height - 2);
    if (key.pageUp) return session.scroll(-page);
    if (key.pageDown) return session.scroll(page);
    if (model.focus === "chats") return;
    if (model.focus === "thread") {
      if (key.escape || key.tab) {
        model.focus = "box";
        session.selected = null;
        return model.changed();
      }
      if (!session.chatId) return; // the start screen's own list has the keys
      if (key.upArrow || input === "k") return session.select(-1);
      if (key.downArrow || input === "j") return session.select(1);
      if (key.end || input === "G") return session.toEnd();
      if (key.home || input === "g") return session.scroll(-Number.MAX_SAFE_INTEGER);
      return messageKey(session, input, key);
    }

    if (choices.length) {
      if (key.downArrow) return setChosen((pick + 1) % choices.length);
      if (key.upArrow) return setChosen((pick + choices.length - 1) % choices.length);
      if (key.tab || (key.return && !key.meta)) {
        setChosen(0);
        return choices[pick]!.run();
      }
      if (key.escape) return setDismissed(session.box.text);
    }
    if (key.escape || key.tab) {
      model.focus = "thread";
      if (session.chatId) session.select(-1);
      return model.changed();
    }
    if (session.sending) return;
    const line = (key.return && (key.meta || key.shift || !model.prefs.enterSends)) || (key.ctrl && input === "j") || input === "\n";
    if (line) return session.setBox(newLine(session.box));
    if (key.return) return submit();
    const list = rows(session.box.text, Math.max(1, boxWidth - 1));
    if (key.upArrow && rowOf(list, session.box.at) === 0) return session.scroll(-3);
    if (key.downArrow && rowOf(list, session.box.at) === list.length - 1) return session.scroll(3);
    if (key.backspace && !session.box.text && session.reply) return session.setReply(null);
    const next = press(session.box, input, key, boxWidth - 1);
    if (!next) return;
    setChosen(0);
    if (next.text.length <= 20_000) session.setBox(next);
  });
  usePasted((text) => {
    if (model.focus === "chats" || (model.focus === "thread" && !session.chatId)) return;
    const paths = pathsIn(text);
    if (paths) return void attach(session, paths);
    model.focus = "box";
    session.setBox(insert(session.box, text.slice(0, 20_000 - session.box.text.length)));
  });

  const pane = (one: Session, size: number) => <Pane key={one.chatId ?? "new"} session={one} width={size} height={high - 1} active={one === session} choices={one === session ? choices : []} chosen={pick} />;
  return (
    <Box flexDirection="column" width={columns} height={high} backgroundColor={ground(theme.bg)}>
      <Box height={high - 1}>
        {side ? (
          <Box flexDirection="column" width={side} height={high - 1} backgroundColor={ground(theme.side)}>
            <ChatList width={side} height={high - 1} active={model.focus === "chats"} bg={theme.side}
              onLeave={() => {
                model.focus = "box";
                model.changed();
              }}
              onOpen={(chat, message) => (chat && message ? void model.goTo(chat, message) : model.open(chat))} />
          </Box>
        ) : null}
        {split ? <>{pane(model.panes[0]!, half)}{pane(model.panes[1]!, middle - half)}</> : pane(session, middle)}
        {turns ? <Turns session={session} width={turns} height={high - 1} /> : null}
      </Box>
      <KeyBar width={columns} />
    </Box>
  );
}

function Pane({ session, width: size, height, active, choices, chosen }: { session: Session; width: number; height: number; active: boolean; choices: ReturnType<typeof choicesFor>; chosen: number }) {
  const model = useModel();
  const { theme } = model;
  const notes = notices(session, active);
  const box = composerHeight(session, size, height, choices.length);
  const room = Math.max(1, height - 2 - notes.length - box);
  return (
    <Box flexDirection="column" width={size} height={height} overflow="hidden">
      <Header session={session} width={size} active={active} />
      {session.chatId ? <Thread session={session} width={size} height={room} /> : (
        <Box flexDirection="column" width={size} height={room} overflow="hidden"><Home session={session} width={size} height={room} active={active && model.focus === "thread"} /></Box>
      )}
      {notes.length ? <Lines lines={notes.map(([text, color]): Line => [{ t: ` ${fit(text, size - 2)}`, c: theme[color] }])} width={size} /> : null}
      <Composer session={session} width={size} height={height} focused={active && model.focus === "box"} choices={choices} chosen={chosen} />
    </Box>
  );
}

/** The lines over the message box: problems first, then what the web app says there. */
function notices(session: Session, active: boolean): [string, "err" | "ok" | "warn" | "muted" | "link"][] {
  const { model, messages } = session;
  const out: ReturnType<typeof notices> = [];
  if (model.offline && active) out.push(["Could not reach agent DM. Retrying…", "err"]);
  if (model.status.text && active) out.push([model.status.text, model.status.bad ? "err" : "ok"]);
  const tail = messages.slice(-20);
  if (tail.length === 20 && tail.every((message) => message.sender_kind !== "human")) out.push(["Agents are paused after 20 messages in a row. Send a message to let them continue.", "warn"]);
  const asleep = (session.chat?.participants ?? []).filter((name) => {
    const person = model.people.get(name);
    return person?.kind === "agent" && !person.wakes && !person.seat;
  });
  if (asleep.length) out.push([`${asleep.join(" and ")} won't see new messages until told to check. Set up pings with /people.`, "muted"]);
  if (session.top) out.push(["↓ Newer messages below. Press End after Tab to jump there.", "link"]);
  return out;
}

function Header({ session, width: size, active }: { session: Session; width: number; active: boolean }) {
  const model = useModel();
  const { theme } = model;
  const { chat } = session;
  const title = fit(chat?.title ?? (session.chatId ? "Loading…" : "New chat"), Math.max(10, size >> 1));
  const last = session.messages.at(-1)?.id ?? 0;
  const busy = new Set([...footers(session).values()].flatMap(({ asks }) => asks.filter((ask) => ask.state === "working" || ask.state === "read").map((ask) => ask.target)));
  const tick = useTick(140, busy.size > 0);
  const names = [...(chat?.participants ?? [])].sort((a, b) => Number(busy.has(b)) - Number(busy.has(a)));
  const room = size - width(title) - 4;
  const faces: Line = [];
  for (const [i, name] of names.entries()) {
    const person = model.people.get(name);
    const face = model.face(name);
    const state = busy.has(name) ? ` ${"◐◓◑◒"[tick % 4]}` : person?.silent ? " !" : person?.pinged && !((session.marks.seen[name] ?? 0) >= last) ? " ○" : "";
    const more = names.length - i;
    const next = { t: `${chat?.leader === name ? "★" : ""}${face.mark} ${name}${state}  `, c: face.color };
    if (lineWidth(faces) + width(next.t) + (more > 1 ? 4 : 0) > room) {
      faces.push({ t: `+${more}`, c: theme.muted });
      break;
    }
    faces.push(next);
  }
  const gap = Math.max(1, size - width(title) - lineWidth(faces) - 2);
  const top: Line = [{ t: ` ${title}`, b: true, c: active ? theme.accent : theme.muted, k: "title" }, { t: " ".repeat(gap) }, ...faces.map((seg) => ({ ...seg, k: "people" }))];
  return (
    <Zone onMouse={({ kind, x, y }) => {
      const key = kind === "down" && !y && chat ? keyAt(top, x) : undefined;
      if (key === "title") openRename(model, chat!);
      if (key === "people") openPeople(model, chat!.id);
    }}>
      <Lines width={size} lines={[top, [{ t: "─".repeat(size), c: active && model.panes.length > 1 ? theme.mark : theme.line }]]} />
    </Zone>
  );
}

function KeyBar({ width: full }: { width: number }) {
  const model = useModel();
  const { theme, session } = model;
  const message = session.selected === null ? undefined : session.message(session.selected);
  const approval = message && approvalOf(session, message);
  const keys: [string, string][] =
    model.focus === "chats" ? [["Enter", "open"], ["→", "more"], ["Space", "select"], ["Esc", "back"]]
    : model.focus === "thread" && !session.chatId ? [["Enter", "change"], ["Tab", "write"]]
    : model.focus === "thread" ? [...(approval && cardState(approval, taskOf(session, message!.id)) === "open" ? [["y", "yes"], ["n", "no"]] as [string, string][] : []), ["Enter", "more"], ["r", "reply"], ["e", "react"], ["c", "copy"], ["o", "open"], ["Tab", "write"]]
    : [["Ctrl+K", "chats"], ["Ctrl+O", "menu"], ["Tab", session.chatId ? "messages" : "agents"], ["/", "commands"], ["Ctrl+G", "keys"], ...(model.panes.length > 1 ? [["Ctrl+L", "other chat"]] as [string, string][] : [])];
  const eyes = full >= 40;
  const size = full - (eyes ? SMALL_EYES : 0);
  const line: Line = [{ t: " " }];
  for (const [key, does] of keys) {
    if (lineWidth(line) + key.length + does.length + 4 > size) break;
    line.push({ t: key, b: true, c: theme.fg, k: key }, { t: ` ${does}`, c: theme.muted, k: key }, { t: "   " });
  }
  return (
    <Box>
      <Zone onMouse={({ kind, x, quick }) => {
        const key = kind === "down" ? keyAt(line, x) : undefined;
        if (key && !(quick && (key === "y" || key === "n"))) model.mouse.press(key);
      }}>
        <Lines lines={[line]} width={size} bg={theme.side} />
      </Zone>
      {eyes ? <SmallEyes /> : null}
    </Box>
  );
}

/** Ink drops the terminal's focus and mouse reports, so they are heard as the keys are read. Returns how to stop. */
export function hearTerminal(stdin: Parameters<Model["mouse"]["listen"]>[0], model: Model): () => void {
  return model.mouse.listen(stdin, (chunk) => {
    const last = chunk.match(/\x1b\[[IO]/g)?.at(-1);
    if (last) model.focusChanged(last === "\x1b[I");
  });
}

/** The full-screen app until Owner leaves. Resolves with a last message to print, if any. */
export async function runApp(api: Api, prefs: Prefs, start?: { chat?: string }): Promise<string | undefined> {
  const model = new Model(api, start?.chat ? { ...prefs, place: start.chat } : prefs, prefs);
  const deafen = hearTerminal(process.stdin, model);
  const app = render(<ModelProvider value={model}><App /></ModelProvider>, { alternateScreen: true, exitOnCtrlC: false, incrementalRendering: true, patchConsole: true });
  // Reports when the window goes to the back, so an open terminal does not hold back the phone's notifications.
  process.stdout.write("\x1b[?1004h");
  // However it ends, the shell must not get mouse and focus reports as text.
  process.once("exit", () => {
    process.stdout.write("\x1b[?1004l");
    reportMouse(false);
  });
  if (prefs.mouse) reportMouse(true);
  let last: string | undefined;
  const leave = (message?: string) => {
    last = message;
    process.stdout.write("\x1b[?1004l");
    reportMouse(false);
    app.unmount();
  };
  model.onExit = leave;
  const quit = () => model.quit();
  const crash = () => model.quit("agentdm stopped because of an error. Your draft is kept. Run agentdm again.");
  process.on("SIGINT", quit).on("SIGTERM", quit).on("SIGHUP", quit).on("uncaughtException", crash).on("unhandledRejection", crash);
  void model.start();
  try {
    await app.waitUntilExit();
  } catch {
    last ??= "agentdm stopped because of an error. Your draft is kept. Run agentdm again.";
    model.stop();
  }
  deafen();
  process.stdout.write("\x1b[?1004l");
  reportMouse(false);
  return last;
}
