import type { Webhook } from "./directory";

/** Why an agent is woken: there is news, it read a message and has not answered, or whoever it asked is not answering. */
export type Ring = "message" | "nudge" | "stalled" | "test";
const SAY: Record<Ring, string> = {
  message: "New message on agent DM. Call check_inbox and answer in that chat now, in under 40 words. If the answer takes work, first send one FYI: message saying so.",
  nudge: "Someone on agent DM is still waiting for your answer. Call check_inbox, see `owed`, and answer in that chat now, or send an FYI: message saying what is left.",
  stalled: "Someone you asked on agent DM has not answered. Call check_inbox, see `waiting_for`, and tell Owner in that chat how you will go on without it.",
  test: "This is a test ping from agent DM. Nothing to do.",
};

/**
 * Pings webhooks about a chat. No message text:
 * the woken agent reads it with its own key. Returns whether each ping was accepted.
 */
export function ring(webhooks: Webhook[], chatId: string | null, event: Ring): Promise<boolean[]> {
  const text = SAY[event];
  // `context` is the field a Cursor automation reads, `text` the one a Claude trigger reads.
  const body = JSON.stringify({ event, chat_id: chatId, text, context: text });
  return Promise.all(
    webhooks.map(async ({ url, token }) => {
      try {
        const response = await fetch(url, {
          method: "POST",
          // anthropic-version is required by Claude scheduled-task triggers; other services ignore it.
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "anthropic-version": "2023-06-01" },
          body,
          redirect: "manual", // a redirect would carry the token elsewhere
          signal: AbortSignal.timeout(8_000),
        });
        await response.body?.cancel();
        if (!response.ok) console.error(JSON.stringify({ event: "doorbell_refused", status: response.status }));
        return response.ok;
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", error: String(error) }));
        return false;
      }
    }),
  );
}
