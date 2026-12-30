import { copy } from "../mac/system";
import { Box, useWindowSize } from "ink";
import { useState } from "react";
import { attach, pasteImage, pathsIn, removeShot } from "../mac/media";
import type { Model } from "../model";
import { openFolder } from "../screens/folder";
import { openSize } from "../screens/context";
import { openPeople } from "../screens/people";
import { downloadChat, openCompact, openContext, openMemory, openRename, openTranscript } from "../screens/room";
import { openRules } from "../screens/rules";
import { openSessions } from "../screens/sessions";
import { openShot } from "../screens/image";
import { openVoiceKey, toggleDictation } from "../screens/voice";
import type { Session } from "../session";
import { forgetKey } from "../keychain";
import { fit, type Line, width } from "../lines";
import { reportMouse } from "../mouse";
import { glow } from "../motion";
import { forgetPrefs } from "../store";
import type { Chat } from "../types";
import { confirm, Lines, List, Screen, useKeys, useModel, Zone } from "./kit";
import { undoCompaction } from "./actions";
import { openChats } from "./chats";
import { openHelp } from "./help";
import { TurnList } from "./thread";

export type Command = {
  name: string;
  about: string;
  /** Shown beside the command. */
  key?: string;
  /** Only with a chat open. */
  chat?: boolean;
  run: (session: Session, argument: string) => unknown;
};

const withChat = (run: (model: Model, chat: Chat) => unknown) => (session: Session) => session.chat && run(session.model, session.chat);

export function deleteChats(model: Model, chats: Chat[]): void {
  const what = chats.length === 1 ? `"${chats[0]!.title}"` : `${chats.length} chats`;
  confirm(model, `Delete ${what}? Its messages are erased for good.`, `Yes, delete ${what}`, () => model.change(chats.map((chat) => chat.id), (id) => model.api.deleteChat(id), true));
}
export const setChat = (model: Model, chat: Chat, change: Partial<Pick<Chat, "pinned" | "archived">>): Promise<void> => model.change([chat.id], (id) => model.api.updateChat(id, change));

/** The panel where it fits, else a screen. */
function openTurns(session: Session): void {
  const { model } = session;
  if (!model.turnsFit) return model.push(<Screen title="Your messages" keys="↑↓ Enter">{(size) => <TurnList {...size} session={session} onPick={() => model.pop()} />}</Screen>);
  model.focus = model.focus === "turns" ? "box" : "turns";
  model.changed();
}

function openDrafts(session: Session): void {
  session.model.push(<Attached session={session} />);
}
function Attached({ session }: { session: Session }) {
  const model = useModel();
  return (
    <Screen title="Attached to this message" keys="Enter mark up an image · x remove">
      {(size) => (
        <List {...size} empty="Nothing attached. Drag a file into this window, press Ctrl+V for a copied image, or write /attach and a path."
          items={[...session.shots.map((shot, i) => ({ id: `s${i}`, title: shot.name || `Image ${i + 1}`, note: shot.marks?.length ? `${shot.marks.length} marks` : "Image" })), ...session.notes.map((note, i) => ({ id: `n${i}`, title: note.name, note: "Markdown file" }))]}
          onPick={(item) => {
            if (item.id[0] === "s") openShot(session, session.shots[Number(item.id.slice(1))]!);
          }}
          onKey={(input, key, item) => {
            if (!item || !(input === "x" || key.backspace || key.delete)) return;
            const at = Number(item.id.slice(1));
            if (item.id[0] === "s") return removeShot(session, session.shots[at]!);
            session.notes = session.notes.filter((_, i) => i !== at);
            session.keepDraft();
            model.changed();
          }} />
      )}
    </Screen>
  );
}

export function logOut(model: Model): void {
  confirm(model, "Log out? Drafts on this computer are erased. Your chats stay on the server.", "Yes, log out", () => {
    model.stop();
    forgetKey();
    forgetPrefs();
    model.onExit("Logged out.");
  });
}

