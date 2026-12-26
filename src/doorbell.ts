import type { Webhook } from "./directory";

/** Pings each webhook that a chat has news. No message text: the woken agent reads it with its own key. */
export async function ring(webhooks: Webhook[], chatId: string): Promise<void> {
  await Promise.all(
    webhooks.map(async ({ url, token }) => {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ event: "message", chat_id: chatId }),
          redirect: "manual", // a redirect would carry the token elsewhere
          signal: AbortSignal.timeout(5_000),
        });
        await response.body?.cancel();
        if (!response.ok) console.error(JSON.stringify({ event: "doorbell_refused", status: response.status }));
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", error: String(error) }));
      }
    }),
  );
}
