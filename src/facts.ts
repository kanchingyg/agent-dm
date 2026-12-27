import { env } from "cloudflare:workers";
import { z } from "zod";

/** How alike two claims must be to be shown as possibly the same. At 0.75 the model also matched most different claims in an 18-pair check; at 0.9 it matched 5 of 8 same and 1 of 10 different ones. */
export const ALIKE = 0.9;
/** Facts an agent gets when a session starts. `list_facts` has the rest. */
export const FACTS_FIRST = 20;
export const FACTS_LISTED = 100;
const MODEL = "@cf/qwen/qwen3-embedding-0.6b";
const EMBED_MS = 5_000;

const factId = z.number().int().positive();
export const factInput = z.object({
  claim: z.string().trim().min(1).max(300).describe("What it is about, without the value, for example: Price per delivery in Buenos Aires"),
  value: z.string().trim().min(1).max(300).describe("The value with its unit and date, for example: ARS 4,475 + IVA, Dec 2026"),
  source: z.url({ protocol: /^https?$/ }).max(2_000).optional().describe("Link where you checked it. Without one the fact is a guess"),
  message_id: factId.optional().describe("The message it comes from"),
  replaces: factId.optional().describe("Id of the fact this corrects. The old one is kept as withdrawn"),
});
export const settleInput = z.object({
  fact_id: factId,
  not_conflicting_with: factId.optional().describe("Leave out to withdraw fact_id. Set it to say both facts are right because they are about different things"),
});
export const listFactsInput = z.object({ about: z.string().trim().min(1).max(500).optional().describe("Puts the closest facts first") });

export type Fact = {
  id: number;
  claim: string;
  value: string;
  status: "sourced" | "guess" | "withdrawn";
  source?: string;
  message_id?: number;
  by: string;
  created_at: string;
  replaced_by?: number;
};
export type Alike = { fact: Fact; similarity: number; looks_like: "possible_duplicate" | "possible_conflict" };

/** Vectors for these texts, or nulls when the model fails: a fact is worth keeping without one. */
export async function embed(texts: string[]): Promise<(ArrayBuffer | null)[]> {
  const none = texts.map(() => null);
  if (!texts.length) return none;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), EMBED_MS);
    });
    const { data } = (await Promise.race([env.AI.run(MODEL, { text: texts }), late])) as { data?: number[][] };
    if (data?.length !== texts.length) throw new Error("wrong shape");
    return data.map((vector) => new Float32Array(vector).buffer);
  } catch (error) {
    console.error(JSON.stringify({ event: "embed_failed", error: String(error).slice(0, 200) }));
    return none;
  } finally {
    clearTimeout(timer);
  }
}

export function similarity(a: ArrayBuffer, b: ArrayBuffer): number {
  const [x, y] = [new Float32Array(a), new Float32Array(b)];
  if (x.length !== y.length) return 0;
  let dot = 0, xx = 0, yy = 0;
  for (let i = 0; i < x.length; i++) {
    dot += x[i]! * y[i]!;
    xx += x[i]! ** 2;
    yy += y[i]! ** 2;
  }
  return xx && yy ? dot / Math.sqrt(xx * yy) : 0;
}

export const sameValue = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, " ") === b.toLowerCase().replace(/\s+/g, " ");
