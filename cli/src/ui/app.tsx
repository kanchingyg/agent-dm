import { Box, render, useWindowSize } from "ink";
import { useEffect, useState } from "react";
import type { Api } from "../api";
import { insert, newLine, OPTION, press, rowOf, rows } from "../edit";
import { fit, ground, type Line, lineWidth, width } from "../lines";
import { attach, pasteImage, pathsIn } from "../mac/media";
import { Model } from "../model";
import { toggleDictation } from "../screens/voice";
import type { Session } from "../session";
import type { Prefs } from "../store";
import { approvalArmed as armedConfirm, closeMenu, messageKey } from "./actions";
import { ChatList, openChats } from "./chats";
import { openHelp } from "./help";
import { COMMANDS, commandsFor, openMenu } from "./commands";
import { choicesFor, Composer, composerHeight, runCommand } from "./composer";
import { SMALL_EYES, SmallEyes } from "./eyes";
import { Home } from "./home";
import { keyAt, reportMouse } from "../mouse";
import { tokens } from "../screens/context";
import { ago } from "../time";
import { openRename } from "../screens/room";
import { openPeople } from "../screens/people";
import { ActiveContext, Lines, ModelProvider, useKeys, useModel, usePasted, useTick, Zone } from "./kit";
import { approvalOf, cardState, footers, taskOf } from "./message";
import { Thread, Turns } from "./thread";

const SIDE = 26;
const TURNS = 30;
const PANE = 40;

