import { Box } from "ink";
import { useEffect, useState } from "react";
import { edit, press } from "../edit";
import type { Line } from "../lines";
import type { Session } from "../session";
import { LOGO, LOGO_SMALL } from "../theme";
import { when } from "../time";
import { boxLines, type Item, Lines, List, useModel, usePasted } from "./kit";

const RAMP = "░▒▓█";
/** The DM wordmark with the web app's wave for a moment, then still. */
export function Logo({ width: size, small }: { width: number; small: boolean }) {
  const { theme } = useModel();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick >= 16) return;
    const timer = setTimeout(() => setTick(tick + 1), 80);
    return () => clearTimeout(timer);
  }, [tick]);
  const art = small ? LOGO_SMALL : LOGO;
  const left = " ".repeat(Math.max(0, Math.floor((size - 13) / 2)));
  return (
    <Lines width={size}
      lines={art.map((row, r): Line => [{ t: left }, ...[...row].map((cell, c) => {
        if (cell === " ") return { t: " " };
        const far = Math.abs(c - (tick * 1.2 - 2));
        return { t: small ? cell : tick >= 16 ? "█" : RAMP[far < 1.4 ? 3 : Math.round(1 + (Math.sin(tick + c * 0.55 + r * 0.25) + 1))]!, c: far < 1.4 && tick < 16 ? theme.link : theme.mark };
      })])} />
  );
}

/** With no chat open, the message box starts a new one with the agents ticked here. */
export function Home({ session, width: size, height, active }: { session: Session; width: number; height: number; active: boolean }) {
  const model = useModel();
  const { theme } = model;
  const [onTitle, setOnTitle] = useState(false);
  const small = height < 22 || size < 50;
  const top = small ? 3 : 6;
  const items: Item[] = [
    { id: "title", title: `Chat title: ${session.title || "optional"}`, group: "What should they work on?" },
    ...model.agents().map((person) => ({ id: `@${person.name}`, title: `${session.skipped.has(person.name) ? "[ ]" : "[x]"} ${person.name}`, group: "Agents in the new chat", color: model.face(person.name).color })),
    ...model.chats.filter((chat) => !chat.archived).slice(0, 4).map((chat) => ({ id: chat.id, title: chat.title, note: when(chat.last_message_at ?? chat.created_at), group: "Recent" })),
  ];
  const setTitle = (text: string) => {
    session.title = text.slice(0, 100);
    session.keepDraft();
    model.changed();
  };
  usePasted((text) => setTitle(session.title + text.replace(/\s+/g, " ")), active && onTitle);
  const room = Math.min(size - 4, 64);
  const left = " ".repeat(Math.floor((size - room) / 2));
  return (
    <>
      <Lines lines={[[]]} width={size} />
      <Logo width={size} small={small} />
      <Lines lines={[[]]} width={size} />
      {onTitle ? <Lines lines={[[{ t: `${left}Chat title: ` }, ...boxLines(edit(session.title), room - 14, 1, { focused: active, placeholder: "Optional", theme })[0]!]]} width={size} /> : null}
      <Box paddingLeft={left.length}>
        <List items={items} width={room} height={Math.max(1, height - top - 2 - (onTitle ? 1 : 0))} active={active}
          onPick={({ id }) => {
            if (onTitle || id === "title") return setOnTitle(!onTitle);
            if (id[0] !== "@") return void model.open(id);
            const name = id.slice(1);
            if (!session.skipped.delete(name)) session.skipped.add(name);
            model.changed();
          }}
          onKey={(input, key) => {
            const next = onTitle && press(edit(session.title), input, key);
            if (next) setTitle(next.text);
          }} />
      </Box>
    </>
  );
}
