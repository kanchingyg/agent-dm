import { useEffect, useRef, useState } from "react";
import { type Edit, edit, press } from "../edit";
import { describe } from "../api";
import { fold, unlabeled } from "../clean";
import { fit, type Line, lineWidth } from "../lines";
import type { Model } from "../model";
import { openRename, openContext, openTranscript, downloadChat } from "../screens/room";
import type { Chat, Hit } from "../types";
import { when } from "../time";
import { deleteChats, setChat } from "./commands";
import { boxLines, type Item, Lines, List, Screen, useKeys, useModel, usePasted } from "./kit";

/** The chat list: a column in a wide window, a screen in a narrow one. Typing searches chats and messages. */
export function ChatList({ width: size, height, active, start = "", onOpen, onLeave, bg }: { width: number; height: number; active: boolean; start?: string; onOpen: (chat: string | null, message?: number) => void; onLeave?: () => void; bg?: string }) {
  const model = useModel();
  const { theme } = model;
  const [query, setDrawn] = useState(edit(start));
  const typed = useRef(query); // several keys can arrive before the next drawing
  const setQuery = (next: Edit) => setDrawn((typed.current = next));
  const [found, setFound] = useState<{ query: string; hits: Hit[]; error: string }>({ query: "", hits: [], error: "" });
  const [archived, setArchived] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const wanted = query.text.trim();

  useEffect(() => {
    if (wanted.length < 2) return setFound({ query: "", hits: [], error: "" });
    const job = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const hits = await model.api.search(wanted, job.signal);
        if (!job.signal.aborted) setFound({ query: wanted, hits, error: "" });
      } catch (error) {
        if (!job.signal.aborted) setFound({ query: wanted, hits: [], error: describe(error) });
      }
    }, 250);
    return () => (clearTimeout(timer), job.abort());
  }, [wanted]);

  const numbers = new Map(model.panes.length > 1 ? model.panes.map((pane, i) => [pane.chatId, `${i + 1} · `]) : []);
  const item = (chat: Chat, group?: string): Item => ({
    id: chat.id,
    title: `${numbers.get(chat.id) ?? ""}${picked.size ? (picked.has(chat.id) ? "☑ " : "☐ ") : ""}${chat.pinned ? "◆ " : ""}${chat.title}`,
    note: [chat.last_message_at ? when(chat.last_message_at) : "", chat.participants.join(", ") || "Only you"].filter(Boolean).join(" · "),
    group,
    color: model.panes.some((pane) => pane.chatId === chat.id) ? theme.link : undefined,
  });
  const words = fold(wanted).split(/\s+/).filter(Boolean);
  const old = model.chats.filter((chat) => chat.archived);
  const items: Item[] = words.length
    ? [
        ...model.chats.filter((chat) => words.every((word) => fold(chat.title).includes(word))).map((chat) => item(chat, "Chats")),
        ...found.hits.map((hit) => ({ id: `${hit.chat_id}#${hit.id}`, title: unlabeled(hit), note: [hit.title, hit.sender === "Owner" ? "You" : hit.sender, when(hit.created_at)].join(" · "), group: "Messages" })),
      ]
    : [
        { id: "new", title: "+ New chat" },
        ...model.chats.filter((chat) => !chat.archived).map((chat) => item(chat)),
        ...(old.length ? [{ id: "archived", title: `${archived ? "▾" : "▸"} Archived ${old.length}` }] : []),
        ...(archived ? old.map((chat) => item(chat)) : []),
      ];
  const toggle = (id: string) => setPicked((now) => (now.has(id) ? new Set([...now].filter((one) => one !== id)) : new Set([...now, id])));

  usePasted((text) => setQuery(edit((typed.current.text + text.replace(/\s+/g, " ")).slice(0, 100))), active);
  useKeys((_, key) => {
    if (!key.escape) return;
    if (picked.size) setPicked(new Set());
    else if (typed.current.text) setQuery(edit(""));
    else onLeave?.();
  }, active);

  const hint = picked.size ? `${picked.size} selected · → what to do` : wanted.length > 1 && found.query !== wanted ? "Searching…" : found.error || "";
  const box: Line = [{ t: " ⌕ ", c: theme.muted }, ...boxLines(query, size - 4, 1, { focused: active, placeholder: "Search", theme })[0]!];
  const head: Line[] = [[...box, { t: " ".repeat(Math.max(0, size - lineWidth(box))) }].map((seg) => ({ ...seg, bg: theme.panel })), [{ t: hint ? ` ${fit(hint, size - 2)}` : "", c: found.error ? theme.err : theme.muted }]];
  return (
    <>
      <Lines lines={head} width={size} bg={bg} />
      <List items={items} width={size} height={height - 2} active={active} bg={bg} empty="Nothing found."
        onPick={({ id }) => {
          if (id === "archived") return setArchived(!archived);
          if (id === "new") return onOpen(null);
          if (picked.size && !id.includes("#")) return toggle(id);
          const [chat, message] = id.split("#");
          onOpen(chat!, message ? Number(message) : undefined);
        }}
        onKey={(input, key, current) => {
          const query = typed.current;
          const chat = model.chats.find((one) => one.id === current?.id);
          if (key.rightArrow && query.at === query.text.length) {
            const many = model.chats.filter((one) => picked.has(one.id));
            if (many.length) return openChatActions(model, many, () => setPicked(new Set()), toggle);
            if (chat) return openChatActions(model, [chat], () => {}, toggle);
          }
          if (input === " " && !query.text) return chat && toggle(chat.id);
          if (key.ctrl && !["a", "e", "u", "w"].includes(input)) return;
          const next = press(query, input, key);
          if (next && next.text.length <= 100) setQuery(next);
        }} />
    </>
  );
}

