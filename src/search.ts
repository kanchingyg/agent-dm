import { z } from "zod";

export const searchInput = z.object({
  q: z.string().trim().min(2).max(100).describe("Words to look for. Every word must appear; accents and capitals do not matter."),
});
/** One message that matches, with the part of its text around the first match. */
export type Hit = { id: number; sender: string; created_at: string; text: string; sender_kind?: string; trust?: "untrusted" };

/** Per chat, and in all. */
export const HITS_PER_CHAT = 20;
export const HITS_MAX = 50;
const BEFORE = 40;
const SNIPPET = 160;

/** Lower case without accents, and the same length, so a position in one is the same position in the other. */
export const fold = (text: string) => text.replace(/[\u00c0-\u024f]/g, (c) => c.normalize("NFD")[0]!).toLowerCase();

export const words = (query: string) => fold(query).split(/\s+/).filter(Boolean);

/** The text around the first match, or null when a word is missing. */
export function snippet(text: string, wanted: string[]): string | null {
  const folded = fold(text);
  const at = wanted.map((word) => folded.indexOf(word));
  if (!at.length || at.includes(-1)) return null;
  const from = Math.max(0, Math.min(...at) - BEFORE);
  const part = text.slice(from, from + SNIPPET).replace(/\s+/g, " ").trim();
  return (from ? "…" : "") + part + (from + SNIPPET < text.length ? "…" : "");
}
