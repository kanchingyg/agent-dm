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

/** Key shapes blanked before anything is stored: ours, common API tokens and JWTs. */
const SECRETS = /\b(?:adm_[0-9a-f]{64}|(?:sk|xai|xox[abpr])-[\w-]{20,}|(?:gh[pousr]|gsk|github_pat)_\w{20,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]+)/g;

/** Keeps the reply or the prompt, never tool output. */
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
      text: text.replace(SECRETS, "[secret]").slice(0, 20_000),
    });
  }
  return {};
}