/** Which open chats fit side by side: `shown` of them, starting at `from`, always with the active one. `turns` is the room for the panel Ctrl+T opens. The chat list is always one key away: Ctrl+K moves to it or opens it as a screen. */
export function mask(columns: number, panes: number, sidebar: boolean, active = 0): { side: number; turns: number; from: number; shown: number } {
  const side = sidebar && columns >= 100 ? SIDE : 0;
  const shown = Math.max(1, Math.min(panes, Math.floor((columns - side) / PANE)));
  // By pages, so moving between chats already on screen does not slide them.
  const from = Math.min(Math.floor(active / shown) * shown, panes - shown);
  return { side, from, shown, turns: shown === 1 && columns >= 100 ? TURNS : 0 };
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
  const { side, turns: room, from, shown } = mask(columns, model.panes.length, model.prefs.sidebar, model.active);
  useEffect(() => model.show(from, shown), [model.panes, from, shown]);
  model.turnsFit = room > 0 && !!session.chatId;
  if (model.focus === "turns" && !model.turnsFit) model.focus = "box";
  const turns = model.focus === "turns" ? room : 0;
  if (model.focus === "chats" && !side) model.focus = "box"; // the column went away in a resize
  const middle = columns - side - turns;
  const widthOf = (i: number) => Math.floor((middle * (i + 1)) / shown) - Math.floor((middle * i) / shown);
  const [chosen, setChosen] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const choices = model.focus === "box" && dismissed !== session.box.text ? choicesFor(model, session) : [];
  const pick = Math.min(chosen, Math.max(0, choices.length - 1));
  const boxWidth = widthOf(model.active - from) - 6;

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
      if (input === "l") return model.panes.length > 1 ? model.switchPane() : model.say("Only one chat is open. /side opens another beside it.");
      if (input === "s") return submit();
      if (input === "v") return void pasteImage(session);
      if (input === "r") return void toggleDictation(session);
      const letter = input === "b" ? "Y" : input.toUpperCase(); // Ctrl+B was the key for attachments, but tmux keeps it
      const command = commandsFor(session).find((one) => one.key === `Ctrl+${letter}`);
      if (command) return void command.run(session, "");
    }
    if (key.meta && input === "v" && process.platform === "win32") return void pasteImage(session); // Windows Terminal keeps Ctrl+V
    if (/^[1-9]$/.test(input) && !key.ctrl) {
      const typing = model.focus === "box" || model.focus === "chats" || !session.chatId;
      if (key.meta ? !typing || !Object.hasOwn(OPTION, input) : !typing && model.focus === "thread") {
        const pane = model.panes[Number(input) - 1];
        if (!pane) return model.say(`There is no open chat ${input}. /side opens another.`);
        session.selected = null;
        return void model.open(pane.chatId);
      }
    }
    if (model.focus === "chats") return; // these lists read their own keys
    if (model.focus === "turns") {
      if (!key.escape && !key.tab) return;
      model.focus = "box";
      return model.changed();
    }
    const page = Math.max(1, session.layout.height - 2);
    if (key.pageUp) return session.scroll(-page);
    if (key.pageDown) return session.scroll(page);
    const pending = session.approvalArmed;
    if ((input === "y" || input === "n") && pending?.choice === input && !key.ctrl && !key.meta && armedConfirm(session, pending.messageId, input)) {
      const message = session.message(pending.messageId);
      if (message) {
        session.selected = pending.messageId;
        if (model.focus !== "thread") {
          model.focus = "thread";
          model.changed();
        }
        return messageKey(session, input, key);
      }
    }
    if (model.focus === "thread") {
      if (key.escape || key.tab) {
        if (session.actionMenu) return closeMenu(session);
        model.focus = "box";
        session.selected = null;
        return model.changed();
      }
      if (input === "?") return openHelp(model);
      if (input === "/" && !session.box.text) {
        model.focus = "box";
        session.selected = null;
        return session.setBox(insert(session.box, "/"));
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
      if (key.tab || (key.return && !key.meta && !key.shift)) {
        setChosen(0);
        const { run, complete = run } = choices[pick]!;
        return key.tab ? complete() : run();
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
    if (key.end && session.top && session.box.at === session.box.text.length) return session.toEnd();
    const next = press(session.box, input, key, boxWidth - 1);
    if (!next) return;
    setChosen(0);
    if (next.text.length <= 20_000) session.setBox(next);
  });
  usePasted((text) => {
    if (model.focus === "chats" || model.focus === "turns" || (model.focus === "thread" && !session.chatId)) return;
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
        {model.panes.slice(from, from + shown).map((one, i) => pane(one, widthOf(i)))}
        {turns ? <Turns key={`turns ${session.chatId}`} session={session} width={turns} height={high - 1} /> : null}
      </Box>
      <KeyBar width={columns} />
    </Box>
  );
}

function Pane({ session, width: size, height, active, choices, chosen }: { session: Session; width: number; height: number; active: boolean; choices: ReturnType<typeof choicesFor>; chosen: number }) {
  const model = useModel();
  const { theme } = model;
  const tick = useTick(140, !!session.marks.compacting);
  const notes = notices(session, active, tick);
  const box = composerHeight(session, size, height, choices.length);
  const room = Math.max(1, height - 2 - notes.length - box);
  return (
    <Box flexDirection="column" width={size} height={height} overflow="hidden">
      <Header session={session} width={size} active={active} />
      {session.chatId ? <Thread session={session} width={size} height={room} /> : (
        <Box flexDirection="column" width={size} height={room} overflow="hidden"><Home session={session} width={size} height={room} active={active && model.focus === "thread"} /></Box>
      )}
      {notes.length ? (
        <Zone onMouse={({ kind, y }) => kind === "down" && notes[y]?.[2]?.()}>
          <Lines lines={notes.map(([text, color]): Line => [{ t: ` ${fit(text, size - 2)}`, c: theme[color] }])} width={size} />
        </Zone>
      ) : null}
      <Composer session={session} width={size} height={height} focused={active && model.focus === "box"} choices={choices} chosen={chosen} />
    </Box>
  );
}

/** The lines over the message box: problems first, then what the web app says there. The last part is what a click does. */
function notices(session: Session, active: boolean, tick: number): [string, "err" | "ok" | "warn" | "muted" | "link", (() => unknown)?][] {
  const { model, messages } = session;
  const out: ReturnType<typeof notices> = [];
  if (model.offline && active) out.push(["Could not reach agent DM. Retrying…", "err"]);
  if (model.status.text && active) out.push([model.status.text, model.status.bad ? "err" : "ok"]);
  const { marks: { compacting }, finished, size } = session;
  if (compacting) {
    const late = Date.now() - Date.parse(compacting.at) > 10 * 60_000;
    out.push(late ? [`! The summary asked for ${ago(compacting.at)} is not finished. /compact asks again, and lets you choose another agent.`, "warn"]
      : [`${"◐◓◑◒"[tick % 4]} ${compacting.who ? `${compacting.who} is summarising` : "Waiting for an agent to summarise"} up to message ${compacting.upto_id} · asked ${ago(compacting.at)}`, "link"]);
  } else if (finished) {
    const { compaction, before } = finished;
    const less = before && size && size.total < before ? ` ${tokens(before)} → ${tokens(size.total)}.` : "";
    out.push([`✓ ${compaction.by} summarised messages ${compaction.from_id} to ${compaction.upto_id}.${less} /summary shows it, /undo-compact undoes it.`, "ok", () => session.showSummary(compaction)]);
  }
  const tail = messages.slice(-20);
  if (tail.length === 20 && tail.every((message) => message.sender_kind !== "human")) out.push(["Agents are paused after 20 messages in a row. Send a message to let them continue.", "warn"]);
  const asleep = (session.chat?.participants ?? []).filter((name) => {
    const person = model.people.get(name);
    return person?.kind === "agent" && !person.wakes && !person.seat;
  });
  if (asleep.length) out.push([`${asleep.join(" and ")} won't see new messages until told to check. Set up pings with /people.`, "muted"]);
  if (session.top) out.push(["↓ Newer messages below. End jumps there.", "link", () => session.toEnd()]);
  return out;
}

function Header({ session, width: size, active }: { session: Session; width: number; active: boolean }) {
  const model = useModel();
  const { theme } = model;
  const { chat } = session;
  const number = model.panes.length > 1 ? `${model.panes.indexOf(session) + 1}/${model.panes.length} ` : "";
  const title = fit(number + (chat?.title ?? (session.chatId ? "Loading…" : "New chat")), Math.max(10, size >> 1));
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
    : model.focus === "turns" ? [["Enter", "go to it"], ["Ctrl+T", "close"]]
    : model.focus === "thread" && !session.chatId ? [["Enter", "change"], ["Tab", "write"]]
    : model.focus === "thread" ? [...(approval && cardState(approval, taskOf(session, message!.id)) === "open" ? [["y", "yes"], ["n", "no"]] as [string, string][] : []), ["Enter", "more"], ["r", "reply"], ["e", "react"], ["c", "copy"], ["o", "open"], ["Tab", "write"]]
    : [["Ctrl+K", "chats"], ["Ctrl+O", "menu"], ["Tab", session.chatId ? "messages" : "agents"], ...(session.chatId ? [["Ctrl+T", "your messages"], ["Ctrl+X", "context"]] as [string, string][] : []), ["/", "commands"], ["Ctrl+G", "keys"], ...(model.panes.length > 1 ? [["Ctrl+L", "next chat"]] as [string, string][] : [])];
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
export async function runApp(api: Api, prefs: Prefs, start: string[] = []): Promise<string | undefined> {
  const [place, ...side] = start;
  const model = new Model(api, place ? { ...prefs, place, side: side.length ? side : prefs.side } : prefs, prefs);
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
