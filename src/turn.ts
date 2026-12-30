/** Turn-taking when a person's message @names no agent. */

export type AgentLoad = { hits429: number; tokens: number };

const WINDOW_MS = 24 * 3_600_000;

/** Words that say nothing about a subject, in English and Spanish. */
const FILLER = new Set("the and for with all any from its los las del que para por con una uno todo toda sus".split(" "));
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** True when the message has a word of the area description. */
export function areaFits(area: string, text: string): boolean {
  const said = new Set(words(text));
  return words(area).some((word) => word.length > 2 && !FILLER.has(word) && said.has(word));
}

/** Lower score is less loaded. A tie keeps the order given, which is the rotation. */
export function compareLoad(a: string, b: string, load: Map<string, AgentLoad>): number {
  const la = load.get(a) ?? { hits429: 0, tokens: 0 };
  const lb = load.get(b) ?? { hits429: 0, tokens: 0 };
  if (la.hits429 !== lb.hits429) return la.hits429 - lb.hits429;
  return la.tokens - lb.tokens;
}

export function leastLoaded(names: string[], load: Map<string, AgentLoad>): string[] {
  return [...names].sort((a, b) => compareLoad(a, b, load));
}

export const READ_DEADLINE_MIN_MS = 30_000;
export const READ_DEADLINE_MAX_MS = 180_000;
export const READ_DEADLINE_DEFAULT_MS = 60_000;

export function readDeadlineMs(wakeReadMs: number): number {
  if (wakeReadMs <= 0) return READ_DEADLINE_DEFAULT_MS;
  return Math.min(READ_DEADLINE_MAX_MS, Math.max(READ_DEADLINE_MIN_MS, Math.round(wakeReadMs * 1.5)));
}

export type TurnPickInput = {
  mentionedAgents: string[];
  stepOwner: string | null;
  /** A confirmed leader in the chat, when they can be woken. */
  leader: string | null;
  areas: Record<string, string>;
  text: string;
  agents: string[];
  load: Map<string, AgentLoad>;
  rotation: string[];
};

/** One agent per tier, then rotation. Mention tier is only used when callers pass explicit @agents. */
export function pickTurnAgent(input: TurnPickInput): { pick: string | null; candidates: string[] } {
  const pool = new Set(input.agents);
  const tiers: string[][] = [];
  if (input.mentionedAgents.length) tiers.push(input.mentionedAgents);
  if (input.stepOwner && pool.has(input.stepOwner)) tiers.push([input.stepOwner]);
  if (input.leader && pool.has(input.leader)) tiers.push([input.leader]);
  const areaAgents = Object.entries(input.areas)
    .filter(([, area]) => areaFits(area, input.text))
    .map(([name]) => name)
    .filter((name) => pool.has(name));
  if (areaAgents.length) tiers.push(areaAgents);
  const rot = input.rotation.filter((name) => pool.has(name));
  if (rot.length) tiers.push(rot);
  tiers.push(leastLoaded([...pool], input.load));

  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const tier of tiers) {
    for (const name of leastLoaded(tier.filter((n) => pool.has(n)), input.load)) {
      if (!seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        candidates.push(name);
      }
    }
  }
  return { pick: candidates[0] ?? null, candidates };
}

export function decayedTokens(tokens: number, at: number, now = Date.now()): number {
  return now - at > WINDOW_MS ? 0 : tokens;
}