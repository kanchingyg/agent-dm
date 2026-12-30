import { cut, fit, type Line, lineWidth, type Seg, width, wrap } from "./lines";
import type { Theme } from "./theme";

export type Rich = { theme: Theme; mode: "dark" | "light"; names?: string[]; chats?: string[]; colorOf?: (name: string) => string };

const TERMINAL = /^(bash|sh|shell|zsh|console|terminal)$/i;
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}])/g;
const isRow = (line = "") => line.trim().length > 1 && line.trim().startsWith("|") && line.trim().endsWith("|");
const isRule = (line = "") => isRow(line) && line.includes("-") && /^[\s:|-]+$/.test(line);

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", omega: "ω", Delta: "Δ", Sigma: "Σ", Omega: "Ω",
  times: "×", cdot: "·", div: "÷", pm: "±", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", infty: "∞", sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇", to: "→", rightarrow: "→", in: "∈", forall: "∀", exists: "∃", ldots: "…", dots: "…", quad: "  ", qquad: "    ",
};
const RAISED: Record<string, string> = Object.fromEntries([..."0123456789+-=()n"].map((c, i) => [c, [..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ"][i]!]));
const LOWERED: Record<string, string> = Object.fromEntries([..."0123456789+-=()"].map((c, i) => [c, [..."₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎"][i]!]));
const shift = (table: Record<string, string>, sign: string) => (all: string, group?: string, single?: string) => {
  const inner = group ?? single ?? "";
  return [...inner].every((c) => table[c]) ? [...inner].map((c) => table[c]).join("") : group && group.length > 1 ? `${sign}(${group})` : all;
};

/** LaTeX as one readable line. A terminal cannot set math, so fractions become a/b and what is unknown stays as written. */
export function math(tex: string): string {
  let out = tex.trim();
  for (let i = 0; i < 4; i++) out = out.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a: string, b: string) => `${/[\s+-]/.test(a.trim()) ? `(${a})` : a}/${/[\s+*-]/.test(b.trim()) ? `(${b})` : b}`);
  return out
    .replace(/\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)")
    .replace(/\\(left|right|displaystyle|,|;|!)/g, "")
    .replace(/\\([A-Za-z]+)/g, (all, name: string) => SYMBOLS[name] ?? all)
    .replace(/\\([%$#&_{}])/g, "$1")
    .replace(/\^(?:\{([^{}]*)\}|(\S))/g, shift(RAISED, "^"))
    .replace(/_(?:\{([^{}]*)\}|(\S))/g, shift(LOWERED, "_"))
    .replace(/\s*\\\\\s*/g, "\n");
}

/** The same rule as the server's: the longest name wins, and only a whole one. */
export function mentionPattern(names: string[], chats: string[] = []): RegExp {
  const any = (all: string[]) => [...all].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}_])(@(?:${any([...names, "Owner"])})${chats.length ? `|#(?:${any(chats)})` : ""})(?![\\p{L}\\p{N}_])`, "giu");
}

function named(text: string, rich: Rich, base: Partial<Seg>): Seg[] {
  if (!/[@#]/.test(text)) return text ? [{ ...base, t: text }] : [];
  return text.split(mentionPattern(rich.names ?? [], rich.chats)).flatMap((part, i): Seg[] => {
    if (i % 2 === 0) return part ? [{ ...base, t: part }] : [];
    if (part.startsWith("#")) return [{ ...base, t: part, c: rich.theme.link, b: true }];
    const name = [...(rich.names ?? []), "Owner"].find((n) => n.toLowerCase() === part.slice(1).toLowerCase()) ?? part.slice(1);
    return [{ ...base, t: name === "Owner" ? "@You" : `@${name}`, c: name === "Owner" ? rich.theme.link : (rich.colorOf?.(name) ?? rich.theme.link), b: true }];
  });
}

export function inline(text: string, rich: Rich, base: Partial<Seg> = {}): Line {
  const out: Line = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    const [all, code, bold, dollars, brackets, parens, link] = match;
    out.push(...named(text.slice(from, match.index), rich, base));
    if (code) out.push({ ...base, t: ` ${code} `.replace(/ /g, "\u00a0"), bg: rich.theme.hover });
    else if (bold) out.push(...named(bold, rich, { ...base, b: true }));
    else if (link) out.push({ ...base, t: link, c: rich.theme.link, u: true });
    else out.push({ ...base, t: math(dollars ?? brackets ?? parens ?? ""), i: true });
    from = match.index + all.length;
  }
  out.push(...named(text.slice(from), rich, base));
  // Non-breaking spaces kept a short piece of code whole; a long one may break like any other text.
  return out.map((seg) => (seg.t.includes("\u00a0") && width(seg.t) > 24 ? { ...seg, t: seg.t.replace(/\u00a0/g, " ") } : seg));
}

function table(lines: string[], max: number, rich: Rich): Line[] {
  const { theme } = rich;
  const grid = lines.filter((_, i) => i !== 1).map((line, row) => line.trim().slice(1, -1).split("|").map((cell) => inline(cell.trim(), rich, row ? {} : { b: true })));
  const columns = Math.max(...grid.map((row) => row.length));
  const sizes = Array.from({ length: columns }, (_, i) => Math.max(1, ...grid.map((row) => lineWidth(row[i] ?? []))));
  // The widest column gives way until the table fits, and its cells wrap.
  const room = max - columns * 3 - 1;
  while (sizes.reduce((a, b) => a + b, 0) > room && Math.max(...sizes) > 4) sizes[sizes.indexOf(Math.max(...sizes))]!--;
  const edge = (left: string, middle: string, right: string): Line => [{ t: left + sizes.map((size) => "─".repeat(size + 2)).join(middle) + right, c: theme.line }];
  const out: Line[] = [edge("┌", "┬", "┐")];
  grid.forEach((row, r) => {
    const cells = sizes.map((size, i) => wrap(row[i] ?? [], size));
    for (let l = 0; l < Math.max(...cells.map((cell) => cell.length)); l++) {
      const bar = { t: "│", c: theme.line };
      out.push([bar, ...cells.flatMap((cell, i): Line => {
        const shown = cut(cell[l] ?? [], sizes[i]!);
        return [{ t: " " }, ...shown, { t: " ".repeat(sizes[i]! - lineWidth(shown) + 1) }, bar];
      })]);
    }
    if (r === 0) out.push(edge("├", "┼", "┤"));
  });
  out.push(edge("└", "┴", "┘"));
  return out.map((line) => cut(line, max));
}

function codeBlock(lang: string, code: string, max: number, { theme }: Rich): Line[] {
  const terminal = TERMINAL.test(lang);
  const title = fit(lang || "text", Math.max(4, max - 8));
  const top = `╭─ ${title} `;
  const out: Line[] = [[{ t: top + "─".repeat(Math.max(0, max - width(top) - 1)) + "╮", c: theme.line }]];
  for (const line of code.split("\n")) {
    const c = /\b(error|failed|fatal|exception|traceback)\b/i.test(line) ? theme.err : terminal && line.startsWith("$ ") ? theme.ok : theme.fg;
    // Code keeps its own spaces, so it breaks at the edge and nowhere else.
    for (const row of wrap([{ t: line.replace(/ /g, "\u00a0"), c }], max - 4)) {
      const text = row.map((seg) => ({ ...seg, t: seg.t.replace(/\u00a0/g, " ") }));
      out.push([{ t: "│ ", c: theme.line }, ...text, { t: " ".repeat(Math.max(0, max - 3 - lineWidth(text))) }, { t: "│", c: theme.line }]);
    }
  }
  out.push([{ t: `╰${"─".repeat(Math.max(0, max - 2))}╯`, c: theme.line }]);
  return out;
}

/** Markdown the way the web app shows it: code, terminals, tables, headings, lists, bold, math, links and names. */
export function markdown(text: string, max: number, rich: Rich): Line[] {
  const out: Line[] = [];
  const parts = text.replace(/\t/g, "  ").split(/^[ \t]*```([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/m);
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i]!.replace(/^\n+|\n+$/g, "");
    if (prose) out.push(...paragraphs(prose, max, rich));
    if (i + 2 < parts.length) out.push(...codeBlock(parts[i + 1]!, parts[i + 2]!.replace(/\n$/, ""), max, rich));
  }
  return out.map((line) => line.map((seg) => (seg.t.includes("\u00a0") ? { ...seg, t: seg.t.replace(/\u00a0/g, " ") } : seg)));
}

function paragraphs(text: string, max: number, rich: Rich): Line[] {
  const out: Line[] = [];
  const lines = text.split("\n");
  let run: string[] = [];
  const flush = () => {
    if (run.length) out.push(...wrap(inline(run.join("\n"), rich), max));
    run = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    const item = /^(\s*)([-*•]|\d{1,3}[.)]) (.*)$/.exec(line);
    if (heading) {
      flush();
      out.push(...wrap(inline(heading[2]!, rich, { b: true, c: rich.theme.accent, u: heading[1]!.length === 1 }), max));
    } else if (item) {
      flush();
      const mark = `${item[1]!.slice(0, 8)}${/\d/.test(item[2]!) ? item[2] : "•"} `;
      const [first, ...rest] = wrap(inline(item[3]!, rich), max - mark.length);
      out.push([{ t: mark, c: rich.theme.muted }, ...first!], ...rest.map((row): Line => [{ t: " ".repeat(mark.length) }, ...row]));
    } else if (isRow(line) && isRule(lines[i + 1])) {
      flush();
      let end = i + 2;
      while (isRow(lines[end])) end++;
      out.push(...table(lines.slice(i, end), max, rich));
      i = end - 1;
    } else run.push(line);
  }
  flush();
  return out;
}
