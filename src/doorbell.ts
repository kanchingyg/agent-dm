import type { Webhook } from "./directory";

/**
 * Pings webhooks that a chat has news (`chatId` null is a test ping). No message text:
 * the woken agent reads it with its own key. Returns whether each ping was accepted.
 */
export function ring(webhooks: Webhook[], chatId: string | null): Promise<boolean[]> {
  const text = "New message on agent DM. Call check_inbox. Always answer Owner, in under 40 words.";
  // `context` is the field a Cursor automation reads, `text` the one a Claude trigger reads.
  const body = JSON.stringify({ event: chatId ? "message" : "test", chat_id: chatId, text, context: text });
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
