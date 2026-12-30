import { Box } from "ink";
import { fit, ground, type Line, lineWidth } from "../lines";
import type { Session } from "../session";
import { keyAt, type MouseEvent } from "../mouse";
import { approvalArmed, closeMenu, menuActions, messageKey } from "./actions";
import { type Item, Lines, List, useModel, Zone } from "./kit";
import { layoutOf, turnsOf } from "./message";

/** The open chat. It keeps its last layout on the session, where the keys read it to scroll. */
export function Thread({ session, width: size, height }: { session: Session; width: number; height: number }) {
  const { theme } = useModel();
  session.layout = layoutOf(session, size - 1, height);
  const { lines } = session.layout;
  if (!lines.length) {
    const text = session.loaded ? "No messages yet. Write one, then ask each agent to check its inbox." : "Loading…";
    return <Lines lines={[[], [{ t: `  ${fit(text, size - 3)}`, c: theme.muted }]]} width={size} height={height} />;
  }
  // An open menu is drawn under its message, so the view moves down to the line under its cursor.
  const menu = session.actionMenu;
  const under = menu && session.layout.starts.find((start) => start.id === menu.messageId);
  const cursor = under ? under.to - 2 - menuActions(session).length + menu.pick : 0;
  const offset = under ? Math.min(Math.max(session.offset, under.to - height), Math.max(0, cursor - 1)) : session.offset;
  const last = Math.max(0, lines.length - height);
  const thumb = last ? Math.max(1, Math.round((height * height) / lines.length)) : 0;
  const from = last ? Math.round((offset / last) * (height - thumb)) : 0;
  const shown = lines.slice(offset, offset + height);
  // A short chat sits at the bottom, next to the box, as chats do.
  const above = height - shown.length;
  const onMouse = ({ kind, x, y, by, quick }: MouseEvent) => {
    if (kind === "wheel") return session.scroll(by * 3);
    const line = offset + y - above;
    const block = session.layout.starts.find((start) => line >= start.from && line < start.to);
    if (kind !== "down" || !block) return;
    const { model } = session;
    const again = session.selected === block.id && model.focus === "thread";
    model.active = Math.max(0, model.panes.indexOf(session));
    model.focus = "thread";
    session.selected = block.id;
    model.changed();
    const key = keyAt(lines[line], x);
    const pending = session.approvalArmed;
    const armedHere = (key === "y" || key === "n") && pending?.messageId === block.id && pending.choice === key && approvalArmed(session, block.id, key);
    if ((key === "y" || key === "n") && quick && (!armedHere || Date.now() - pending!.at < 400)) return; // a double click is not a yes
    if (session.actionMenu && (!key || session.actionMenu.messageId !== block.id)) return closeMenu(session);
    if (key) messageKey(session, key, {});
    else if (again) messageKey(session, "", { return: true });
  };
  return (
    <Zone onMouse={onMouse}><Lines width={size} height={height}
      lines={Array.from({ length: height }, (_, i): Line => {
        const line = shown[i - above] ?? [];
        if (!thumb || i < from || i >= from + thumb) return line;
        return [...line, { t: " ".repeat(Math.max(0, size - 1 - lineWidth(line))) }, { t: "▐", c: theme.line }];
      })} /></Zone>
  );
}

/** Owner's messages by title, to jump to one. The cursor starts at the one being read. */
export function TurnList({ session, onPick, ...size }: { session: Session; width: number; height: number; bg?: string; active?: boolean; onPick?: () => void }) {
  const steps = turnsOf(session);
  const { lines, starts, height } = session.layout;
  const line = session.offset + height / 3;
  const now = session.offset >= lines.length - height ? steps.length - 1 : steps.findLastIndex((step) => (starts.find((block) => block.id === step.id)?.from ?? 0) <= line);
  const older: Item[] = session.noOlder || !session.loaded ? [] : [{ id: "older", title: "Earlier…" }];
  return (
    <List {...size} start={Math.max(0, now) + older.length} empty="You have not written here yet."
      items={[...older, ...steps.map((step) => ({ id: String(step.id), title: step.title }))]}
      onPick={(item) => {
        if (item.id === "older") return void session.older();
        onPick?.();
        void session.reveal(Number(item.id));
      }} />
  );
}

/** The same list as a panel at the right. Ctrl+T opens and closes it. */
export function Turns({ session, width: size, height }: { session: Session; width: number; height: number }) {
  const { theme } = useModel();
  return (
    <Box flexDirection="column" width={size} height={height} backgroundColor={ground(theme.side)}>
      <Lines width={size} bg={theme.side} lines={[[{ t: " Your messages", c: theme.accent, b: true }], [{ t: "─".repeat(size), c: theme.line }]]} />
      <TurnList session={session} width={size} height={height - 2} bg={theme.side} />
    </Box>
  );
}
