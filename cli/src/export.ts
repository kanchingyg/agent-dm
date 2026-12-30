import type { Api } from "./api";
import type { Chat, Message } from "./types";

/** A whole chat as Markdown, the same as the web app's download. */
export async function chatMarkdown(api: Api, chat: Chat): Promise<string> {
  const all: Message[] = [];
  for (let before: number | undefined; ; ) {
    const page = await api.messages(chat.id, { limit: 200, ...(before && { before }) });
    all.unshift(...page.messages);
    if (page.messages.length < 200) break;
    before = page.messages[0]!.id;
  }
  return `${[`# ${chat.title}`, `With ${chat.participants.join(", ") || "nobody else"}`, ...all.map((m) =>
    [`## ${m.sender} · ${new Date(m.created_at).toLocaleString()}`, m.text, m.images && `_${m.images.length} image(s), not included_`, m.files?.map((f) => f.name).join(", ")].filter(Boolean).join("\n\n"))].join("\n\n")}\n`;
}

export const fileName = (title: string): string => `${title.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim().replace(/^\.+/, "").slice(0, 60) || "chat"}.md`;
