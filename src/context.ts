import { type Caller, chatBrief, chatFor, directory, knownFor, READ_DEFAULT, READ_MAX, rulesText } from "./actions";
import type { Message } from "./chat";
import { COMPACT_CHARS, COMPACT_MESSAGES, type Summary } from "./compact";
import { IMAGES_MAX, showFiles } from "./images";

export type ContextSize = {
  /** In characters, as an agent receives them. Tokens would be a guess. */
  parts: { name: "rules" | "saved_context" | "summary" | "memory" | "messages" | "files" | "room"; chars: number }[];
  total: number;
  /** How many messages arrive in full, and how many images come with them. Images have no size in characters. */
  messages: number;
  images: number;
  /** What has gathered toward the next automatic summary, and when it is asked for. */
  gathered: { messages: number; chars: number };
  auto: { messages: number; chars: number };
};

const size = (value: unknown) => (value === undefined || value === null ? 0 : JSON.stringify(value).length);

/** What a new session of an agent reads in this chat before it does anything. Its own notes and unanswered questions differ per agent, so they are left out. */
export async function contextSize(caller: Caller, chatId: string): Promise<ContextSize> {
  const chat = await chatFor(caller, chatId);
  const { summary, messages, gathered }: { summary: Summary | null; messages: Message[]; gathered: ContextSize["gathered"] } = await chat.fresh(READ_DEFAULT, READ_MAX);
  const [rules, brief, tasks, known, files] = await Promise.all([
    directory().rules(),
    chatBrief(caller, chatId),
    directory().tasks(chatId, true),
    knownFor(chatId, messages),
    showFiles(caller, [{ id: chatId, messages }]),
  ]);
  const { saved_context, ...room } = brief;
  const parts: ContextSize["parts"] = [
    { name: "messages", chars: size(messages) },
    { name: "files", chars: files.reduce((sum, file) => sum + ("text" in file ? file.text.length : 0), 0) },
    { name: "summary", chars: summary ? size({ upto_id: summary.upto_id, sections: summary.sections }) : 0 },
    { name: "memory", chars: size(known) },
    { name: "rules", chars: rulesText(rules).length },
    { name: "saved_context", chars: size(saved_context) },
    { name: "room", chars: size({ ...room, ...(tasks.length && { tasks }) }) },
  ];
  return {
    parts,
    total: parts.reduce((sum, part) => sum + part.chars, 0),
    messages: messages.length,
    images: Math.min(IMAGES_MAX, messages.reduce((sum, m) => sum + (m.images?.length ?? 0), 0)),
    gathered,
    auto: { messages: COMPACT_MESSAGES, chars: COMPACT_CHARS },
  };
}
