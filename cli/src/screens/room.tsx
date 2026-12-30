import { useRef } from "react";
import { describe } from "../api";
import { chatMarkdown, fileName } from "../export";
import type { Line } from "../lines";
import { copy } from "../mac/system";
import { markdown } from "../markdown";
import type { Model } from "../model";
import { saveFile } from "../save";
import type { Session } from "../session";
import type { Chat, ContextSize, Fact, Memory } from "../types";
import { sectionsMarkdown } from "../ui/message";
import { Form, Screen, Scroll, useKeys, useLoad, useModel, Waiting } from "../ui/kit";

/** `name` is the file `s` saves; without it the title is used. */
type ReaderOptions = { end?: boolean; name?: string };

export function openReader(model: Model, title: string, load: () => Promise<string>, options: ReaderOptions = {}): void {
  model.push(<Reader title={title} load={load} {...options} />);
}

function Reader({ title, load, end, name = fileName(title) }: { title: string; load: () => Promise<string> } & ReaderOptions) {
  const model = useModel();
  const { data, error } = useLoad(load);
  // A whole chat is slow to lay out, so it is done again only when something it depends on changes.
  const drawn = useRef<{ from: unknown[]; lines: Line[] }>({ from: [], lines: [] });
  const make = (width: number): Line[] => {
    const from = [data, width, model.mode, model.people];
    if (from.some((part, i) => part !== drawn.current.from[i])) {
      drawn.current = { from, lines: markdown(data!, width, { theme: model.theme, mode: model.mode, names: [...model.people.keys()], colorOf: (n) => model.face(n).color }) };
    }
    return drawn.current.lines;
  };
  useKeys((input, key) => {
    if (key.ctrl || key.meta) return;
    if (input === "s") save(model, name, data!);
    if (input === "c") {
      copy(data!);
      model.say("Copied.");
    }
  }, data !== null);
  return (
    <Screen title={title} keys="↑↓ scroll · s save · c copy" still>
      {(size) => (data === null ? <Waiting error={error} width={size.width} /> : <Scroll make={make} {...size} end={end} />)}
    </Screen>
  );
}

function save(model: Model, name: string, text: string): void {
  try {
    model.say(`Saved: ${saveFile(name, text)}`);
  } catch (error) {
    model.say(describe(error), true);
  }
}

export const openFile = (model: Model, chatId: string, file: { id: number; name: string }): void =>
  openReader(model, file.name, () => model.api.file(chatId, file.id), { name: file.name });

export const openTranscript = (model: Model, chat: Chat): void =>
  openReader(model, chat.title, () => chatMarkdown(model.api, chat), { end: true });

export async function downloadChat(model: Model, chat: Chat): Promise<void> {
  try {
    save(model, fileName(chat.title), await chatMarkdown(model.api, chat));
  } catch (error) {
    model.say(describe(error), true);
  }
}

/** What the agents keep for later: what may contradict, the facts they rely on, and the summary of older messages. */
export function memoryMarkdown({ summary, facts, conflicts, total }: Memory): string {
  const line = (f: Fact) => `- **${f.claim}:** ${f.value} · ${f.status === "decided" ? "you decided" : f.kind === "lesson" ? "lesson" : f.source || "guess"} · ${f.by}${f.message_id ? ` · message ${f.message_id}` : ""}`;
  return [
    ...(conflicts.length ? ["## May contradict", ...conflicts.map((pair) => pair.map(line).join("\n"))] : []),
    ...(facts.length ? [`## What this room knows${total > facts.length ? ` (newest ${facts.length} of ${total})` : ""}`, facts.map(line).join("\n")] : []),
    ...(summary ? [`## Summary up to message ${summary.upto_id}`, sectionsMarkdown(summary.sections)] : []),
  ].join("\n\n") || "Nothing yet. Agents add decisions, facts and lessons as they work, and a summary once the chat gets long.";
}

export const openMemory = (model: Model, chat: Chat): void =>
  openReader(model, "Memory", async () => memoryMarkdown(await model.api.memory(chat.id)), { name: fileName(`${chat.title} memory`) });

