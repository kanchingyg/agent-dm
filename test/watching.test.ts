import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant, send } from "./helpers";

type Sent = { message: { id: number } };

describe("notifications", () => {
  it("know whether Owner is watching from the page's next poll", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const object = env.CHAT.getByName(chat.id);
    const first = (await (await send(chat.id, a.key, "FYI: one")).json<Sent>()).message.id;
    await call(`/api/chats/${chat.id}/messages`, ADMIN); // opened once, not watching
    expect(await object.ownerSaw(first)).toBe(false);
    const poll = call(`/api/chats/${chat.id}/messages?after=${first}&wait=5`, ADMIN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = (await (await send(chat.id, a.key, "FYI: two")).json<Sent>()).message.id;
    await poll;
    expect(await object.ownerSaw(second)).toBe(false); // the page went away while its last poll was held
    void call(`/api/chats/${chat.id}/messages?after=${second}&wait=1`, ADMIN);
    expect(await object.ownerSaw(second)).toBe(true);
  });
});