/** Everything the app can do, for the menu and for a / in the message box. None of them answers a card: that takes selecting it. */
export const COMMANDS: Command[] = [
  { name: "chats", about: "Choose or search a chat", key: "Ctrl+K", run: ({ model }) => openChats(model) },
  { name: "new", about: "Start a new chat", key: "Ctrl+N", run: ({ model }) => model.open(null) },
  { name: "search", about: "Find words in every chat", run: ({ model }, words) => openChats(model, words) },
  { name: "attach", about: "Add images or Markdown files by path", run: (session, path) => {
    const paths = path && pathsIn(path);
    if (paths) return attach(session, paths);
    if (path) return session.model.say("No file is there. Drag it into this window instead.", true);
    openDrafts(session);
  } },
  { name: "paste", about: "Add the image you copied", key: process.platform === "win32" ? "Alt+V" : "Ctrl+V", run: (session) => pasteImage(session) },
  { name: "attached", about: "Mark up or remove what is attached", key: "Ctrl+Y", run: openDrafts },
  { name: "dictate", about: "Speak instead of typing", key: "Ctrl+R", run: (session) => toggleDictation(session) },
  { name: "voice-key", about: "Add or change the dictation key", run: ({ model }) => openVoiceKey(model) },
  { name: "turns", about: "Your messages", key: "Ctrl+T", chat: true, run: openTurns },
  { name: "people", about: "People, areas and leader", chat: true, run: withChat((model, chat) => openPeople(model, chat.id)) },
  { name: "folder", about: "Shared files", key: "Ctrl+F", chat: true, run: withChat(openFolder) },
  { name: "memory", about: "Summary, decisions and facts", chat: true, run: withChat(openMemory) },
  { name: "context", about: "Token use", key: "Ctrl+X", chat: true, run: openSize },
  { name: "compact", about: "Summarise older messages", chat: true, run: openCompact },
  { name: "summary", about: "Go to the last summary", chat: true, run: (session) => {
    const last = session.marks.compactions.at(-1);
    if (last) return session.showSummary(last);
    session.model.say("There is no summary yet. /compact makes one.", true);
  } },
  { name: "undo-compact", about: "Undo the last summary", chat: true, run: (session) => {
    const last = session.marks.compactions.at(-1);
    if (last) undoCompaction(session, last);
    else session.model.say("There is no summary to undo.", true);
  } },
  { name: "brief", about: "Context agents read", chat: true, run: withChat(openContext) },
  { name: "transcript", about: "Read the whole chat", chat: true, run: withChat(openTranscript) },
  { name: "save", about: "Download as Markdown", chat: true, run: withChat(downloadChat) },
  { name: "rename", about: "Rename", chat: true, run: withChat(openRename) },
  { name: "pin", about: "Pin or unpin", chat: true, run: withChat((model, chat) => setChat(model, chat, { pinned: !chat.pinned })) },
  { name: "archive", about: "Archive or unarchive", chat: true, run: withChat((model, chat) => setChat(model, chat, { archived: !chat.archived })) },
  { name: "delete", about: "Delete for good", chat: true, run: withChat((model, chat) => deleteChats(model, [chat])) },
  { name: "side", about: "Open another chat beside this one", run: ({ model }) => openChats(model, "", true) },
  { name: "close-side", about: "Stop showing this chat beside the others", run: ({ model }) => model.closePane() },
  { name: "participants", about: "All participants, keys and pings", run: ({ model }) => openPeople(model, null) },
  { name: "rules", about: "Agent rules and auto-approve", run: ({ model }) => openRules(model) },
  { name: "sessions", about: "Your coding sessions", run: ({ model }) => openSessions(model) },
  { name: "alerts", about: "Notices on this computer, on or off", run: ({ model }) => {
    model.set({ alerts: !model.prefs.alerts });
    model.say(model.prefs.alerts ? "On. You get a notice when an agent writes and this window is not in front." : "Notices off.");
  } },
  { name: "theme", about: "Light or dark", run: ({ model }) => model.set({ theme: model.mode === "dark" ? "light" : "dark" }) },
  { name: "motion", about: "Animations, on or off", run: ({ model }) => model.set({ motion: !model.prefs.motion }) },
  { name: "mouse", about: "Clicking, on or off", run: ({ model }) => {
    model.set({ mouse: !model.prefs.mouse });
    reportMouse(model.prefs.mouse);
    model.say(model.prefs.mouse ? "Clicking is on. To select text, hold Fn while you drag (Option in iTerm)." : "Clicking is off, so dragging selects text.");
  } },
  { name: "sidebar", about: "Show or hide the chat list", run: ({ model }) => model.set({ sidebar: !model.prefs.sidebar }) },
  { name: "copy-chat", about: "Copy the chat's id", chat: true, run: withChat((model, chat) => {
    copy(chat.id);
    model.say("Copied the chat's id.");
  }) },
  { name: "help", about: "Every key", key: "Ctrl+G", run: ({ model }) => openHelp(model) },
  { name: "logout", about: "Forget the key on this computer", run: ({ model }) => logOut(model) },
  { name: "quit", about: "Leave", key: "Ctrl+C", run: ({ model }) => model.quit() },
];
export const commandsFor = (session: Session): Command[] => COMMANDS.filter((command) => !command.chat || session.chat).filter((command) => command.name !== "close-side" || session.model.panes.length > 1);