const PARTS: Record<string, string> = { messages: "Recent messages", files: "Attached files", summary: "Summary", memory: "Decisions and facts", rules: "Rules", saved_context: "Chat context", room: "Tasks and room details" };
export function sizeMarkdown({ parts, total, messages, images, gathered, auto }: ContextSize): string {
  const count = (n: number) => n.toLocaleString("en");
  const shown = parts.filter((part) => part.chars).sort((a, b) => b.chars - a.chars);
  return [
    `A new agent session reads **${count(total)} characters** here before it starts.`,
    ["| Part | Characters | Share |", "|---|---|---|", ...shown.map(({ name, chars }) => `| ${PARTS[name] ?? name}${name === "messages" ? ` (${messages})` : ""} | ${count(chars)} | ${Math.round((100 * chars) / total)}% |`)].join("\n"),
    ...(images ? [`Plus ${images} image${images > 1 ? "s" : ""}.`] : []),
    `Next automatic summary: ${count(gathered.messages)} of ${auto.messages} messages or ${count(gathered.chars)} of ${count(auto.chars)} characters. To do it now, write /compact and what to keep in detail.`,
  ].join("\n\n");
}
export const openSize = (model: Model, chat: Chat): void =>
  openReader(model, "Context", async () => sizeMarkdown(await model.api.contextSize(chat.id)), { name: fileName(`${chat.title} context`) });

/** Who summarises and what to keep. Asked every time, because it wakes an agent. */
export function openCompact(session: Session, note = ""): void {
  const { model, chat } = session;
  const names = (chat?.participants ?? []).filter((name) => model.people.get(name)?.kind === "agent" && model.people.get(name)?.wakes);
  const first = names.includes(chat?.leader ?? "") ? chat!.leader : names[0];
  model.push(
    <Screen title="Compact now" keys="Ctrl+S start">
      {({ width }) => (
        <Form width={width} submit="Compact now" fields={[
          ...(names.length ? [{ id: "agent", label: "Who summarises", type: "choice" as const, value: first, options: names.map((name) => ({ value: name, label: name })) }] : []),
          { id: "note", label: "What to keep in detail (optional)", value: note, max: 500, hint: "Summarises older messages. Today's stay in full, and none is deleted. It uses the agent's plan." },
        ]}
          onSubmit={async ({ note, agent }) => {
            const screen = model.screens.at(-1);
            await session.compact(note!.trim(), agent);
            if (model.screens.at(-1) === screen) model.pop();
          }} />
      )}
    </Screen>,
  );
}

/** Saves a change to the chat and closes its screen, unless Esc closed it first. */
async function update(model: Model, chat: Chat, change: { title: string } | { context: string }): Promise<void> {
  const screen = model.screens.at(-1);
  const saved = await model.api.updateChat(chat.id, change);
  model.chats = model.chats.map((one) => (one.id === chat.id ? { ...one, title: saved.title, context: saved.context } : one));
  if (model.screens.at(-1) === screen) model.pop();
  void model.refresh();
}

export function openContext(model: Model, chat: Chat): void {
  model.push(
    <Screen title="Chat context" keys="Ctrl+S save">
      {({ width, height }) => (
        <Form width={width} submit="Save" onSubmit={({ context }) => update(model, chat, { context: context! })}
          fields={[{ id: "context", label: "Saved context for this chat", type: "long", value: chat.context, max: 4000, rows: Math.max(3, height - 9), hint: "Agents see it when they wake. Drive links are fine. Up to 4000 characters." }]} />
      )}
    </Screen>,
  );
}

export function openRename(model: Model, chat: Chat): void {
  model.push(
    <Screen title="Rename" keys="Ctrl+S save">
      {({ width }) => (
        <Form width={width} submit="Save" fields={[{ id: "title", label: "Chat name", value: chat.title, max: 100 }]}
          onSubmit={(values) => {
            const title = values.title!.trim();
            return title && title !== chat.title ? update(model, chat, { title }) : model.pop();
          }} />
      )}
    </Screen>,
  );
}
