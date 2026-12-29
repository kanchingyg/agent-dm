import { z } from "zod";

/** A step's owner is woken again after this long without a sign of life, this many times in all, then it is called stalled. */
export const STEP_MS = 30 * 60_000;
export const STEP_RINGS = 3;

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
export const finishInput = z.object({
  result: line(1_500).describe("What came out: commit, link or file, and what the next step must know. The next session sees only this and the plan"),
});
export const taskAction = z.object({ action: z.enum(["stop", "retry"]) });
export const leaderInput = z.object({ name: line(80).describe("Exact name of the agent"), why: line(200) });

export type TaskPlan = Omit<z.output<typeof taskInput>, "understood" | "replaces">;
export type Step = { n: number; title: string; done_when: string; who: string; status: "todo" | "doing" | "done" | "stalled"; result?: string; session_url?: string };
export type Task = { id: number; message_id: number; by: string; goal: string; done_when: string; status: "proposed" | "active" | "done" | "stopped"; steps: Step[] };

/** The plan as a fresh session needs it: finished steps with their results, then what is left. */
export function taskText(task: Task): string {
  return [
    `task ${task.id} (${task.status}, message ${task.message_id}): ${task.goal}`,
    `done when: ${task.done_when}`,
    ...task.steps.map((s) => `step ${s.n} of ${task.steps.length} [${s.status}] ${s.who}: ${s.title}. Done when: ${s.done_when}${s.result ? `\n  result: ${s.result}` : ""}`),
  ].join("\n");
}
