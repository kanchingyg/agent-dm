import { z } from "zod";

/** Newest messages that always stay in full. */
export const KEEP_FULL = 15;
/** Compact once this much has gathered before those. Starting values, to tune. */
export const COMPACT_MESSAGES = 60;
export const COMPACT_CHARS = 24_000;
/** The most one agent summarises at once, so a long backlog is worked off in steps. */
export const COMPACT_STEP = 100;
export const COMPACT_STEP_CHARS = 60_000;
/** How long an agent has to do it before another is asked. */
export const COMPACT_LEASE_MS = 10 * 60_000;
/** Longer quotes from Owner are cut with a pointer to the message. */
export const QUOTE_MAX = 1_000;

const id = z.number().int().positive();
export const summaryInput = z.object({
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(100),
        from_id: id,
        to_id: id,
        text: z.string().trim().min(1).max(1_500).describe("What was decided, found and left open. Name message ids for details"),
        owner_ids: z.array(id).max(30).default([]).describe("Ids of Owner's messages here that still hold as decisions; the server quotes them word for word"),
      }),
    )
    .min(1)
    .max(20)
    .describe("In order and without gaps: each section starts right after the one before it"),
});
export type SectionInput = z.output<typeof summaryInput>["sections"][number];
export type Section = Omit<SectionInput, "owner_ids"> & { by: string; owner_said?: { id: number; text: string }[] };
/** `after` is where the messages an agent gets in full begin. */
export type Summary = { upto_id: number; after: number; sections: Section[] };
/** `focus` is Owner's note on what to keep, when Owner asked for it by hand. */
export type CompactDue = { from_id: number; upto_id: number; focus?: string };
/** Every section one agent saved at once. Undoing takes away whole ones. */
export type Compaction = { from_id: number; upto_id: number; by: string; at: string };
/** What Owner asked for and is not finished. Without `who`, the next agent that answers does it. */
export type Compacting = { upto_id: number; at: string; focus?: string; who?: string };

/** `since` is when Owner's day began: messages from there on are summarised only when nothing older is left. */
export const compactInput = z.object({
  note: z.string().trim().max(500).default(""),
  agent: z.string().trim().min(1).max(80).optional(),
  since: z.iso.datetime({ offset: true }).optional(),
});
export const undoInput = z.object({ from_id: z.coerce.number().int().positive() });
