const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who a text @names. The longest name wins, so "@Duet ventas" does not also name "Duet". */
export function mentioned(text: string, names: string[]): string[] {
  if (!names.length || !text.includes("@")) return [];
  const longestFirst = [...names].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`@(${longestFirst.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const found = new Set([...text.matchAll(pattern)].map((m) => m[1]!.toLowerCase()));
  return names.filter((name) => found.has(name.toLowerCase()));
}

/** Agents named in prose without @ — they will not wake. Longest name wins, like mentioned(). */
export function bareNames(text: string, names: string[], except: string[] = []): string[] {
  if (!names.length) return [];
  const exceptSet = new Set(except.map((name) => name.toLowerCase()));
  const already = new Set(mentioned(text, names).map((name) => name.toLowerCase()));
  const longestFirst = [...names].sort((a, b) => b.length - a.length);
  const hits = new Set<string>();
  for (const name of longestFirst) {
    const lower = name.toLowerCase();
    if (exceptSet.has(lower) || already.has(lower)) continue;
    const pattern = new RegExp(`(?<!@)${escape(name)}(?![\\p{L}\\p{N}_])`, "iu");
    if (pattern.test(text)) hits.add(lower);
  }
  return names.filter((name) => hits.has(name.toLowerCase()));
}
