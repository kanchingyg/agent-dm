import { Box } from "ink";
import { useState } from "react";
import { edit, press } from "../edit";
import type { Session } from "../session";
import { when } from "../time";
import { Board, BOARD, Hero } from "./eyes";
import { boxLines, type Item, Lines, List, useModel, usePasted } from "./kit";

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
  const space = Math.max(1, height - top - 2 - (onTitle ? 1 : 0));
  const board = space >= items.length + 6 + BOARD; // the items, their headings, and the board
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
      <Hero width={size} small={small} />
      <Lines lines={[[]]} width={size} />
      {onTitle ? <Lines lines={[[{ t: `${left}Chat title: ` }, ...boxLines(edit(session.title), room - 14, 1, { focused: active, placeholder: "Optional", theme })[0]!]]} width={size} /> : null}
      <Box paddingLeft={left.length}>
        <List items={items} width={room} height={board ? space - BOARD : space} active={active}
          onPick={({ id }) => {
            if (id === "title") {
              model.focus = "thread"; // a click may come from the message box
              setOnTitle(!onTitle);
              return model.changed();
            }
            if (onTitle) setOnTitle(false);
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
      {board ? <Box paddingLeft={left.length}><Board width={room} /></Box> : null}
    </>
  );
}