export function openMenu(session: Session): void {
  session.model.push(<Menu session={session} />);
}
/** Each part of the menu, and its commands under a heading when there are many. What no part names goes to System. */
const SECTIONS: [string, Record<string, string[]>][] = [
  ["Chats", { "": ["chats", "new", "search", "side", "close-side"] }],
  ["This chat", {
    Read: ["turns", "transcript", "folder", "memory"],
    Agents: ["people", "brief"],
    Summaries: ["context", "compact", "summary", "undo-compact"],
    Chat: ["rename", "pin", "save", "copy-chat", "archive", "delete"],
  }],
  ["Message", { "": ["attach", "paste", "attached", "dictate", "voice-key"] }],
  ["Agents", { "": ["participants", "rules", "sessions"] }],
];
/** A console's menu: the parts of the app on the left, what each can do on the right. */
function Menu({ session }: { session: Session }) {
  const model = useModel();
  const { theme } = model;
  const commands = commandsFor(session);
  const named = new Set(SECTIONS.flatMap(([, groups]) => Object.values(groups).flat()));
  const sections = [
    ...SECTIONS.map(([title, groups]) => ({ title, commands: Object.entries(groups).flatMap(([group, names]) => names.flatMap((name) => commands.filter((command) => command.name === name).map((command) => ({ ...command, group })))) })),
    { title: "System", commands: commands.filter((command) => !named.has(command.name)).map((command) => ({ ...command, group: "" })) },
  ].filter((section) => section.commands.length);
  const { rows: high } = useWindowSize();
  const [at, setAt] = useState(0);
  const move = (by: number) => setAt((now) => (now + by + sections.length) % sections.length);
  useKeys((_, key) => {
    if (key.leftArrow || (key.tab && key.shift)) move(-1);
    else if (key.rightArrow || key.tab) move(1);
  });
  const { title, commands: shown } = sections[at]!;
  return (
    <Screen title="Menu" again="o" still={high < 39 /* the towers would be behind the longest list */} keys="←→ part · ↑↓ item · Enter choose">
      {(size) => {
        const beside = size.width >= 64;
        const column = beside ? 20 : size.width;
        const wide = size.width - (beside ? column + 2 : 0);
        const tabs = sections.map((section, i): Line => [{ t: `${i === at ? "◉" : "○"} ${section.title} `, b: i === at, c: i === at ? theme.accent : theme.fg }]);
        const across = tabs.map((tab, i) => (size.width < 56 && i !== at ? [{ ...tab[0]!, t: `○ ${sections[i]!.title.slice(0, 3)} ` }] : tab));
        const rows: Line[] = beside ? tabs.flatMap((tab, i): Line[] => [[], i === at ? glow([{ t: " " }, ...tab], column, theme, theme.bg) : [{ t: " " }, ...tab]]) : [across.flat(), []];
        const head: Line[] = beside ? [[], [{ t: fit(title === "This chat" ? (session.chat?.title ?? title) : title, wide), b: true, c: theme.link }], []] : [];
        return (
          <Box flexDirection={beside ? "row" : "column"}>
            <Zone width={column} marginRight={beside ? 2 : 0} onMouse={({ kind, x, y, by }) => {
              if (kind === "wheel") return move(by);
              if (kind !== "down") return;
              let end = 0;
              const hit = beside ? (y - 1) >> 1 : y ? -1 : across.findIndex((tab) => x < (end += width(tab[0]!.t)));
              if (hit >= 0 && hit < sections.length) setAt(hit);
            }}>
              <Lines lines={rows} width={column} />
            </Zone>
            <Box flexDirection="column" width={wide}>
              {head.length ? <Lines lines={head} width={wide} /> : null}
              <List key={title} table width={wide} height={size.height - (beside ? head.length : 2)}
                items={shown.map((command) => ({ id: command.name, title: command.about, note: command.key ?? `/${command.name}`, group: command.group, color: command.name === "delete" ? theme.err : undefined }))}
                onPick={(item) => {
                  model.pop();
                  commands.find((command) => command.name === item.id)!.run(session, "");
                }} />
            </Box>
          </Box>
        );
      }}
    </Screen>
  );
}
