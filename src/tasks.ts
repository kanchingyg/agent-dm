import { z } from "zod";
import type { Entry } from "./facts";

/** A step's owner is woken again after this long without a sign of life, this many times in all, then it is called stalled. */
export const STEP_MS = 30 * 60_000;
export const STEP_RINGS = 3;
/**
 * A step that failed this many times is held until it has a lesson. Only a failure an agent reports counts: silence
 * has no reason to learn from and can be a slow, healthy session, so it keeps its own limit above.
 */
export const STEP_FAILS = 2;
/** The session that failed gets this long to save the lesson before another one is woken for it. */
export const LESSON_MS = 5 * 60_000;
/** The last failures of a step are shown in full. The rest are counted. */
export const FAILURES_SHOWN = 5;

const line = (max: number) => z.string().trim().min(1).max(max);
export const taskInput = z.object({
  understood: line(400).describe("One or two sentences to Owner: what you understood, and any doubt that changes the plan"),
  goal: line(200),
  done_when: line(300).describe("How anyone can check the whole task is finished"),
  steps: z
    .array(
      z.object({
        title: line(200),
        done_when: line(300).describe("How anyone can check this step is finished"),
        who: line(80).describe("Exact name of the agent that does it"),
      }),
    )
    .min(1)
    .max(7)
    .describe("In order. Each runs in its own fresh session, so make each one big enough to be worth a wake"),
  replaces: z.number().int().positive().optional().describe("Id of the task this new plan replaces"),
});
/** What shows a step is done. Only the shape is checked: the server has no repository access. */
export const evidenceInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("commit"), sha: z.string().trim().regex(/^[0-9a-f]{7,40}$/i, "7 to 40 hex characters"), repo: line(200).optional().describe("owner/name") }),
  z.object({ kind: z.literal("test"), command: line(300).describe("The command you ran"), output: line(1_000).describe("The lines of its output that show it passed") }),
  z.object({ kind: z.literal("none"), reason: line(300).describe("Why this step has no commit or test, for example: research only") }),
]);
export type Evidence = z.output<typeof evidenceInput>;
export const finishInput = z.object({
  result: line(1_500).describe("What came out: commit, link or file, and what the next step must know. The next session sees only this and the plan"),
  evidence: evidenceInput.optional().describe("Required: the commit sha, or the test command and its output, that shows the step is done. Use kind none with a reason only for a step without code"),
  lesson_id: z.number().int().positive().optional().describe("Only when your step shows a lesson: its id"),
  applied: line(500).optional().describe("Only with lesson_id: how you applied that lesson"),
});
export const failInput = z.object({
  reason: line(500).describe("What you tried and exactly why it did not work. The next session starts from this"),
  attempt: z.number().int().positive().describe("The attempt number from this step in the wake. A number from an earlier session is refused"),
});
export const retryInput = z.object({
  lesson_id: z.number().int().positive().describe("Id of the lesson from save_fact, saved with its message_id or source"),
  differently: line(300).describe("What the next session will do differently"),
});
export const waitOwnerInput = z.object({
  question: line(1_000).describe("What you need from Owner. It is posted as QUESTION: in your name, and Owner's answer in the chat wakes you"),
});
export const taskAction = z.object({ action: z.enum(["stop", "retry"]) });
export const leaderInput = z.object({ name: line(80).describe("Exact name of the agent"), why: line(200) });

export type TaskPlan = Omit<z.output<typeof taskInput>, "understood" | "replaces">;
/** `after_lesson` is the lesson the step already had when it failed. */
export type Failure = { by: string; reason: string; at: string; after_lesson?: number };
/** The entry itself is added when a session gets the step, so it always says what the lesson says now. */
export type StepLesson = { id: number; differently: string } & Partial<Entry>;
export type Step = {
  n: number;
  title: string;
  done_when: string;
  who: string;
  /** held: it failed twice and waits for a lesson. stalled: nobody answers, so only Owner can start it again. owner: waits for Owner's answer, and nobody is woken for it until then. */
  status: "todo" | "doing" | "held" | "done" | "stalled" | "owner";
  result?: string;
  evidence?: Evidence;
  session_url?: string;
  /** Bumped each time the step starts. fail_step must send this number. */
  attempt?: number;
  failed?: number;
  /** How many of those failures came after a lesson. */
  recurred?: number;
  failures?: Failure[];
  lesson?: StepLesson;
};
export type Task = { id: number; message_id: number; by: string; goal: string; done_when: string; status: "proposed" | "active" | "done" | "stopped"; steps: Step[] };

/** The step in progress, whether it runs, waits for a lesson or stalled. */
export const currentStep = (task: Task): Step | undefined => task.steps.find((s) => s.status !== "todo" && s.status !== "done");

export type Applied = { id: number; how: string };
/** The lesson named in a text, for a DONE: reply and for connectors whose finish_step has no `lesson_id` yet. */
export function lessonIn(text: string): Applied | undefined {
  const [, id, how] = /\bLESSON\s*#?(\d{1,15})\s*:\s*(\S.*)/i.exec(text) ?? [];
  return id && how ? { id: Number(id), how: how.trim().slice(0, 500) } : undefined;
}

export const lessonHow = (id: number, n: number) =>
  `Call save_fact with kind lesson: \`claim\` is what to avoid, \`value\` is why, and message_id or source (a link to the commit) proves it. If the room already has that lesson, use its id. Then call retry_step with task_id ${id}, step ${n}, that lesson_id and \`differently\`.`;

export const evidenceText = (e: Evidence) =>
  e.kind === "commit" ? `commit ${e.sha}${e.repo ? ` in ${e.repo}` : ""}` : e.kind === "test" ? `test ${e.command}: ${e.output}` : `none: ${e.reason}`;

export const entryText = ({ id, status, claim, value, message_id, source }: Partial<Entry>) =>
  `#${id} (${status}) ${claim}: ${value}${message_id ? ` [message ${message_id}]` : ""}${source ? ` [${source}]` : ""}`;

function stepText(s: Step, of: number): string {
  const lines = [`step ${s.n} of ${of} [${s.status}] ${s.who}: ${s.title}. Done when: ${s.done_when}`];
  if (s.attempt && (s.status === "doing" || s.status === "held")) lines.push(`  attempt: ${s.attempt} (pass this to fail_step)`);
  if (s.result) lines.push(`  result: ${s.result}`);
  if (s.evidence) lines.push(`  evidence: ${evidenceText(s.evidence)}`);
  if (s.status !== "done" && s.failures?.length) {
    lines.push(`  failures so far: ${s.failed}${s.recurred ? `, ${s.recurred} of them after a lesson` : ""}${s.failures.length < s.failed! ? `. The last ${s.failures.length}` : ""}:`);
    for (const f of s.failures) lines.push(`  - ${f.by}${f.after_lesson ? ` (after lesson #${f.after_lesson})` : ""}: ${f.reason}`);
  }
  if (s.lesson?.claim) lines.push(`  lesson ${entryText(s.lesson)}`, `  do differently: ${s.lesson.differently}`, `  to finish: finish_step with lesson_id ${s.lesson.id} and \`applied\`, or a line LESSON #${s.lesson.id}: how you applied it`);
  return lines.join("\n");
}

/** The plan as a fresh session needs it: finished steps with their results, then what is left. */
export function taskText(task: Task): string {
  return [
    `task ${task.id} (${task.status}, message ${task.message_id}): ${task.goal}`,
    `done when: ${task.done_when}`,
    ...task.steps.map((s) => stepText(s, task.steps.length)),
  ].join("\n");
}
