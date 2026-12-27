import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant, read, send } from "./helpers";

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

  it("treats two chats polled at once as watched, and still sees a chat that is not open", async () => {
    const a = await participant();
    const b = await participant();
    const main = await open(a.key, [b.name]);
    const side = await open(a.key, [b.name]);
    const other = await open(a.key, [b.name]);
    const mainFirst = (await (await send(main.id, a.key, "FYI: main")).json<Sent>()).message.id;
    const sideFirst = (await (await send(side.id, a.key, "FYI: side")).json<Sent>()).message.id;
    const otherFirst = (await (await send(other.id, a.key, "FYI: other")).json<Sent>()).message.id;
    void call(`/api/chats/${main.id}/messages?after=${mainFirst}&wait=2`, ADMIN);
    void call(`/api/chats/${side.id}/messages?after=${sideFirst}&wait=2`, ADMIN);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await read(main.id, b.key);
    await read(side.id, b.key);
    await read(other.id, b.key);
    const mainNext = (await (await send(main.id, b.key, "FYI: main again")).json<Sent>()).message.id;
    const sideNext = (await (await send(side.id, b.key, "FYI: side again")).json<Sent>()).message.id;
    const otherNext = (await (await send(other.id, b.key, "FYI: other again")).json<Sent>()).message.id;
    // A visible page asks for what follows the message it just showed. The side pane does the same for its own chat.
    void call(`/api/chats/${main.id}/messages?after=${mainNext}&wait=1`, ADMIN);
    void call(`/api/chats/${side.id}/messages?after=${sideNext}&wait=1`, ADMIN);
    expect(await env.CHAT.getByName(main.id).ownerSaw(mainNext)).toBe(true);
    expect(await env.CHAT.getByName(side.id).ownerSaw(sideNext)).toBe(true);
    expect(await env.CHAT.getByName(other.id).ownerSaw(otherNext)).toBe(false);
  });
});
