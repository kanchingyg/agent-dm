import { fit, type Line, lineWidth } from "../lines";
import type { Session } from "../session";
import { keyAt, type MouseEvent } from "../mouse";
import { messageKey } from "./actions";
import { Lines, useModel, Zone } from "./kit";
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
  const offset = session.offset;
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
    if ((key === "y" || key === "n") && quick) return; // a double click is not a yes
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

/** Owner's messages by title, for a wide window. The one being read is marked. */
export function Turns({ session, width: size, height }: { session: Session; width: number; height: number }) {
  const { theme } = useModel();
  const steps = turnsOf(session);
  const { lines, starts } = session.layout;
  const line = session.offset + height / 3;
  const atEnd = session.offset >= lines.length - height;
  const now = atEnd ? steps.length - 1 : steps.findLastIndex((step) => (starts.find((block) => block.id === step.id)?.from ?? 0) <= line);
  const room = height - 2;
  const first = Math.max(0, Math.min(now - (room >> 1), steps.length - room));
  return (
    <Zone onMouse={({ kind, y }) => {
      const step = steps[first + y - 2];
      if (kind === "down" && y >= 2 && step) void session.reveal(step.id);
    }}><Lines width={size} height={height} bg={theme.side}
      lines={[[{ t: " Your messages", c: theme.muted, b: true }], [], ...steps.slice(first, first + room).map((step, i): Line => [{ t: first + i === now ? " ━ " : " ─ ", c: first + i === now ? theme.accent : theme.line }, { t: fit(step.title, size - 4), c: first + i === now ? theme.fg : theme.muted }])]} /></Zone>
  );
}