/** What can be done with one chat, or with those selected. */
function openChatActions(model: Model, chats: Chat[], done: () => void, select: (id: string) => void): void {
  const [chat] = chats;
  if (!chat) return;
  const ids = chats.map((one) => one.id);
  const one: [string, () => unknown][] = [
    ["Open", () => model.open(chat.id)],
    ["Open to the side", () => model.openSide(chat.id)],
    ["Rename", () => openRename(model, chat)],
    [chat.pinned ? "Unpin" : "Pin", () => setChat(model, chat, { pinned: !chat.pinned })],
    ["Chat context", () => openContext(model, chat)],
    ["Open transcript", () => openTranscript(model, chat)],
    ["Download as Markdown", () => downloadChat(model, chat)],
    ["Select", () => select(chat.id)],
    [chat.archived ? "Unarchive" : "Archive", () => setChat(model, chat, { archived: !chat.archived })],
    ["Delete", () => deleteChats(model, [chat])],
  ];
  const many: [string, () => unknown][] = [
    [`Archive ${ids.length}`, () => model.change(ids, (id) => model.api.updateChat(id, { archived: true })).then(done)],
    [`Delete ${ids.length}`, () => deleteChats(model, chats)],
    ["Cancel", done],
  ];
  model.push(<ChatActions title={chats.length > 1 ? `${chats.length} chats` : chat.title} actions={chats.length > 1 ? many : one} />);
}
function ChatActions({ title, actions }: { title: string; actions: [string, () => unknown][] }) {
  const model = useModel();
  return (
    <Screen title={title} keys="↑↓ Enter">
      {(size) => <List {...size} items={actions.map(([label]) => ({ id: label, title: label, color: label.startsWith("Delete") ? model.theme.err : undefined }))}
        onPick={(item) => {
          model.pop();
          actions.find(([label]) => label === item.id)![1]();
        }} />}
    </Screen>
  );
}

/** The chat list as a screen, at any width. */
export function openChats(model: Model, start = "", side = false): void {
  model.push(<ChatsScreen start={start} side={side} />);
}
function ChatsScreen({ start, side }: { start: string; side: boolean }) {
  const model = useModel();
  return (
    <Screen title={side ? "Open which chat beside this one?" : "Chats"} again="k" keys="Type to search · Enter open · → more · Space select" onEscape={() => {}}>
      {(size) => (
        <ChatList {...size} active start={start} onLeave={() => model.pop()}
          onOpen={(chat, message) => {
            model.pop();
            if (side && chat) model.openSide(chat);
            else if (chat && message) void model.goTo(chat, message);
            else model.open(chat);
          }} />
      )}
    </Screen>
  );
}
