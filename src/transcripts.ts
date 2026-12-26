import { z } from "zod";
import { directory } from "./actions";

/** What Claude Code and Cursor hooks post, so a hook needs no script to reshape it. */
export const hookInput = z.object({
  session_id: z.string().max(200).optional(),
  conversation_id: z.string().max(200).optional(),
  hook_event_name: z.string().max(100).optional(),
  prompt: z.string().optional(),
  text: z.string().optional(),
  last_assistant_message: z.string().optional(),
  cwd: z.string().optional(),
  workspace_roots: z.array(z.string()).optional(),
});

/** Keeps the reply or the prompt, never tool output. Keys of this app are blanked. */
export async function record(input: z.output<typeof hookInput>): Promise<object> {
  const session = input.conversation_id ?? input.session_id;
  const text = input.prompt ?? input.last_assistant_message ?? input.text;
  if (session && text?.trim()) {
    const claude = input.hook_event_name === "Stop" || input.hook_event_name === "UserPromptSubmit";
    await directory().record({
      session,
      tool: claude ? "Claude Code" : "Cursor",
      place: (input.cwd ?? input.workspace_roots?.[0] ?? "").split("/").filter(Boolean).at(-1) ?? "",
      role: input.prompt === undefined ? "agent" : "you",
      text: text.replace(/adm_[0-9a-f]{64}/g, "adm_…").slice(0, 20_000),
    });
  }
  return {};
}
