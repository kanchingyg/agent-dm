const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who a text @names. The longest name wins, so "@Duet ventas" does not also name "Duet". An @ inside a word, as in an email, is not a mention. */
export function mentioned(text: string, names: string[]): string[] {
  if (!names.length || !text.includes("@")) return [];
  const longestFirst = [...names].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])@(${longestFirst.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const found = new Set([...text.matchAll(pattern)].map((m) => m[1]!.toLowerCase()));
  return names.filter((name) => found.has(name.toLowerCase()));
}
