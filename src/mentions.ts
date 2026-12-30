const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who a text @names. The longest name wins, so "@Duet ventas" does not also name "Duet". An @ inside a word, as in an email, is not a mention. */
export const mentioned = (text: string, names: string[]): string[] => marked("@", text, names);

/** The chats a text names with #, by title, under the same rule. */
export const linkedTitles = (text: string, titles: string[]): string[] => marked("#", text, titles);

function marked(sign: "@" | "#", text: string, names: string[]): string[] {
  if (!names.length || !text.includes(sign)) return [];
  const longestFirst = [...names].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${sign}(${longestFirst.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const found = new Set([...text.matchAll(pattern)].map((m) => m[1]!.toLowerCase()));
  return names.filter((name) => found.has(name.toLowerCase()));
}
