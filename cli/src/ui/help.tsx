import type { Line } from "../lines";
import type { Model } from "../model";
import { Screen, Scroll, useModel } from "./kit";

/** The only list of keys. The README's table is checked against it. */
export const KEYS: [string, [string, string][]][] = [
  ["Anywhere", [["Ctrl+K", "Choose or search a chat"], ["Ctrl+O", "Menu: everything the app can do"], ["Ctrl+N", "New chat"], ["Ctrl+T", "Show or hide your messages, to jump to one. Esc or Tab closes it too"], ["Ctrl+X", "Tokens a new session reads, and the next summary"], ["Ctrl+F", "The chat's folder"], ["Ctrl+L", "Next open chat, when /side opened more than one"], ["Option+1 to 9", "Go to that open chat. While you write, 1 to 3 type | @ # instead: press Esc and then the number"], ["Ctrl+G", "These keys"], ["Ctrl+C", "Leave. Your draft is kept"], ["Click", "Any button, chat, message or menu item"], ["Fn+drag (Option in iTerm)", "Select text with the mouse"]]],
  ["Message box", [["Enter", "Send, or a new line if you turned that off in Rules"], ["Ctrl+J, Option+Enter", "New line. Shift+Enter too, if your terminal sends it"], ["Ctrl+S", "Send, always"], ["@", "Name someone"], ["/", "Commands"], ["Tab in a list of commands", "Write the command, to add to it. Enter runs it"], ["Ctrl+R", "Dictate; again to stop"], [process.platform === "win32" ? "Alt+V" : "Ctrl+V", "Add the image you copied"], ["Ctrl+Y", "Mark up or remove what is attached"], ["Drag a file here", "Attach it"], ["↑ on the first line, Page Up", "Scroll"], ["End", "Newest message, with the caret at the end"], ["Ctrl+A, Ctrl+E", "Start or end of the line"], ["Option+← →", "Move by word"], ["Ctrl+W, Ctrl+U", "Erase the word before, or back to the start of the line"], ["Tab or Esc", "Go to the messages"]]],
  ["Messages", [["↑ ↓, k j", "Select"], ["1 to 9", "Go to that open chat"], ["Page Up, Page Down", "Scroll"], ["Home, g", "Oldest message loaded"], ["Enter", "Everything you can do with it"], ["r e c", "Reply, react, copy"], ["o", "Open its images, files and links"], ["Space", "Show all of a long message"], ["y or n, twice", "Answer the selected card"], ["a", "Ask again: someone who has not answered, or a card you refused or let expire"], ["t x", "Try a task's step again, or stop the task"], ["v u", "Show the summary under a message, or undo it"], ["End, G", "Newest message"], ["/ ?", "Write a command, see these keys"], ["Tab or Esc", "Back to the message box"]]],
  ["Chat list", [["Type", "Search chats and messages"], ["Enter", "Open"], ["→", "Rename, pin, archive, delete, open beside"], ["Space", "Select several, with nothing typed"], ["Esc", "Clear the selection, then the search, then leave"]]],
];

export function openHelp(model: Model): void {
  model.push(<Help />);
}
function Help() {
  const { theme } = useModel();
  return (
    <Screen title="Keys" again="g" keys="↑↓" still>
      {(size) => <Scroll {...size} make={(room) => KEYS.flatMap(([title, keys]): Line[] => [[{ t: title, b: true }], ...keys.flatMap(([key, does]): Line[] => (room > 60 ? [[{ t: `  ${key.padEnd(30)}`, c: theme.link }, { t: does }]] : [[{ t: `  ${key}`, c: theme.link }], [{ t: `    ${does}`, c: theme.muted }]])), []])} />}
    </Screen>
  );
}
