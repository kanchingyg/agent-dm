import { copy } from "../mac/system";
import { attach, pasteImage, pathsIn, removeShot } from "../mac/media";
import type { Model } from "../model";
import { openFolder } from "../screens/folder";
import { openPeople } from "../screens/people";
import { downloadChat, openContext, openMemory, openRename, openTranscript } from "../screens/room";
import { openRules } from "../screens/rules";
import { openSessions } from "../screens/sessions";
import { openShot } from "../screens/image";
import { toggleDictation } from "../screens/voice";
import type { Session } from "../session";
import { forgetKey } from "../keychain";
import { forgetPrefs } from "../store";
import type { Chat } from "../types";
import { confirm, List, Screen, useModel } from "./kit";
import { openChats } from "./chats";
import { openHelp } from "./help";
import { turnsOf } from "./message";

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

function openTurns(session: Session): void {
  session.model.push(<TurnList session={session} />);
}
function TurnList({ session }: { session: Session }) {
  const model = useModel();
  const steps = turnsOf(session);
  return (
    <Screen title="Your messages" keys="↑↓ Enter">
      {(size) => (
        <List {...size} empty="You have not written here yet."
          items={[...(session.noOlder || !session.loaded ? [] : [{ id: "older", title: "Earlier…" }]), ...steps.map((step) => ({ id: String(step.id), title: step.title }))]}
          onPick={(item) => {
            if (item.id === "older") return void session.older();
            model.pop();
            void session.reveal(Number(item.id));
          }} />
      )}
    </Screen>
  );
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
  { name: "paste", about: "Add the image you copied", key: "Ctrl+V", run: (session) => pasteImage(session) },
  { name: "attached", about: "Mark up or remove what is attached", key: "Ctrl+B", run: openDrafts },
  { name: "dictate", about: "Speak instead of typing", key: "Ctrl+R", run: (session) => toggleDictation(session) },
  { name: "turns", about: "Jump to one of your messages", key: "Ctrl+T", chat: true, run: openTurns },
  { name: "people", about: "Add people, set areas, choose a leader, invite a session", chat: true, run: withChat((model, chat) => openPeople(model, chat.id)) },
  { name: "folder", about: "This chat's shared Markdown files", key: "Ctrl+F", chat: true, run: withChat(openFolder) },
  { name: "memory", about: "Summary, decisions and facts", chat: true, run: withChat(openMemory) },
  { name: "context", about: "What agents see when they wake", chat: true, run: withChat(openContext) },
  { name: "transcript", about: "Read the whole chat", chat: true, run: withChat(openTranscript) },
  { name: "save", about: "Download the chat as Markdown", chat: true, run: withChat(downloadChat) },
  { name: "rename", about: "Change this chat's name", chat: true, run: withChat(openRename) },
  { name: "pin", about: "Pin or unpin this chat", chat: true, run: withChat((model, chat) => setChat(model, chat, { pinned: !chat.pinned })) },
  { name: "archive", about: "Archive or unarchive this chat", chat: true, run: withChat((model, chat) => setChat(model, chat, { archived: !chat.archived })) },
  { name: "delete", about: "Delete this chat for good", chat: true, run: withChat((model, chat) => deleteChats(model, [chat])) },
  { name: "side", about: "Open a second chat beside this one", run: ({ model }) => openChats(model, "", true) },
  { name: "close-side", about: "Close the second chat", run: ({ model }) => model.closeSide() },
  { name: "participants", about: "All participants, keys and pings", run: ({ model }) => openPeople(model, null) },
  { name: "rules", about: "Agent rules and auto-approve", run: ({ model }) => openRules(model) },
  { name: "sessions", about: "Your coding sessions", run: ({ model }) => openSessions(model) },
  { name: "alerts", about: "Notices on this computer, on or off", run: ({ model }) => {
    model.set({ alerts: !model.prefs.alerts });
    model.say(model.prefs.alerts ? "On. You get a notice when an agent writes and this window is not in front." : "Notices off.");
  } },
  { name: "theme", about: "Light or dark", run: ({ model }) => model.set({ theme: model.mode === "dark" ? "light" : "dark" }) },
  { name: "sidebar", about: "Show or hide the chat list", run: ({ model }) => model.set({ sidebar: !model.prefs.sidebar }) },
  { name: "copy-chat", about: "Copy this chat's id", chat: true, run: withChat((model, chat) => {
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
function Menu({ session }: { session: Session }) {
  const model = useModel();
  const commands = commandsFor(session);
  return (
    <Screen title="Menu" keys="↑↓ Enter">
      {(size) => (
        <List {...size}
          items={commands.map((command) => ({ id: command.name, title: command.about, note: command.key ?? `/${command.name}`, group: command.chat ? `This chat: ${session.chat?.title ?? ""}` : undefined })).sort((a, b) => Number(!a.group) - Number(!b.group)).map((item) => ({ ...item, group: item.group ?? "The app" }))}
          onPick={(item) => {
            model.pop();
            commands.find((command) => command.name === item.id)!.run(session, "");
          }} />
      )}
    </Screen>
  );
}
